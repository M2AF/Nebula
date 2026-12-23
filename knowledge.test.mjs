import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseSkill, SkillLibrary } from './skills.mjs';
import { MemoryStore, runSummary } from './memory.mjs';
import { SemanticIndex } from './semantic-index.mjs';
import { embeddingModel, keywordScore, VectorCache } from './embeddings.mjs';
import { buildSystemPrompt, buildTurnContext, runAgent } from './agent.mjs';

const ollama = await fetch('http://127.0.0.1:11434/api/tags', { signal: AbortSignal.timeout(2000) })
  .then(response => response.json()).then(data => data.models?.some(model => model.name.startsWith(embeddingModel))).catch(() => false);
const call = (name, args) => ({ function: { name, arguments: args } });

async function tempFolder(t) {
  const folder = await mkdtemp(join(tmpdir(), 'gemma-knowledge-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

test('parses frontmatter with quoted and folded descriptions', () => {
  const folded = parseSkill('---\nname: demo\ndescription: >\n  First line\n  second line.\nversion: 1\n---\n# Body\nText', 'demo-dir');
  assert.equal(folded.name, 'demo-dir');
  assert.equal(folded.title, 'demo');
  assert.equal(folded.description, 'First line second line.');
  assert.equal(folded.body, '# Body\nText');
  assert.equal(parseSkill('---\ndescription: "Quoted: value"\n---\nx').description, 'Quoted: value');
  assert.equal(parseSkill('# Plain skill\nDo things').description, 'Plain skill');
});

test('skill tools load instructions and stay inside the skill folder', async t => {
  const root = await tempFolder(t);
  const dir = join(root, 'pdf-tools');
  await mkdir(join(dir, 'references'), { recursive: true });
  await writeFile(join(dir, 'SKILL.md'), '---\nname: pdf-tools\ndescription: Work with PDF files.\n---\nUse pypdf.');
  await writeFile(join(dir, 'references', 'api.md'), 'API notes');
  const library = new SkillLibrary({ cache: new VectorCache(null) });
  library.set({ 'pdf-tools': { content: '---\nname: pdf-tools\ndescription: Work with PDF files.\n---\nUse pypdf.', dir }, mine: { content: 'Write haiku about the topic.' } });
  const [load, read] = library.agentTools();
  assert.equal((await load.run({ name: 'pdf-tools' })).data.instructions, 'Use pypdf.');
  assert.deepEqual((await read.run({ name: 'pdf-tools', path: '.' })).data.files.sort(), ['SKILL.md', 'references/api.md']);
  assert.equal((await read.run({ name: 'pdf-tools', path: 'references/api.md' })).data.text, 'API notes');
  assert.ok((await read.run({ name: '.', path: 'pdf-tools' })).data.files.includes('SKILL.md'));
  await assert.rejects(read.run({ name: 'pdf-tools', path: '../outside' }), /outside|ENOENT/);
  await assert.rejects(load.run({ name: 'nope' }), /Unknown skill/);
  const ranked = await library.route('extract text from a PDF file');
  assert.equal(ranked[0].name, 'pdf-tools');
});

test('each message carries its skill catalog, active skills and recalled memory; the system prompt keeps the rest', () => {
  const prompt = buildTurnContext({
    skills: [{ name: 'debug', body: 'Gather evidence first.' }],
    skillCatalog: [{ name: 'debug', description: 'Debug things' }, { name: 'github', description: 'Git and GitHub' }],
    recalled: [{ kind: 'fact', created: '2026-11-01', text: 'User prefers pnpm.' }]
  }) + buildSystemPrompt({ hiddenTools: 5 });
  assert.match(prompt, /Active skill "debug"[\s\S]*Gather evidence first/);
  assert.match(prompt, /- github: Git and GitHub/);
  assert.doesNotMatch(prompt, /- debug: Debug things/);
  assert.match(prompt, /User prefers pnpm/);
  assert.match(prompt, /5 more tools are available but not loaded/);
});

test('tool_search enables hidden tools and custom tools are schema-validated', async () => {
  let ran = 0;
  const hiddenTool = {
    hidden: true, risk: 'read', run: async () => { ran++; return { data: { rows: 3 } }; },
    definition: { type: 'function', function: { name: 'mcp_db_execute_sql', description: 'Run a SQL query on the database', parameters: {
      type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } } }
  };
  const seenTools = [];
  const replies = [
    { tool_calls: [call('mcp_db_execute_sql', { query: 'select 1' })] },
    { tool_calls: [call('tool_search', { query: 'sql database query' })] },
    { tool_calls: [call('mcp_db_execute_sql', {})] },
    { tool_calls: [call('mcp_db_execute_sql', { query: 'select 1' })] },
    { content: 'done' }
  ];
  const trace = [];
  await runAgent({ task: 't', extraTools: [hiddenTool], record: event => trace.push(event),
    infer: async (messages, tools, options) => { if (options?.silent) return { content: 'diagnosis' }; seenTools.push(tools.map(tool => tool.function.name)); return replies.shift(); } });
  assert.ok(!seenTools[0].includes('mcp_db_execute_sql'));
  // A hidden tool called by its exact name is enabled and run, as tool_search would have done.
  assert.equal(trace[0].result.ok, true);
  assert.equal(trace[0].result.rows, 3);
  assert.ok(seenTools[1].includes('mcp_db_execute_sql'), 'and stays offered');
  assert.deepEqual(trace[1].result.enabled, [], 'nothing left to enable');
  assert.match(trace[2].result.error, /Invalid tool arguments/);
  assert.equal(trace[3].result.rows, 3);
  assert.equal(ran, 2, 'the direct call and the valid retry both ran; the invalid one did not');
});

test('memory store saves, dedupes, recalls, rejects secrets, and forgets', async t => {
  const folder = await tempFolder(t);
  const store = await new MemoryStore(join(folder, 'memory.json')).load();
  const [save, search] = store.agentTools('chat-1');
  await save.run({ fact: 'The user deploys the ChainLens app with Cloudflare Workers.' });
  if (ollama) assert.equal((await save.run({ fact: 'The user deploys the ChainLens app with Cloudflare Workers.' })).data.saved, false);
  await store.add(runSummary('Fix the failing vitest suite', 'Updated the mock and all tests pass.', ['shell_run', 'workspace_edit']), { kind: 'run' });
  await assert.rejects(save.run({ fact: 'api_key: sk-123456' }), /secret/);
  const found = (await search.run({ query: 'how does the user deploy ChainLens' })).data.results;
  assert.match(found[0].text, /Cloudflare Workers/);
  const reloaded = await new MemoryStore(join(folder, 'memory.json')).load();
  assert.equal(reloaded.list().length, 2);
  await reloaded.remove(found[0].id);
  assert.equal(reloaded.list().length, 1);
});

test('semantic index finds code by meaning and refreshes changed files', { skip: !ollama && 'needs ' + embeddingModel + ' in Ollama', timeout: 60000 }, async t => {
  const folder = await tempFolder(t);
  await mkdir(join(folder, 'src'));
  await mkdir(join(folder, 'node_modules'));
  await writeFile(join(folder, 'src', 'db.js'), 'import pg from "pg";\nexport const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });\n');
  await writeFile(join(folder, 'src', 'ui.css'), '.button { color: red; border-radius: 4px; }\n');
  await writeFile(join(folder, 'node_modules', 'skip.js'), 'database connection pool');
  const cacheDir = await tempFolder(t);
  const index = new SemanticIndex(join(cacheDir, 'vectors.json'));
  const first = await index.search(folder, 'where is the database connection configured');
  assert.equal(first.results[0].path, 'src/db.js');
  assert.ok(first.results.every(result => !result.path.startsWith('node_modules')));
  assert.equal(first.files, 2);
  const again = await index.search(folder, 'button styling');
  assert.equal(again.embedded, 0);
  assert.equal(again.results[0].path, 'src/ui.css');
});

// A fake Ollama /api/embed: each text becomes a vector from its words, so equal texts match exactly.
function fakeEmbeddings(t) {
  const real = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init) => {
    const { model, input } = JSON.parse(init.body);
    seen.push({ model, input });
    const vector = text => Array.from({ length: 8 }, (_, i) => [...text].reduce((sum, c, j) => sum + ((c.charCodeAt(0) * (i + 1) + j) % 7), 1));
    return new Response(JSON.stringify({ embeddings: input.map(vector) }), { status: 200 });
  };
  t.after(() => { globalThis.fetch = real; });
  return seen;
}

test('vectors from the old embedding model are never compared with new ones', async t => {
  const folder = await tempFolder(t);
  const legacy = join(folder, 'vectors.json');
  await writeFile(legacy, JSON.stringify({ abc: Buffer.from(new Float32Array([1, 0]).buffer).toString('base64') }));
  const cache = await new VectorCache(legacy).load();
  assert.equal(cache.entries.size, 0, 'the old flat file was nomic-embed-text and is dropped');
  const seen = fakeEmbeddings(t);
  await cache.vectors(['hello']);
  await cache.save();
  assert.equal(seen[0].model, embeddingModel);
  assert.match(seen[0].input[0], /^title: none | text: hello$/, 'embeddinggemma document wording');
  const again = await new VectorCache(legacy).load();
  assert.equal(again.entries.size, 1, 'a file from the current model is kept');
  assert.equal((await new VectorCache(legacy, { model: 'other' }).load()).entries.size, 0);
});

test('memories made with the old model are re-embedded once, keeping every entry', async t => {
  const folder = await tempFolder(t);
  const file = join(folder, 'memory.json');
  const old = Buffer.from(new Float32Array(8).fill(0.3).buffer).toString('base64');
  await writeFile(file, JSON.stringify([
    { id: 'a', kind: 'fact', text: 'Agent Office runs on port 4317.', created: '2026-01-01T00:00:00Z', source: '', vector: old },
    { id: 'b', kind: 'lesson', text: 'Keep delegated prompts short.', created: '2026-01-02T00:00:00Z', source: '', vector: null }
  ]));
  const store = await new MemoryStore(file).load();
  assert.equal(store.entries.filter(entry => store.comparable(entry)).length, 0, 'nothing comparable before re-embedding');
  const seen = fakeEmbeddings(t);
  assert.equal(await store.reembed(), 2);
  assert.ok(seen.every(call => call.model === embeddingModel));
  const reloaded = await new MemoryStore(file).load();
  assert.deepEqual(reloaded.list().map(entry => entry.id).sort(), ['a', 'b'], 'texts and ids kept');
  assert.ok(reloaded.entries.every(entry => entry.vectorModel === embeddingModel && reloaded.comparable(entry)));
  assert.equal(await reloaded.reembed(), 0, 'nothing left to do');
  assert.equal((await reloaded.add('Agent Office runs on port 4317.')).duplicate, true, 'duplicates found with the new model');
});

test('keyword score fallback matches word stems', () => {
  assert.ok(keywordScore('deploy cloudflare worker', 'Deploying apps to Cloudflare Workers') > 0.6);
  assert.equal(keywordScore('poem', 'SQL database'), 0);
});
