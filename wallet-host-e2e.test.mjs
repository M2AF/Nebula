// End to end: Nebula's real broker (createWalletDappBridge) → host channel client → the real, built Agent Wallet add-on.
// Skipped unless NEBULA_AGENT_WALLET_BUNDLE names a built agent-wallet.mjs (Magic Money Wallet: npm run build:agent-wallet).
// Throwaway data folder and the public Hardhat test seed (no funds); no network use, nothing is broadcast.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWalletDappBridge } from './desktop-wallet-bridge.mjs';
import { createWalletHostClient, walletHostAddress } from './wallet-host-client.mjs';
import { walletPageUrl } from './addons.mjs';

const bundle = process.env.NEBULA_AGENT_WALLET_BUNDLE;
const SEED = 'test test test test test test test test test test test junk';
const ADDRESS = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const hex = text => `0x${Buffer.from(text).toString('hex')}`;
const siwe = domain => `${domain} wants you to sign in with your Ethereum account:\n${ADDRESS}\n\nSign in.\n\nURI: https://${domain}\nVersion: 1\nChain ID: 1\nNonce: 87654321\nIssued At: 2026-12-01T00:00:00Z`;
const tick = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));

test('broker → host channel → real add-on: connect, login, permit refusal, owner cards, stale document, Stop', { skip: !bundle && 'set NEBULA_AGENT_WALLET_BUNDLE' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nebula-wallet-e2e-'));
  const child = spawn(process.execPath, [bundle, '--data-dir', dir], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let stderr = '';
  try {
    const { page, host } = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no announcement: ${stderr.slice(0, 300)}`)), 20_000);
      child.stderr.on('data', chunk => {
        stderr += chunk;
        const page = walletPageUrl(stderr), host = walletHostAddress(stderr);
        if (page && host) { clearTimeout(timer); resolve({ page, host }); }
      });
      child.once('exit', code => reject(new Error(`service exited ${code}`)));
    });
    const origin = new URL(page).origin;
    const owner = async (action, body) => {
      const response = await fetch(`${page}owner/${action}`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const json = await response.json(); assert.equal(json.ok, true, json.error); return json.result;
    };
    assert.equal((await owner('restore', { passphrase: 'owner passphrase 1', seed: SEED })).address, ADDRESS);

    const client = createWalletHostClient(host);
    const contents = new EventEmitter(); contents.id = 7; contents.session = {};
    contents.mainFrame = { url: 'https://opensea.io/', parent: null, detached: false };
    contents.getURL = () => contents.mainFrame.url; contents.isDestroyed = () => false;
    const cards = [];
    const bridge = createWalletDappBridge({ isInstalled: async () => true, onApproval: card => cards.push(card), adapter: client.request });
    bridge.register(contents);
    const event = { sender: contents, senderFrame: contents.mainFrame };
    let n = 0;
    const rpc = async (method, params = []) => bridge.request(event, { ...await bridge.bootstrap(event), clientRequestId: `r${++n}`, chainFamily: 'evm', method, params });
    const decide = allow => { const card = cards.at(-1); bridge.decide({ requestId: card.requestId, digest: card.digest, allow }); };

    // App Hub site (OpenSea): no owner card.
    assert.deepEqual(await rpc('eth_requestAccounts'), [ADDRESS]);
    assert.deepEqual(await rpc('eth_accounts'), [ADDRESS]);
    assert.equal(await rpc('eth_chainId'), '0x1');
    const signature = await rpc('personal_sign', [hex(siwe('opensea.io')), ADDRESS]);
    assert.match(signature, /^0x[0-9a-f]{130}$/);
    await assert.rejects(rpc('personal_sign', [hex(siwe('evil.example')), ADDRESS]), /another site/);
    const permit = { types: { Permit: [{ name: 'owner', type: 'address' }, { name: 'spender', type: 'address' }, { name: 'value', type: 'uint256' }] },
      domain: { name: 'USD Coin', chainId: 1 }, primaryType: 'Permit', message: { owner: ADDRESS, spender: ADDRESS, value: '1' } };
    await assert.rejects(rpc('eth_signTypedData_v4', [ADDRESS, JSON.stringify(permit)]), error => error.code === 4100 && /Refused/.test(error.message));
    assert.equal(cards.length, 0);

    // Unlisted site: a card for each connection and signature, nothing remembered.
    contents.emit('did-start-navigation', { isMainFrame: true }); contents.mainFrame.url = 'https://unlisted-example.xyz/'; contents.emit('did-navigate');
    const connecting = rpc('eth_requestAccounts'); await tick(50);
    assert.equal(cards.length, 1); decide(true);
    assert.deepEqual(await connecting, [ADDRESS]);
    const denied = rpc('personal_sign', [hex('hello'), ADDRESS]); await tick(50);
    assert.equal(cards.length, 2); decide(false);
    await assert.rejects(denied, error => error.code === 4001);
    const allowed = rpc('personal_sign', [hex('hello'), ADDRESS]); await tick(50);
    assert.equal(cards.length, 3); decide(true);
    assert.match(await allowed, /^0x[0-9a-f]{130}$/);
    // Stale document: the page navigates while its card waits; the request dies without a signature.
    const stale = rpc('personal_sign', [hex('stale'), ADDRESS]); await tick(50);
    contents.emit('did-start-navigation', { isMainFrame: true });
    await assert.rejects(stale, error => error.code === 4100);
    contents.mainFrame.url = 'https://opensea.io/'; contents.emit('did-navigate');

    // Stop blocks the next signature, App Hub site included.
    await rpc('eth_requestAccounts');
    await owner('stop', {});
    await assert.rejects(rpc('personal_sign', [hex(siwe('opensea.io')), ADDRESS]), /stopped/);
    client.close(); bridge.close();
  } finally {
    child.stdin.end(); child.kill();
    await tick(300);
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});
