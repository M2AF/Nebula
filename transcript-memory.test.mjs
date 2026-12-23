import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bm25Scores, codeTokens, rrfCombine } from './embeddings.mjs';
import { TranscriptStore } from './learning.mjs';
import { extractExchanges, TranscriptMemory } from './transcript-memory.mjs';
import {
  connectFunesConfig, disconnectFunesConfig, funesCandidates, funesReadOnlyTools, isFunesConfigured
} from './funes-memory.mjs';

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'nebula-tx-mem-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('codeTokens and bm25Scores rank rare identifiers and error codes accurately', () => {
  const toks = codeTokens('spawnSync EINVAL af_nicole package-windows.mjs');
  assert.ok(toks.includes('spawnsync') && toks.includes('spawn') && toks.includes('sync'));
  assert.ok(toks.includes('einval'));
  assert.ok(toks.includes('af_nicole') && toks.includes('nicole'));

  const docs = [
    'Fixed general layout spacing in settings dialog and updated button colors.',
    'Windows Node 24 spawn("npm.cmd") failed with EINVAL; switched to npm-cli.js with ELECTRON_RUN_AS_NODE=1.',
    'General settings dialog button helper function for Windows.'
  ];
  const scores = bm25Scores('Windows EINVAL npm-cli', docs);
  assert.ok(scores[1] > scores[2] && scores[1] > scores[0], 'Exact error code + filename doc ranks #1');

  const fused = rrfCombine([{ indices: [1, 0, 2], weight: 1 }, { indices: [1, 2, 0], weight: 1 }]);
  assert.ok(fused.get(1) > fused.get(0) && fused.get(1) > fused.get(2));
});

test('extractExchanges splits multi-tool coding transcripts and redacts secrets', () => {
  const chunks = extractExchanges({
    id: 'run-1234',
    folder: 'C:\\proj\\demo',
    task: 'Fix Windows npm spawn crash',
    answer: 'Resolved EINVAL by invoking npm-cli.js directly.',
    created: '2026-12-10T01:00:00.000Z',
    tools: ['shell_run', 'workspace_edit'],
    failures: 1,
    messages: [
      { role: 'user', content: 'Why does Download Kokoro fail?' },
      {
        role: 'assistant',
        content: 'Checking the error trace.',
        tool_calls: [{ function: { name: 'shell_run', arguments: { command: 'node test.mjs', token: 'sk-1234567890abcdef1234567890abcdef' } } }]
      },
      { role: 'tool', tool_name: 'shell_run', content: 'Error: spawn npm.cmd EINVAL at ChildProcess.spawn' }
    ]
  });

  assert.equal(chunks.length, 2, 'Produces overview chunk #0 plus tool exchange chunk #1');
  assert.equal(chunks[0].id, 'run-1234#0');
  assert.equal(chunks[1].id, 'run-1234#1');
  assert.match(chunks[1].text, /EINVAL/);
  assert.ok(!chunks[1].text.includes('sk-1234567890abcdef1234567890abcdef'), 'Redacts secret tokens from indexed exchanges');
  assert.ok(chunks[0].snippet.length <= 280, 'Keeps recall snippets compact');
});

test('TranscriptMemory syncs TranscriptStore runs, recalls with BM25 hybrid search, fetches exact exchange, and respects thumbs-down', async t => {
  const dir = await tempDir(t);
  const store = new TranscriptStore(join(dir, 'transcripts'));
  const run1 = await store.save({
    chatId: 'chat-a',
    folder: 'C:\\work\\nebula',
    task: 'Debug Kokoro download failure on Windows',
    answer: 'Invoked npm-cli.js through ELECTRON_RUN_AS_NODE=1 to bypass CVE-2024-27980 EINVAL.',
    tools: ['shell_run', 'workspace_patch'],
    failed: ['shell_run'],
    messages: [
      { role: 'assistant', content: 'Reproducing spawn error', tool_calls: [{ function: { name: 'shell_run', arguments: { command: 'npm.cmd install kokoro-js' } } }] },
      { role: 'tool', tool_name: 'shell_run', content: 'Uncaught Error: spawn EINVAL on npm.cmd with shell: false' }
    ]
  });
  const run2 = await store.save({
    chatId: 'chat-b',
    folder: 'C:\\work\\other-app',
    task: 'Add dark theme slots to appearance settings',
    answer: 'Added 10 custom theme slots persisted in localStorage.',
    tools: ['workspace_edit'],
    failed: [],
    messages: [
      { role: 'assistant', content: 'Editing appearance.js', tool_calls: [{ function: { name: 'workspace_edit', arguments: { path: 'appearance.js' } } }] },
      { role: 'tool', tool_name: 'workspace_edit', content: 'Saved 10 custom theme slots.' }
    ]
  });

  const mem = await new TranscriptMemory({ indexFile: join(dir, 'transcript-index.json'), transcriptStore: store }).load();
  const synced = await mem.sync();
  assert.equal(synced.addedRuns, 2);
  assert.equal(mem.stats().runs, 2);

  // Stage 1: recall finds exact EINVAL run and boosts current project
  const hits = await mem.recall('spawn EINVAL npm-cli.js', { folder: 'C:\\work\\nebula', useEmbeddings: false });
  assert.ok(hits.length >= 1);
  assert.equal(hits[0].runId, run1);

  // Project-only filtering isolates C:\work\other-app
  const otherHits = await mem.recall('EINVAL', { folder: 'C:\\work\\other-app', projectOnly: true, useEmbeddings: false });
  assert.equal(otherHits.length, 0);

  // Stage 2: get fetches exact exchange with prev/next navigation
  const full = await mem.get(`${run1}#1`);
  assert.match(full.text, /spawn EINVAL/);
  assert.equal(full.prevId, `${run1}#0`);
  assert.equal(full.nextId, null);

  // Agent tools work end-to-end
  const [recallTool, getTool] = mem.agentTools('C:\\work\\nebula');
  assert.equal(recallTool.risk, 'read');
  assert.equal(getTool.risk, 'read');
  const toolRes = await recallTool.run({ query: 'custom theme slots' });
  assert.equal(toolRes.data.results[0].runId, run2);
  const got = await getTool.run({ id: toolRes.data.results[0].id });
  assert.match(got.data.text, /10 custom theme slots/);

  // Persists across reload & removes thumbs-down runs cleanly
  const reloaded = await new TranscriptMemory({ indexFile: join(dir, 'transcript-index.json'), transcriptStore: store }).load();
  assert.equal(reloaded.stats().runs, 2);
  await store.rate(run1, 'down');
  await reloaded.removeRun(run1);
  assert.equal(reloaded.stats().runs, 1);
});

test('funes-memory manages stdio MCP config cleanly without clobbering other servers', () => {
  const initial = JSON.stringify({ mcpServers: { github: { url: 'https://api.githubcopilot.com/mcp/' } } }, null, 2);
  assert.equal(isFunesConfigured(initial), false);

  const connected = connectFunesConfig(initial, 'C:\\Users\\test\\.local\\bin\\funes.exe');
  assert.equal(isFunesConfigured(connected), true);
  const parsed = JSON.parse(connected);
  assert.equal(parsed.mcpServers.github.url, 'https://api.githubcopilot.com/mcp/');
  assert.equal(parsed.mcpServers.funes.command, 'C:\\Users\\test\\.local\\bin\\funes.exe');
  assert.deepEqual(parsed.mcpServers.funes.args, ['mcp']);
  assert.deepEqual(parsed.mcpServers.funes.readOnlyTools, [...funesReadOnlyTools]);

  const disconnected = disconnectFunesConfig(connected);
  assert.equal(isFunesConfigured(disconnected), false);
  assert.equal(JSON.parse(disconnected).mcpServers.github.url, 'https://api.githubcopilot.com/mcp/');

  const cands = funesCandidates('C:\\custom\\funes.exe', 'C:\\Users\\test', { LOCALAPPDATA: 'C:\\Users\\test\\AppData\\Local' });
  assert.equal(cands[0].toLowerCase(), 'c:\\custom\\funes.exe');
  assert.ok(cands.some(c => c.toLowerCase().endsWith('\\.local\\bin\\funes.exe') || c.toLowerCase().endsWith('/.local/bin/funes')));
});
