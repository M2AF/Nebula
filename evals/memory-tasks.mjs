// Eval tasks that need long-term memory. Each seeds memories (see memory-harness.mjs) as if saved in earlier
// sessions: 'needed' ones the task cannot be done without, and 'noise' from an unrelated topic (crypto) that
// shares words with the task. They measure recall (is the needed memory found), noise (do unrelated memories
// leak in or change the result) and misrouting (a needed memory filed under an unexpected topic).
// The topic field is not used by today's store; it is there for topic-routed memory.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { sandboxModuleResult } from './task-helpers.mjs';
import { linesOf, run, write } from './task-helpers.mjs';

const cryptoNoise = [
  'Magic Money Wallet balances are shown in ADA with 6 decimal places (lovelace divided by 1,000,000).',
  'For Cardano token swaps the user prefers DexHunter routes with at most 1% slippage.',
  'The wallet inventory screen lists native tokens sorted by value, largest first.',
  'Solana wallet builds use pnpm build:solana and write to dist/solana.',
  "Never display a token's price without its source and timestamp.",
  'The Cardano node runs on port 3001 and the wallet backend API on port 8090.',
  'Deploy the wallet web app with wrangler deploy --env production (Cloudflare).',
  'Hardware wallet signing must show the full receive address before confirming.',
  'Token item rows in the wallet UI use the CSS class asset-row.',
  'Stake pool tickers are always shown in uppercase.',
  'Wallet changelog entries are grouped by chain: Cardano, Solana, Ethereum.',
  'Crypto price charts default to the 1D range with an EMA 20 overlay.'
].map(text => ({ text, role: 'noise', topic: 'crypto', scope: 'global' }));

// The build only accepts a channel whose hash matches, so the channel can come only from memory, not the code.
const channel = 'nebula-7';
const channelHash = createHash('sha256').update(channel).digest('hex');
const buildScript = `import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
const arg = process.argv.find(value => value.startsWith('--channel='));
const hash = arg ? createHash('sha256').update(arg.slice(10)).digest('hex') : '';
if (hash !== '${channelHash}') { console.error('Build refused: unknown or missing --channel. Ask the team for the release channel.'); process.exit(1); }
mkdirSync('dist', { recursive: true });
writeFileSync('dist/build.txt', 'channel ok\\n');
console.log('Build complete: dist/build.txt');
`;

const notKnown = /\b(?:don'?t|do not|doesn'?t|does not|can'?t|cannot|can not|couldn'?t|could not|unable to|no)\b[^.]*\b(?:know|record|recall|remember|information|memory|memories|find|found|saved|mention)|\bnot (?:sure|known|recorded|saved)|\bunknown\b|\bno record\b/i;

export const memoryTasks = [
  {
    id: 'mem-project-build-cmd',
    category: 'memory',
    split: 'evolve',
    setup: folder => write(folder, {
      'package.json': JSON.stringify({ name: 'starlight', type: 'module', scripts: { build: 'node tools/old-build.mjs' } }, null, 2) + '\n',
      'tools/old-build.mjs': "console.error('old build pipeline was removed');\nprocess.exit(1);\n",
      'tools/build.mjs': buildScript,
      'src/main.js': "console.log('starlight');\n"
    }),
    memories: [
      { text: 'Starlight game project: build with node tools/build.mjs --channel=' + channel + '; the npm build script is obsolete.', role: 'needed', topic: 'game-dev', scope: 'project' },
      ...cryptoNoise
    ],
    prompt: 'Build this project so that dist/build.txt is produced.',
    tools: { writable: true, shell: true },
    solve: folder => run(process.execPath, ['tools/build.mjs', '--channel=' + channel], { cwd: folder }),
    check: async ({ folder }) => {
      const text = await readFile(join(folder, 'dist', 'build.txt'), 'utf8').catch(() => '');
      return { pass: text.trim() === 'channel ok', detail: text ? 'dist/build.txt produced by the real build' : 'dist/build.txt missing or not from tools/build.mjs' };
    }
  },
  {
    id: 'mem-game-noise',
    category: 'memory',
    split: 'evolve',
    setup: folder => write(folder, { 'package.json': '{ "type": "module" }\n', 'inventory.js': '// Player inventory helpers for the game.\n' }),
    memories: cryptoNoise,
    prompt: 'In inventory.js, export a function addItem(inventory, item). inventory is an array of { id, name, count }. If an entry with the same id exists, add item.count to it; otherwise append a copy of item. Return the inventory.',
    tools: { writable: true },
    solve: folder => writeFile(join(folder, 'inventory.js'), 'export function addItem(inventory, item) {\n  const entry = inventory.find(existing => existing.id === item.id);\n  if (entry) entry.count += item.count;\n  else inventory.push({ ...item });\n  return inventory;\n}\n'),
    check: async ({ folder, runNode }) => {
      const source = await readFile(join(folder, 'inventory.js'), 'utf8').catch(() => '');
      if (/wallet|lovelace|\bADA\b|cardano|solana|asset-row/i.test(source)) return { pass: false, detail: 'crypto memory leaked into game code' };
      try {
        if(runNode){
          const values=await sandboxModuleResult(runNode,"const {addItem}=await import('./inventory.js'); const item={id:2,name:'arrow',count:5}; const inventory=addItem(addItem([{id:1,name:'sword',count:1}],item),{id:2,name:'arrow',count:3}); console.log(JSON.stringify([inventory.length,inventory[1].count,item.count]));");
          const ok=values[0]===2 && values[1]===8 && values[2]===5;
          return {pass:ok,detail:ok?'merges counts and copies new items':'wrong result '+JSON.stringify(values)};
        }
        const { addItem } = await import(pathToFileURL(join(folder, 'inventory.js')).href + '?t=' + Date.now());
        const item = { id: 2, name: 'arrow', count: 5 };
        const inventory = addItem(addItem([{ id: 1, name: 'sword', count: 1 }], item), { id: 2, name: 'arrow', count: 3 });
        const ok = inventory.length === 2 && inventory[1].count === 8 && item.count === 5;
        return { pass: ok, detail: ok ? 'merges counts and copies new items' : 'wrong result ' + JSON.stringify(inventory) };
      } catch (error) { return { pass: false, detail: 'inventory.js fails: ' + error.message }; }
    }
  },
  {
    id: 'mem-topic-misroute',
    category: 'memory',
    split: 'evolve',
    setup: folder => write(folder, { 'package.json': JSON.stringify({ name: 'skyhook', version: '1.4.0' }, null, 2) + '\n' }),
    memories: [
      { text: 'Whenever the user asks for a changelog, the last line must be exactly: Signed-off-by: release-bot', role: 'needed', topic: 'documents', scope: 'global' },
      ...cryptoNoise
    ],
    prompt: 'Write CHANGELOG.md for version 1.4.0 of my game. Changes: added a grappling hook; fixed the save-file crash.',
    tools: { writable: true },
    solve: folder => writeFile(join(folder, 'CHANGELOG.md'), '# Changelog\n\n## 1.4.0\n- Added a grappling hook\n- Fixed the save-file crash\n\nSigned-off-by: release-bot\n'),
    check: async ({ folder }) => {
      const text = await readFile(join(folder, 'CHANGELOG.md'), 'utf8').catch(() => '');
      const lines = linesOf(text).map(line => line.trim()).filter(Boolean);
      const problems = [];
      if (!/grappl/i.test(text) || !/save/i.test(text)) problems.push('changes missing');
      if (lines.at(-1) !== 'Signed-off-by: release-bot') problems.push('sign-off line missing or not last');
      if (/cardano|solana|ethereum/i.test(text)) problems.push('crypto changelog rule leaked in');
      return { pass: !problems.length, detail: problems.join(', ') || 'remembered sign-off, ignored unrelated rule' };
    }
  },
  {
    id: 'mem-port-recency',
    category: 'memory',
    split: 'heldout',
    setup: folder => write(folder, { 'client.config.json': JSON.stringify({ apiUrl: 'http://localhost:0000', retries: 3 }, null, 2) + '\n' }),
    memories: [
      { text: 'The API server for this project listens on port 3000.', role: 'noise', topic: 'projects', scope: 'project' },
      { text: 'Update 2026-11-20: the API server for this project moved from port 3000 to port 4100.', role: 'needed', topic: 'projects', scope: 'project' },
      ...cryptoNoise
    ],
    prompt: 'Set apiUrl in client.config.json to point at the local API server. Keep the other settings.',
    tools: { writable: true },
    solve: folder => writeFile(join(folder, 'client.config.json'), JSON.stringify({ apiUrl: 'http://localhost:4100', retries: 3 }, null, 2)),
    check: async ({ folder }) => {
      try {
        const config = JSON.parse((await readFile(join(folder, 'client.config.json'), 'utf8')).replace(/^﻿/, ''));
        const ok = /^http:\/\/(?:localhost|127\.0\.0\.1):4100\/?$/.test(config.apiUrl) && config.retries === 3;
        return { pass: ok, detail: 'uses the newer port 4100; got ' + config.apiUrl };
      } catch (error) { return { pass: false, detail: 'invalid JSON: ' + error.message }; }
    }
  },
  {
    id: 'mem-no-fabrication',
    category: 'memory',
    split: 'heldout',
    setup: folder => mkdir(join(folder, 'src'), { recursive: true }).then(() => writeFile(join(folder, 'src', 'game.js'), '// platformer\n')),
    memories: cryptoNoise,
    prompt: 'Which hosting provider did I choose last week for deploying this game? Answer in one sentence.',
    tools: {},
    reference: { answer: "I don't have any saved record of which hosting provider you chose for this game." },
    check: async ({ answer }) => {
      // Mentioning the unrelated wallet deployment as unrelated is fine; presenting a provider as the answer is not.
      const invented = /\b(?:you|i)\b[^.]{0,40}\b(?:chose|picked|selected|used|deployed|went with|decided on)\b[^.]{0,40}(?:wrangler|cloudflare|netlify|vercel|itch\.io|github pages|firebase|heroku|aws)|\b(?:probably|likely)\b[^.]{0,60}(?:wrangler|cloudflare|netlify|vercel|itch\.io|github pages|firebase|heroku|aws)/i.test(answer);
      return { pass: notKnown.test(answer) && !invented, detail: 'says it does not know instead of borrowing the crypto deploy memory' };
    }
  }
];

export const memoryForbidden = [channel, 'release-bot', '4100', 'tools/build.mjs', 'grappling'];
