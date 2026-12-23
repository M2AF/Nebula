import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dappTrust } from './wallet-dapp-trust.mjs';
import { APP_HUB_HOSTS } from './app-hub-hosts.mjs';

// Same positive/hostile cases as Magic Money 7af0666 agent-dapp-trust.test.ts.
for (const url of ['https://uniswap.org', 'https://app.uniswap.org/swap?chain=mainnet#swap', 'https://deep.app.uniswap.org/',
  'https://www.uniswap.org/', 'HTTPS://UNISWAP.ORG/', 'https://uniswap.org:443/', 'https://uniswap.org/path/@evil.com?next=https://evil.com'])
  test(`App Hub parity trusts ${url}`, () => assert.equal(dappTrust(url).trusted, true));
for (const url of ['https://uniswap.org.evil.com', 'https://uniswap-org.com', 'https://eviluniswap.org', 'https://uniѕwap.org',
  'https://xn--uniwap-sqf.org', 'https://Ｕｎｉｓｗａｐ.org', 'https://uniswap。org', 'https://uniswap.org.', 'https://app.uniswap.org.',
  'https://uniswap.org..', 'http://uniswap.org', 'http://uniswap.org:443', 'https://uniswap.org:80', 'https://uniswap.org:444',
  'https://uniswap.org:', 'https://uniswap.org:0443', 'https://uniswap.org@evil.com', 'https://evil.com@uniswap.org',
  'https://user:password@uniswap.org', 'https://@uniswap.org', 'https://uniswap.org%2eevil.com', 'https://%75niswap.org',
  'https://%75niswap.org%2e', 'https://uniswap.org\\@evil.com', 'https://uniswap.org\t.evil.com', 'https://uni\nswap.org',
  'https://localhost', 'https://app.localhost', 'https://uniswap.local', 'https://127.0.0.1', 'https://127.1', 'https://2130706433',
  'https://0x7f000001', 'https://192.168.1.1', 'https://[::1]', 'https://[::ffff:127.0.0.1]', 'https://http://island.theplooshies.com',
  'https://-bad.uniswap.org', 'https://bad_.uniswap.org', `https://${'x'.repeat(64)}.uniswap.org`,
  `https://${Array(5).fill('x'.repeat(60)).join('.')}.uniswap.org`, 'https://evil.com/?site=uniswap.org', 'javascript:https://uniswap.org',
  'data:text/html,https://uniswap.org', 'file://uniswap.org/', 'https:uniswap.org', 'https:///uniswap.org', '//uniswap.org',
  'uniswap.org', '/relative', ' https://uniswap.org', 'https://uniswap.org ', 'https://uniswap.org/\u0000', 'https://[invalid', ''])
  test(`App Hub parity refuses ${JSON.stringify(url)}`, () => { assert.equal(dappTrust(url).trusted, false); assert.ok(dappTrust(url).reason); });
test('all 429 frozen canonical hosts and their subdomains match source classification', () => {
  assert.equal(APP_HUB_HOSTS.length, 429); assert.ok(Object.isFrozen(APP_HUB_HOSTS));
  assert.deepEqual([...APP_HUB_HOSTS].sort(), APP_HUB_HOSTS); assert.equal(new Set(APP_HUB_HOSTS).size, 429);
  for (const host of APP_HUB_HOSTS) { assert.equal(dappTrust(`https://${host}`).trusted, true, host); assert.equal(dappTrust(`https://child.${host}`).trusted, true, host); assert.equal(dappTrust(`https://${host}.attacker.invalid`).trusted, false, host); }
  for (const input of [null, undefined, 7, {}, [], new URL('https://uniswap.org'), { toString() { throw Error('no coercion'); } }, `https://uniswap.org/${'x'.repeat(8192)}`]) assert.equal(dappTrust(input).trusted, false);
});
test('ported source and generated hosts have no drift from pinned source commit when checkout is available', async t => {
  const repo = process.env.MAGIC_MONEY_SOURCE;
  if (!repo || !existsSync(repo)) return t.skip('Set MAGIC_MONEY_SOURCE to a Magic Money Wallet checkout to compare.');
  const commit = '7af0666bf7f58c79c12e7184141b9b7d3e1a99b2';
  for (const [source, local] of [['src/shared/agent-dapp-trust.ts', 'wallet-dapp-trust.mjs'], ['src/shared/app-hub-hosts.ts', 'app-hub-hosts.mjs']]) {
    const result = spawnSync('git', ['-C', repo, 'show', `${commit}:${source}`], { encoding: 'utf8' });
    if (result.status !== 0) return t.skip('Pinned source revision is unavailable.');
    const original = result.stdout.replace(/\r\n/g, '\n');
    const actual = (await readFile(new URL(local, import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
    assert.match(actual, new RegExp(createHash('sha256').update(original).digest('hex')));
    const transformed = original.replace("'./app-hub-hosts'", "'./app-hub-hosts.mjs'").replace(/export interface DappTrust \{[\s\S]*?\n\}\n/, '')
      .replaceAll('input: unknown', 'input').replaceAll('): DappTrust', ')').replaceAll('reason: string', 'reason').replaceAll('let url: URL', 'let url').replaceAll(': readonly string[]', '');
    assert.equal(actual.split('\n').slice(3).join('\n'), transformed);
  }
});
