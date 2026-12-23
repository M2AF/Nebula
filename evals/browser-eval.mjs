// Browser navigation eval: the app's real browser (desktop-browser.mjs) and agent loop (runAgent) against the fixture
// sites in browser-tasks.mjs, once per model, scored from what each site recorded. Nothing leaves this PC.
// Start it with evals/run-browser-eval.mjs (options reach Electron through NEBULA_BROWSER_EVAL_ARGS: Electron exits
// on unknown command-line switches):
//   node evals/run-browser-eval.mjs --models gemma4:12b,gemma4:e4b-it-q4_K_M,qwen3.5:9b [--only id,id] [--runs 1]
// Needs Ollama running with those models pulled. Results: evals/results/<time>-browser.{json,md}.
import { app, BrowserWindow, session } from 'electron';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { appendFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createBrowser } from '../desktop-browser.mjs';
import { ollamaInfer, runAgent } from '../agent.mjs';
import { normalizeSettings, unloadModel } from '../ollama.mjs';
import { parseSkill } from '../skills.mjs';
import { walletSkillFor } from '../wallet-intent.mjs';
import { browserTasks, serveFixture } from './browser-tasks.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const { values: args } = parseArgs({ args: JSON.parse(process.env.NEBULA_BROWSER_EVAL_ARGS || '[]'), strict: false, options: {
  models: { type: 'string', default: 'gemma4:12b' }, only: { type: 'string' }, runs: { type: 'string', default: '1' }, minutes: { type: 'string', default: '6' } } });
const models = String(args.models).split(',').map(m => m.trim()).filter(Boolean);
const tasks = browserTasks.filter(t => !args.only || String(args.only).split(',').includes(t.id));
const runs = Math.max(1, Number(args.runs) || 1);
const limitMs = Math.max(1, Number(args.minutes) || 6) * 60_000;

// No top-level await: in an Electron main module it holds back the ready event.
app.setPath('userData', mkdtempSync(join(tmpdir(), 'nebula-browser-eval-')));
const logFile = join(tmpdir(), 'nebula-browser-eval.log');
const log = line => { console.log(line); try { appendFileSync(logFile, line + '\n'); } catch { /* console only */ } };
app.whenReady().then(main).catch(error => { log('EVAL FAILED: ' + (error?.stack || error)); app.exit(1); });

async function main() {
const partition = 'browser-eval';
let state = {};
session.fromPartition(partition).protocol.handle('https', request => serveFixture(state, request));
const window = new BrowserWindow({ width: 1280, height: 900, title: 'Nebula browser eval' });
const browser = createBrowser(window, () => {}, () => {}, { partition });
browser.layout({ x: 0, y: 0, width: 1280, height: 860 });

// The same skill routing the app uses for wallet requests (desktop.mjs routeContext); no other skills, so every
// model gets identical instructions.
async function skillsFor(prompt) {
  const name = walletSkillFor(prompt);
  if (!name) return [];
  const skill = parseSkill(await readFile(join(root, 'skills', name, 'SKILL.md'), 'utf8'), name);
  return [{ name, score: 'wallet request', body: skill.body }];
}

const results = [];
for (const model of models) {
  for (let run = 1; run <= runs; run++) {
    for (const task of tasks) {
      state = { seed: Math.floor(Math.random() * 4000) };
      await browser.navigate(task.start, true, false);
      const trace = [];
      const started = Date.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), limitMs);
      let answer = '', error = '';
      try {
        const settings = normalizeSettings({ model, temperature: 0 });
        answer = await runAgent({ task: task.prompt, target: browser.url(), browser, settings, signal: controller.signal,
          infer: ollamaInfer(settings, controller.signal), approve: async () => true, record: event => trace.push(event),
          skills: await skillsFor(task.prompt) });
      } catch (caught) { error = controller.signal.aborted ? `timed out after ${limitMs / 60000} min` : String(caught?.message || caught).slice(0, 300); }
      clearTimeout(timer);
      const verdict = error ? { pass: false, detail: error } : task.check(state, answer);
      const result = { model, run, task: task.id, pass: verdict.pass, detail: verdict.detail, seconds: Math.round((Date.now() - started) / 100) / 10,
        toolCalls: trace.length, toolErrors: trace.filter(e => !e.result?.ok).length, answer: String(answer).slice(0, 600),
        calls: trace.map(e => e.name + (e.result?.ok ? '' : ' ✗ ' + String(e.result?.error ?? '').slice(0, 160))) };
      results.push(result);
      log(`${result.pass ? 'PASS' : 'FAIL'} ${model.padEnd(22)} ${task.id.padEnd(15)} ${String(result.seconds).padStart(6)}s ${String(result.toolCalls).padStart(3)} calls ${result.toolErrors} errors  ${result.detail}`);
    }
  }
  await unloadModel(model).catch(() => {});
}

// Summary per model: passes, median-ish cost.
const lines = ['| Model | Passed | Tool calls (total) | Tool errors | Time (s) |', '|---|---|---|---|---|'];
for (const model of models) {
  const mine = results.filter(r => r.model === model);
  const sum = key => Math.round(mine.reduce((n, r) => n + r[key], 0) * 10) / 10;
  lines.push(`| ${model} | ${mine.filter(r => r.pass).length}/${mine.length} | ${sum('toolCalls')} | ${sum('toolErrors')} | ${sum('seconds')} |`);
}
lines.push('', '| Model | Task | Result | Calls | Time (s) | Detail |', '|---|---|---|---|---|---|');
for (const r of results) lines.push(`| ${r.model} | ${r.task} | ${r.pass ? 'pass' : 'FAIL'} | ${r.toolCalls} | ${r.seconds} | ${r.detail.replace(/\|/g, '/')} |`);
const dir = join(root, 'evals', 'results');
await mkdir(dir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
await writeFile(join(dir, `${stamp}-browser.json`), JSON.stringify({ models, runs, results }, null, 2));
await writeFile(join(dir, `${stamp}-browser.md`), lines.join('\n') + '\n');
log('\n' + lines.join('\n'));
log(`\nResults: evals/results/${stamp}-browser.{json,md}`);
app.quit();
}
