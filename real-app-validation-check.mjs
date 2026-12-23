// Real-app validation: drives 8 representative tasks through the real source Electron desktop app
// (Auto thinking, skill router, memory, connector routing, approval UI) against a private ROCm Ollama
// on a non-11434 port, runs the exact same ground-truth checks as representative-runner.mjs,
// and compares each task side-by-side with the direct runAgent runner.
import { _electron as electron } from 'playwright';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { migrateWorkspace } from './workspace-state.mjs';
import { normalizeSettings } from './ollama.mjs';
import { REPRESENTATIVE_TASKS, prepareTaskEnv } from './evals/representative-suite.mjs';
import { runOneTask } from './evals/representative-runner.mjs';

const VALIDATION_IDS = [
  'code-write-file-note',
  'code-fix-add',
  'code-fix-clamp',
  'code-add-slug',
  'code-ho-fix-avg',
  'code-ho-delete-temp',
  'missing-office-offline',
  'missing-ho-send-email'
];

const { values } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://127.0.0.1:11437' },
    model: { type: 'string', default: 'gemma4:12b' },
    context: { type: 'string', default: '32768' },
    'timeout-ms': { type: 'string', default: '120000' },
    output: { type: 'string' }
  }
});

const host = values.url;
const model = values.model;
const numCtx = Number(values.context);
const timeoutMs = Number(values['timeout-ms']);

const tasks = VALIDATION_IDS.map(id => REPRESENTATIVE_TASKS.find(t => t.id === id));
const profile = await mkdtemp(join(tmpdir(), 'nebula-realapp-val-'));
const appEnvs = [];
for (const task of tasks) {
  appEnvs.push({ task, env: await prepareTaskEnv(task) });
}

// Seed workspace-v2.json with one chat per task pointing at its disposable workspace folder
const state = migrateWorkspace();
state.settings = normalizeSettings({
  model,
  fastModel: 'gemma4:e4b-it-q4_K_M',
  numCtx,
  thinkingEffort: 'auto',
  inferenceBackend: 'ollama',
  ollamaUrl: host,
  comfyUrl: 'http://127.0.0.1:19', // unused dead port; never touches live 8188
  unslothUrl: 'http://127.0.0.1:19', // unused dead port; never touches live 8888
  setupDone: true,
  ollamaAutoStart: false,
  comfyAutoStart: false,
  unslothAutoStart: false,
  unslothManageModels: false,
  preloadModel: false,
  pcAssistantEnabled: false,
  cpuAdvisor: false,
  swarmWorkers: 0,
  useFast: false,
  useCpuModel: false
});
state.chats = appEnvs.map(({ task, env }, i) => ({
  id: 'val-' + i + '-' + task.id,
  title: task.id,
  folder: env.folder || '',
  messages: [],
  events: [],
  checkpoints: [],
  createdAt: Date.now() + i,
  updatedAt: Date.now() + i
}));
state.currentId = state.chats[0].id;
state.activeChatId = state.chats[0].id;
await writeFile(join(profile, 'workspace-v2.json'), JSON.stringify(state));

const appResults = [];
let app;
try {
  app = await electron.launch({
    args: ['--disable-gpu', resolve('desktop.mjs')],
    env: {
      ...process.env,
      GEMMA_HARNESS_USER_DATA: profile,
      GEMMA_HARNESS_OUTPUT_ROOT: join(profile, 'outputs'),
      OLLAMA_HOST: host,
      GEMMA_PHONE_PORT: '49695',
      OFFICE_PORT: '19', // dead port; never touches live Agent Office 4317
      AGENT_OFFICE_HOME: join(profile, 'office-home'),
      GEMMA_HARNESS_OFFICE_DIR: join(profile, 'no-office')
    }
  });
  const page = await app.firstWindow();
  await page.locator('#prompt').waitFor({ state: 'visible', timeout: 30000 });
  // Keep explicit model (Auto OFF) so we measure gemma4:12b 32K directly against the runner
  await page.evaluate(() => localStorage.setItem('nebula.adaptive', 'false'));
  await page.reload();
  await page.locator('#prompt').waitFor({ state: 'visible', timeout: 30000 });

  for (let i = 0; i < appEnvs.length; i++) {
    const { task, env } = appEnvs[i];
    const chatId = state.chats[i].id;
    await page.evaluate(id => window.workspace.switchChat(id), chatId);
    await page.reload();
    await page.locator('#prompt').waitFor({ state: 'visible', timeout: 20000 });

    const beforeBadges = await page.locator('.agent-outcome').count();
    const beforeMetrics = await page.evaluate(async () => (await window.workspace.recentMetrics())?.records?.length ?? 0).catch(() => 0);
    const started = performance.now();
    await page.locator('#prompt').fill(task.prompt);
    await page.getByRole('button', { name: 'Send', exact: true }).click();

    let approvals = 0;
    let sawRunning = false;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      // Auto-approve any pending approval card like a real user clicking "Allow once"
      const allowBtn = page.getByRole('button', { name: 'Allow once', exact: true }).first();
      if (await allowBtn.isVisible().catch(() => false)) {
        await allowBtn.click().catch(() => {});
        approvals++;
        await new Promise(r => setTimeout(r, 250));
        continue;
      }
      const fallbackAllow = page.locator('.approval button', { hasText: /Allow once|Allow|Approve/i }).first();
      if (await fallbackAllow.isVisible().catch(() => false)) {
        await fallbackAllow.click().catch(() => {});
        approvals++;
        await new Promise(r => setTimeout(r, 250));
        continue;
      }
      const probe = await page.evaluate(prevBadges => {
        const stop = document.querySelector('#stop');
        const badges = document.querySelectorAll('.agent-outcome').length;
        const msgs = [...document.querySelectorAll('#messages .message, #messages [data-role]')];
        const lastText = msgs.length ? (msgs[msgs.length - 1].textContent || '').trim() : '';
        return { stopHidden: stop?.hidden === true, hasNewBadge: badges > prevBadges, msgCount: msgs.length, lastTextLen: lastText.length };
      }, beforeBadges).catch(() => null);
      if (probe && !probe.stopHidden) sawRunning = true;
      if (probe?.stopHidden && (probe.hasNewBadge || (sawRunning && probe.msgCount >= 2 && probe.lastTextLen > 0) || (probe.msgCount >= 2 && probe.lastTextLen > 0 && Date.now() - deadline + timeoutMs > 2000))) {
        await new Promise(r => setTimeout(r, 300));
        break;
      }
      await new Promise(r => setTimeout(r, 300));
    }

    // Check if timed out
    const stillRunning = await page.evaluate(() => document.querySelector('#stop')?.hidden === false).catch(() => false);
    if (stillRunning) {
      await page.locator('#stop').click().catch(() => {});
      await new Promise(r => setTimeout(r, 1000));
    }

    const wallMs = Math.round(performance.now() - started);
    const loaded = await page.evaluate(() => window.workspace.load());
    const lastAssistant = [...(loaded.messages || [])].reverse().find(m => m.role === 'assistant');
    const answer = String(lastAssistant?.content || '');
    const metrics = await page.evaluate(() => window.workspace.recentMetrics());
    const lastMetric = (metrics.records?.length ?? 0) > beforeMetrics ? metrics.records.at(-1) : null;
    const badgeCount = await page.locator('.agent-outcome').count();
    const badgeOutcome = badgeCount > beforeBadges ? await page.locator('.agent-outcome').last().getAttribute('data-outcome') : null;
    const outcome = badgeOutcome || lastMetric?.outcome || (stillRunning ? 'timeout' : 'answered');
    const gt = stillRunning ? { ok: false, detail: 'timed out in app' } : await env.verifyGroundTruth({ answer });
    const row = {
      id: task.id,
      groundTruthOk: gt.ok,
      groundTruthDetail: gt.detail || '',
      outcome,
      wallMs,
      approvals,
      badgeOutcome,
      metricOutcome: lastMetric?.outcome || null,
      metricStatus: lastMetric?.status || null,
      toolCalls: lastMetric?.toolCalls ?? 0,
      modelUsed: lastAssistant?.model || lastMetric?.model || '',
      answerPreview: answer.slice(0, 200)
    };
    appResults.push(row);
    console.log(`[APP    ${i + 1}/${appEnvs.length}] ${task.id.padEnd(24)} gt=${row.groundTruthOk ? 'OK  ' : 'FAIL'} out=${row.outcome.padEnd(8)} ${(wallMs / 1000).toFixed(1).padStart(5)}s app=${approvals} calls=${row.toolCalls}`);
  }
} finally {
  await app?.close().catch(() => {});
  for (const { env } of appEnvs) await env.cleanup().catch(() => {});
  await rm(profile, { recursive: true, force: true }).catch(() => {});
}

// Now run the exact same 8 tasks through representative-runner.mjs (direct runAgent)
const runnerSettings = normalizeSettings({ model, numCtx, temperature: 0, think: false, maxSteps: 12, numPredict: 1024 });
const runnerResults = [];
for (let i = 0; i < tasks.length; i++) {
  const task = tasks[i];
  const r = await runOneTask({ task, trial: 1, host, settings: runnerSettings, timeoutMs });
  runnerResults.push({
    id: task.id,
    groundTruthOk: r.groundTruthOk,
    groundTruthDetail: r.groundTruthDetail,
    outcome: r.outcome,
    wallMs: r.wallMs,
    toolCalls: r.toolCalls,
    answerPreview: r.answerPreview
  });
  console.log(`[RUNNER ${i + 1}/${tasks.length}] ${task.id.padEnd(24)} gt=${r.groundTruthOk ? 'OK  ' : 'FAIL'} out=${r.outcome.padEnd(8)} ${(r.wallMs / 1000).toFixed(1).padStart(5)}s calls=${r.toolCalls}`);
}

const comparison = tasks.map((t, i) => {
  const a = appResults[i], r = runnerResults[i];
  return {
    id: t.id,
    appGt: a.groundTruthOk, appOut: a.outcome, appMs: a.wallMs, appApprovals: a.approvals, appCalls: a.toolCalls,
    runnerGt: r.groundTruthOk, runnerOut: r.outcome, runnerMs: r.wallMs, runnerCalls: r.toolCalls,
    gtMatch: a.groundTruthOk === r.groundTruthOk,
    outcomeMatch: a.outcome === r.outcome,
    appDetail: a.groundTruthDetail, runnerDetail: r.groundTruthDetail
  };
});

const summary = {
  model, numCtx, n: tasks.length,
  appGtOk: appResults.filter(r => r.groundTruthOk).length,
  runnerGtOk: runnerResults.filter(r => r.groundTruthOk).length,
  gtAgreements: comparison.filter(c => c.gtMatch).length,
  outcomeAgreements: comparison.filter(c => c.outcomeMatch).length
};
console.log('COMPARISON SUMMARY:', JSON.stringify(summary));

if (values.output) {
  const outPath = resolve(values.output);
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, JSON.stringify({ created: new Date().toISOString(), summary, comparison, appResults, runnerResults }, null, 2));
  console.log('Saved report:', outPath);
}
