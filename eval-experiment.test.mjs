import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promoteExperiment, runImprove } from './eval.mjs';

const INITIAL = '- Keep answers short.';
const CANDIDATE = '- Keep answers short.\n- Read the relevant files before answering.';

// Scripted evaluator: the candidate fixes training case "b"; held-out results are configurable.
const scripted = ({ heldoutAfter = [true, true] } = {}) => async ({ guidance, split }) => {
  const improved = guidance.includes('Read the relevant files');
  const rows = split === 'heldout'
    ? [['h1', true], ['h2', improved ? heldoutAfter[1] : false]].map(([id, pass], index) => ({ id, split, pass: index === 0 && improved ? heldoutAfter[0] : pass, calls: [], category: 'files' }))
    : [['a', true], ['b', improved]].map(([id, pass]) => ({ id, split, pass, calls: [], category: 'files' }));
  const passed = rows.filter(row => row.pass).length;
  return { passed, total: rows.length, score: passed / rows.length, avgCalls: 2, results: rows };
};
const propose = async () => ({ guidance: CANDIDATE, problemId: null, problem: 'answers skip reading', predicted: ['b'], structured: true });

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'gemma-eval-experiment-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  const files = { guidance: join(dir, 'learned', 'guidance.md'), sim: join(dir, 'learned', 'sim.json'), history: join(dir, 'learned', 'history.jsonl') };
  await mkdir(join(dir, 'learned'));
  await writeFile(files.guidance, INITIAL);
  await writeFile(files.history, '{"old":true}\n');
  return { dir, files, experimentDir: join(dir, 'experiment') };
}

const quiet = { log: () => {}, out: () => {} };
const improve = (env, evaluateFn = scripted()) => runImprove({ rounds: 1, experimentDir: env.experimentDir, guidanceSource: env.files.guidance,
  simSeed: env.files.sim, evaluateFn, proposeFn: propose, ...quiet });

test('an improvement experiment writes only into its own folder', async t => {
  const env = await setup(t);
  const result = await improve(env);
  assert.equal(result.eligible, true);
  assert.equal(await readFile(env.files.guidance, 'utf8'), INITIAL, 'live guidance unchanged');
  assert.equal(await readFile(env.files.history, 'utf8'), '{"old":true}\n', 'live history unchanged');
  await assert.rejects(readFile(env.files.sim), { code: 'ENOENT' }, 'no live memory written');
  assert.deepEqual((await readdir(env.experimentDir)).sort(),
    ['baseline.json', 'candidate-1.json', 'candidate.md', 'heldout-after.json', 'heldout-before.json', 'history.jsonl', 'result.json', 'sim.json']);
});

test('promote adopts a verified candidate once, with its memory and history', async t => {
  const env = await setup(t);
  await improve(env);
  assert.equal(await promoteExperiment(env.experimentDir, env.files), true);
  assert.equal(await readFile(env.files.guidance, 'utf8'), CANDIDATE + '\n');
  const sim = JSON.parse(await readFile(env.files.sim, 'utf8'));
  assert.ok(sim.problems.some(problem => problem.attempts.some(attempt => attempt.accepted)), 'accepted attempt recorded');
  const history = (await readFile(env.files.history, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(history[0].old, true);
  assert.equal(history.at(-1).accepted, true);
  await assert.rejects(promoteExperiment(env.experimentDir, env.files), /changed/, 'a second promote is refused');
});

test('promote refuses changed guidance, tampered evidence and held-out regressions', async t => {
  const changed = await setup(t);
  await improve(changed);
  await writeFile(changed.files.guidance, '- Someone edited this meanwhile.');
  await assert.rejects(promoteExperiment(changed.experimentDir, changed.files), /changed/);
  assert.equal(await readFile(changed.files.guidance, 'utf8'), '- Someone edited this meanwhile.');

  const tampered = await setup(t);
  await improve(tampered);
  const afterFile = join(tampered.experimentDir, 'heldout-after.json');
  const after = JSON.parse(await readFile(afterFile, 'utf8'));
  after.results[0].pass = false;
  await writeFile(afterFile, JSON.stringify(after));
  await assert.rejects(promoteExperiment(tampered.experimentDir, tampered.files), /regression/);
  assert.equal(await readFile(tampered.files.guidance, 'utf8'), INITIAL);

  const regressed = await setup(t);
  const result = await improve(regressed, scripted({ heldoutAfter: [false, true] }));
  assert.equal(result.eligible, false);
  await assert.rejects(promoteExperiment(regressed.experimentDir, regressed.files), /no candidate/);
  assert.equal(await readFile(regressed.files.guidance, 'utf8'), INITIAL);
});

test('promote refuses when the memory changed after the experiment ran', async t => {
  const env = await setup(t);
  await improve(env);
  await writeFile(env.files.sim, JSON.stringify({ version: 1, problems: [] }));
  await assert.rejects(promoteExperiment(env.experimentDir, env.files), /memory changed/);
  assert.equal(await readFile(env.files.guidance, 'utf8'), INITIAL);
});

test('experiments cannot run inside the app folder', async () => {
  const inside = join(fileURLToPath(new URL('./', import.meta.url)), 'learned', 'experiment-test');
  await assert.rejects(runImprove({ experimentDir: inside, evaluateFn: scripted(), proposeFn: propose, ...quiet }), /outside the app folder/);
});
