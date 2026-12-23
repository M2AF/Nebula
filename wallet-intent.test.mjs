import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { walletSkillFor } from './wallet-intent.mjs';
import { parseSkill } from './skills.mjs';

test('dApp requests load the browser-wallet skill', () => {
  for (const text of ['navigate to opensea and login with your wallet.', 'try again.\nnavigate to opensea and login with your wallet.',
    'Connect your wallet to uniswap.org', 'sign in to magic eden with the agent wallet', 'log in to https://app.example.xyz with your wallet',
    'buy this NFT on OpenSea with your wallet', 'connect wallet on jup.ag', 'mint the free drop on zora.co with your wallet',
    'Log in to this marketplace with your wallet, then open your profile and tell me the wallet address it shows.', 'sign in with your wallet'])
    assert.equal(walletSkillFor(text), 'browser-wallet', text);
});

test('wallet-only requests load the agent-wallet skill; unrelated requests load neither', () => {
  for (const text of ['What is your wallet balance?', 'send 0.01 ETH to the owner on base', 'swap 5 USDC to SOL', 'show the agent wallet addresses',
    'pay me 10 USDC on arbitrum'])
    assert.equal(walletSkillFor(text), 'agent-wallet', text);
  for (const text of ['open the news and summarize it', 'log in to my email', 'fix the connect button CSS in this project', 'what is the weather', ''])
    assert.equal(walletSkillFor(text), null, text);
});

test('the three skills parse and name their tools exactly', async () => {
  for (const name of ['browser', 'agent-wallet', 'browser-wallet']) {
    const skill = parseSkill(await readFile(new URL(`./skills/${name}/SKILL.md`, import.meta.url), 'utf8'), name);
    assert.equal(skill.name, name); assert.ok(skill.description.length > 40 && skill.description.length < 400);
  }
  const dapp = await readFile(new URL('./skills/browser-wallet/SKILL.md', import.meta.url), 'utf8');
  assert.match(dapp, /Nebula Agent Wallet/); assert.match(dapp, /Never\*\* choose WalletConnect/);
  const tools = await readFile(new URL('./skills/agent-wallet/SKILL.md', import.meta.url), 'utf8');
  for (const tool of ['status', 'addresses', 'balances', 'settings', 'send', 'quote', 'swap', 'action', 'history', 'request_network', 'chain_quote', 'chain_swap', 'chain_continue'])
    assert.match(tools, new RegExp(`mcp_agent_wallet_agent_wallet_${tool}\\b`));
});
