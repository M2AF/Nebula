// Shareable setup: skills from the app, Claude and Codex (one per name), and the first-run model check.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createServer } from 'node:http';
import { checkModels, deleteModel, importGgufModel, installedModelDetails, installedModels, pullModel } from './ollama.mjs';
import { rateTokenBudgets } from './token-budget.mjs';
import { SkillLibrary, loadInstalledSkills, loadSkillFolders, skillKey, skillSources } from './skills.mjs';
import { buildTurnContext } from './agent.mjs';

test('routing policy precedes task skills without taking their place or duplicating loads', () => {
  const library = new SkillLibrary();
  const selected = [{ name: 'coding-javascript', body: 'Handle async cleanup.' }];
  assert.deepEqual(library.withRoutingSkill(selected), selected, 'older libraries work without a router');
  library.set({ 'skill-library': { content: skill('skill-library', 'Choose skills before tools.') } });
  const active = library.withRoutingSkill([...selected, { name: 'skill-library', body: 'stale' }]);
  assert.deepEqual(active.map(entry => entry.name), ['skill-library', 'coding-javascript']);
  assert.equal(active[1], selected[0], 'task instructions are preserved');
  const context = buildTurnContext({ skills: active, skillCatalog: [{ name: 'skill-library', description: 'router' }] });
  assert.ok(context.indexOf('Choose skills before tools.') < context.indexOf('Handle async cleanup.'));
  assert.equal(context.match(/Active skill "skill-library"/g).length, 1);
  assert.equal(library.withRoutingSkill([])[0].name, 'skill-library', 'also works with explicit/forced selection');
});

const skill = (name, text) => '---\nname: ' + name + '\ndescription: ' + text + '\n---\n\n' + text + '\n';

async function tree(root, files) {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(root, path, '..'), { recursive: true });
    await writeFile(join(root, path), text);
  }
}

test('skills come from the app, then Claude, then Codex, one per name ignoring case', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gemma-skills-'));
  try {
    const appDir = join(home, 'app-skills');
    await tree(home, {
      'app-skills/agent-office/SKILL.md': skill('agent-office', 'app copy'),
      '.claude/skills/agent-office/SKILL.md': skill('agent-office', 'claude copy loses to the app'),
      '.claude/skills/GitHub/SKILL.md': skill('github', 'claude github'),
      '.claude/skills/only-claude/SKILL.md': skill('only-claude', 'claude only'),
      '.claude/skills/not-a-skill/readme.md': 'no SKILL.md here',
      '.codex/skills/github/SKILL.md': skill('github', 'codex github loses to claude'),
      '.codex/skills/only-codex/SKILL.md': skill('only-codex', 'codex only'),
      '.codex/skills/.system/imagegen/SKILL.md': skill('imagegen', 'codex system skill'),
      '.codex/skills/.system/only-codex/SKILL.md': skill('only-codex', 'system copy loses to the user copy')
    });
    const skills = await loadInstalledSkills(skillSources(appDir, home));
    assert.deepEqual(Object.keys(skills).sort(), ['agent-office', 'github', 'imagegen', 'only-claude', 'only-codex']);
    assert.equal(skills['agent-office'].source, 'app');
    assert.match(skills['agent-office'].content, /app copy/);
    assert.equal(skills.github.source, 'claude');
    assert.match(skills.github.content, /claude github/);
    assert.equal(skills['only-codex'].source, 'codex');
    assert.match(skills['only-codex'].content, /codex only/);
    assert.equal(skills.imagegen.source, 'codex');
    assert.ok(skills.github.dir.endsWith(join('.claude', 'skills', 'GitHub')), 'companion files are read from the winning folder');
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('a PC without Claude or Codex gets just the app skills, and a broken folder is skipped', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gemma-skills-'));
  try {
    await tree(home, { 'app/blog-post/SKILL.md': skill('blog-post', 'app') });
    assert.deepEqual(await loadSkillFolders(join(home, 'missing')), {});
    const sources = skillSources(join(home, 'app'), home);
    assert.deepEqual(Object.keys(await loadInstalledSkills(sources)), ['blog-post']);
    const failing = async dir => { if (dir.includes('.claude')) throw new Error('denied'); return loadSkillFolders(dir); };
    const original = console.error;
    console.error = () => {};
    try { assert.deepEqual(Object.keys(await loadInstalledSkills(sources, { load: failing })), ['blog-post']); }
    finally { console.error = original; }
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('skill names are lower-case slugs', () => {
  assert.equal(skillKey('visual-Iteration'), 'visual-iteration');
  assert.equal(skillKey('GitHub'), 'github');
  assert.equal(skillKey('My Skill!'), 'my-skill');
  assert.equal(skillKey('__proto__'), 'proto');
});

const json = (body, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => body, text: async () => JSON.stringify(body) });

test('the model check lists missing models, and says when Ollama is not answering', async () => {
  const settings = { model: 'gemma4:12b', fastModel: 'gemma4:e4b-it-q4_K_M' };
  const tags = json({ models: [{ name: 'gemma4:12b', model: 'gemma4:12b' }, { name: 'nomic-embed-text:latest' }] });
  const names = await installedModels({ fetchImpl: async () => tags });
  assert.ok(names.has('nomic-embed-text') && names.has('nomic-embed-text:latest'));
  const result = await checkModels(settings, { embedModel: 'nomic-embed-text', installed: async () => names });
  assert.deepEqual(result, { ollama: true, missing: [{ name: 'gemma4:e4b-it-q4_K_M', role: 'fast', size: 'about 7 GB' }] });
  assert.deepEqual(await checkModels(settings, { installed: async () => null }), { ollama: false, missing: [] });
  assert.equal(await installedModels({ fetchImpl: async () => { throw new Error('ECONNREFUSED'); } }), null);
  const same = await checkModels({ model: 'x', fastModel: 'x' }, { installed: async () => new Set() });
  assert.equal(same.missing.length, 1, 'one model used for both is listed once');
});

function streamOf(lines) {
  const encoder = new TextEncoder();
  // Split mid-line to check that partial chunks are joined.
  const text = lines.map(line => JSON.stringify(line)).join('\n') + '\n';
  const middle = Math.floor(text.length / 2);
  return { ok: true, body: (async function* () { yield encoder.encode(text.slice(0, middle)); yield encoder.encode(text.slice(middle)); })() };
}

test('downloading a model reports progress and fails clearly', async () => {
  const progress = [];
  await pullModel('gemma4:12b', {
    fetchImpl: async () => streamOf([{ status: 'pulling manifest' }, { status: 'pulling abc', total: 100, completed: 40 }, { status: 'success' }]),
    onProgress: info => progress.push(info)
  });
  assert.deepEqual(progress.map(item => item.status), ['pulling manifest', 'pulling abc', 'success']);
  assert.equal(progress[1].completed, 40);
  await assert.rejects(pullModel('nope', { fetchImpl: async () => streamOf([{ error: 'pull model manifest: file does not exist' }]) }), /could not download nope: pull model manifest/);
  await assert.rejects(pullModel('cut', { fetchImpl: async () => streamOf([{ status: 'pulling abc', total: 100, completed: 10 }]) }), /stopped before it finished/);
  await assert.rejects(pullModel('bad', { fetchImpl: async () => json({ error: 'busy' }, false) }), /could not download bad: busy/);
});

test('rateTokenBudgets sizes an Unsloth ollama/<tag> model like the Ollama tag itself', () => {
  const hw = { gpu: { name: 'RX 9070', vram: 16 * 1e9, vendor: 'amd' }, ram: 32 * 1e9 };
  const installedModels = [{ name: 'gemma4:31b', size: 40e9 }];   // larger than the name heuristic's 18 GB
  for (const [plain, unsloth] of [['gemma4:12b', 'ollama/gemma4:12b'], ['gemma4:31b', 'ollama/gemma4:31b']]) {
    const a = rateTokenBudgets({ hardware: hw, smartModel: plain, numCtx: 65536, installedModels });
    const b = rateTokenBudgets({ hardware: hw, smartModel: unsloth, numCtx: 65536, installedModels });
    assert.deepEqual(b.smartContext, a.smartContext, unsloth);
  }
  assert.equal(rateTokenBudgets({ hardware: hw, smartModel: 'ollama/gemma4:31b', numCtx: 65536, installedModels }).smartContext.fit, 'too-big');
});

test('rateTokenBudgets rates Smart, Qwen context, Qwen output balance, and CPU fallback for PC hardware', () => {
  const hw = { gpu: { name: 'RX 9070', vram: 16 * 1e9, vendor: 'amd' }, ram: 32 * 1e9 };
  const ok = rateTokenBudgets({ hardware: hw, smartModel: 'gemma4:12b', qwenModel: 'qwen4-quality:ud-q4_k_xl', numCtx: 65536, qwenContext: 65536, qwenOutput: 24576, cpuContext: 8192, ollamaLongContext: true, cpuAllowPaging: false });
  assert.equal(ok.smartContext.fit, 'fits');
  assert.equal(ok.qwenContext.fit, 'fits');
  assert.equal(ok.qwenOutput.fit, 'fits');
  assert.equal(ok.cpuContext.fit, 'too-big', 'Qwen4 CPU fallback needs paging on 32 GB RAM');

  const q8 = rateTokenBudgets({ hardware: hw, smartModel: 'gemma4:12b-it-q8_0', qwenModel: 'qwen4-quality:ud-q4_k_xl', numCtx: 32768, qwenContext: 131072, qwenOutput: 32768, cpuContext: 8192, ollamaLongContext: true, cpuAllowPaging: true });
  assert.equal(q8.smartContext.fit, 'fits');
  assert.equal(q8.qwenContext.fit, 'fits');
  assert.equal(q8.cpuContext.fit, 'slower');

  const clamped = rateTokenBudgets({ hardware: hw, qwenContext: 16384, qwenOutput: 16384 });
  assert.equal(clamped.qwenOutput.fit, 'too-big');
  assert.match(clamped.qwenOutput.label, /Clamped to 8,192/);
});

test('installedModelDetails, deleteModel, and importGgufModel work against Ollama HTTP endpoints', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nebula-gguf-import-'));
  const gguf = join(dir, 'custom-test.gguf');
  const proj = join(dir, 'mmproj-test.gguf');
  await writeFile(gguf, 'GGUF-FAKE-WEIGHTS-DATA');
  await writeFile(proj, 'GGUF-FAKE-PROJECTOR');
  const blobs = new Map();
  let createdBody = null;
  let deletedName = null;
  const server = createServer(async (req, res) => {
    if (req.url === '/api/tags') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ models: [{ name: 'gemma4:12b', size: 8e9, details: { family: 'gemma4', parameter_size: '12B', quantization_level: 'Q4_K_M' } }] }));
      return;
    }
    if (req.url === '/api/delete' && req.method === 'DELETE') {
      let raw = ''; for await (const c of req) raw += c;
      deletedName = JSON.parse(raw).model;
      res.end('{}');
      return;
    }
    if (req.url.startsWith('/api/blobs/')) {
      const digest = req.url.slice('/api/blobs/'.length);
      if (req.method === 'HEAD') { res.statusCode = blobs.has(digest) ? 200 : 404; res.end(); return; }
      const chunks = []; for await (const c of req) chunks.push(c);
      blobs.set(digest, Buffer.concat(chunks));
      res.statusCode = 201; res.end(); return;
    }
    if (req.url === '/api/create' && req.method === 'POST') {
      let raw = ''; for await (const c of req) raw += c;
      createdBody = JSON.parse(raw);
      res.setHeader('content-type', 'application/x-ndjson');
      res.end(JSON.stringify({ status: 'creating model layer' }) + '\n' + JSON.stringify({ status: 'success' }) + '\n');
      return;
    }
    res.statusCode = 404; res.end('{}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const host = 'http://127.0.0.1:' + server.address().port;
  try {
    const details = await installedModelDetails({ host });
    assert.equal(details.length, 1);
    assert.equal(details[0].name, 'gemma4:12b');
    assert.equal(details[0].quantization, 'Q4_K_M');

    const steps = [];
    const imported = await importGgufModel({ name: 'my-qwen:local', ggufPath: gguf, projectorPath: proj, preset: 'qwen4', host, onProgress: p => steps.push(p.step) });
    assert.equal(imported.name, 'my-qwen:local');
    assert.ok(imported.digest.startsWith('sha256:'));
    assert.ok(imported.projectorDigest.startsWith('sha256:'));
    assert.equal(blobs.size, 2);
    assert.equal(createdBody.model, 'my-qwen:local');
    assert.equal(createdBody.renderer, 'qwen4');
    assert.deepEqual(Object.keys(createdBody.files).sort(), ['custom-test.gguf', 'mmproj-test.gguf']);
    assert.ok(steps.includes('hash') && steps.includes('upload') && steps.includes('create'));

    await deleteModel('my-qwen:local', { host });
    assert.equal(deletedName, 'my-qwen:local');
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});
