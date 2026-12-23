import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { succeeded } from './run-outcome.mjs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { parseArgs } from 'node:util';
import { openBrowser } from './browser.mjs';
import { model, ollamaInfer, runAgent } from './agent.mjs';
import { startFixture } from './fixture.mjs';
import { loadRepoContext } from './repo-context.mjs';
import { exploreSubagentTool, reviewSubagentTool } from './subagent.mjs';
import { createBackgroundShellTools } from './shell-tool.mjs';
import { normalizeSettings } from './ollama.mjs';
import { applyWorktree, createWorktree, inspectWorktree, removeWorktree } from './worktree.mjs';
import { runBestOfN } from './best-of-n.mjs';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    headless: { type: 'boolean' },
    help: { type: 'boolean' },
    folder: { type: 'string' },
    plan: { type: 'boolean' },
    verify: { type: 'string' },
    worktree: { type: 'boolean' },
    'best-of': { type: 'string' },
    'auto-approve': { type: 'boolean' },
    model: { type: 'string' },
    'log-dir': { type: 'string' }
  }
});
const [command, ...rest] = positionals;
const [url, ...words] = rest;

function resolveRunLogDir(logDirOption = '') {
  const chosen = String(logDirOption || process.env.NEBULA_CLI_LOG_DIR || '').trim();
  return chosen ? resolve(chosen) : join(tmpdir(), 'nebula-checks', 'cli-runs');
}

// No assessment (browse mode) or none with an outcome is not a failed check; otherwise the shared success rule.
function isUnverifiedAssessment(assessment) {
  if (!assessment || typeof assessment !== 'object') return false;
  if (!assessment.outcome && !assessment.missing?.length) return false;
  return !succeeded(assessment);
}

async function execute({ target, task, mode, fixture, logDir }) {
  const runsDir = resolveRunLogDir(logDir);
  await mkdir(runsDir, { recursive: true });
  const log = join(runsDir, randomUUID() + '.jsonl');
  const record = async event => {
    await appendFile(log, JSON.stringify({ at: new Date().toISOString(), ...event }) + '\n');
    if (event.type === 'tool') {
      console.error(event.name + ' ' + (event.result.ok ? 'OK' : event.result.error));
    }
  };
  const start = Date.now();
  let browser;
  let actions = 0;
  let lastAssessment = null;
  try {
    await record({ type: 'start', model, target, task, mode });
    if (mode !== 'plain') browser = await openBrowser(target, values);
    const skill = mode === 'skill' ? await readFile(new URL('./skills/browser-lab/SKILL.md', import.meta.url), 'utf8') : null;
    const answer = await runAgent({
      target, task, browser, skill,
      hooks: {
        onFinish: info => { lastAssessment = info?.assessment ?? null; }
      },
      record: async event => {
        actions++;
        await record(event);
      }
    });
    const verified = fixture ? answer.includes(fixture.token) &&
      answer.includes(target) && !answer.includes('DECOY-000') &&
      Boolean(await browser?.page.getByRole('status').filter({ hasText: fixture.token }).isVisible()) : undefined;
    const result = { type: 'finish', mode, verified, assessment: lastAssessment, actions, elapsedMs: Date.now() - start, answer };
    await record(result);
    console.log(answer);
    return result;
  } catch (error) {
    const result = { type: 'failure', mode, actions, elapsedMs: Date.now() - start, verified: fixture ? false : undefined, assessment: lastAssessment, error: error.message };
    await record(result);
    console.error(error.message);
    return result;
  } finally {
    await browser?.close();
    console.error('Run log ' + log);
  }
}

async function executeCode({ task, folder, planOnly, verifyCommand, worktree: useWorktree, bestOf, autoApprove, modelName, logDir }) {
  const runsDir = resolveRunLogDir(logDir);
  await mkdir(runsDir, { recursive: true });
  const log = join(runsDir, randomUUID() + '.jsonl');
  const record = async event => {
    await appendFile(log, JSON.stringify({ at: new Date().toISOString(), ...event }) + '\n');
    if (event.type === 'tool') {
      console.error('[' + event.name + '] ' + (event.result.ok ? 'OK' : event.result.error));
    }
  };
  const controller = new AbortController();
  const onSigInt = () => controller.abort(new Error('Interrupted'));
  process.once('SIGINT', onSigInt);
  const settings = normalizeSettings(modelName ? { model: modelName } : {});
  const repoContext = await loadRepoContext(folder, { signal: controller.signal }).catch(() => null);
  const sharedInfer = ollamaInfer(settings, controller.signal);
  const start = Date.now();
  let actions = 0;
  let lastAssessment = null;

  const approve = async request => {
    if (autoApprove) return true;
    if (!stdin.isTTY) {
      console.error('Approval needed for ' + request.title + ' (non-interactive stdin; pass --auto-approve to allow).');
      return false;
    }
    const rl = createInterface({ input: stdin, output: stdout });
    try {
      console.error('\n--- Approval required: ' + request.title + ' ---');
      if (request.detail) console.error(request.detail.slice(0, 1200));
      const reply = await rl.question('Allow? [y/N] ');
      return /^y(?:es)?$/i.test(reply.trim());
    } finally {
      rl.close();
    }
  };

  const runOnce = async (targetFolder, taskText) => {
    lastAssessment = null;
    const bgShell = planOnly ? null : createBackgroundShellTools({ cwd: targetFolder, signal: controller.signal });
    try {
      return await runAgent({
        task: taskText,
        folder: targetFolder,
        settings,
        signal: controller.signal,
        writable: !planOnly,
        shell: true,
        planOnly,
        autoApproveReadOnlyShell: true,
        verifyCommand: verifyCommand || '',
        repoContext,
        extraTools: [
          exploreSubagentTool({ folder: targetFolder, infer: sharedInfer, onStatus: text => console.error(text) }),
          reviewSubagentTool({ folder: targetFolder, infer: sharedInfer, onStatus: text => console.error(text) }),
          ...(bgShell ? bgShell.tools : [])
        ],
        approve,
        hooks: {
          onShellOutput: text => process.stderr.write(text),
          onTodos: items => console.error('Todos: ' + items.map(item => '[' + (item.status === 'completed' ? 'x' : item.status === 'in_progress' ? '~' : ' ') + '] ' + item.text).join(' | ')),
          onFinish: info => { lastAssessment = info?.assessment ?? null; }
        },
        record: async event => {
          actions++;
          await record(event);
        }
      });
    } finally {
      await bgShell?.stopAll().catch(() => {});
    }
  };

  let activeWorktree = null;
  let keepWorktree = false;

  try {
    const attempts = Number(bestOf) || 0;
    await record({ type: 'start', model: settings.model, folder, planOnly, verifyCommand, worktree: Boolean(useWorktree), bestOf: attempts, task, mode: 'code' });

    if (attempts > 1 && !planOnly) {
      const effectiveVerify = verifyCommand || repoContext?.verify?.command || '';
      const best = await runBestOfN({
        folder,
        attempts,
        verifyCommand: effectiveVerify,
        verifyTimeoutSeconds: repoContext?.verify?.timeoutSeconds || 120,
        signal: controller.signal,
        onStatus: text => console.error(text),
        runAttempt: ({ attempt, total, workFolder, previousFailures }) => {
          const priorNote = previousFailures.length
            ? '\n\n[Previous isolated attempt(s) failed verification. Try a different fix:\n' +
              previousFailures.map(f => `Attempt ${f.attempt} (exit ${f.exitCode}):\n${f.outputTail.slice(-600)}`).join('\n---\n') + '\n]'
            : '';
          return runOnce(workFolder, task + priorNote);
        }
      });
      if (!best.ok) throw new Error(best.error);
      if (best.applyError) console.error(best.applyError + ' (kept branch ' + best.worktree?.branch + ')');
      const result = { type: 'finish', mode: 'code', bestOf: attempts, winner: best.winner, applied: best.applied, assessment: lastAssessment, actions, elapsedMs: Date.now() - start, answer: best.answer };
      await record(result);
      console.log(best.answer);
      return result;
    }

    let runFolder = folder;
    if (useWorktree && !planOnly) {
      activeWorktree = await createWorktree(folder, { label: 'cli', signal: controller.signal });
      runFolder = activeWorktree.workFolder;
      console.error('Isolated worktree created: ' + activeWorktree.branch + ' (' + activeWorktree.worktreePath + ')');
    }

    const answer = await runOnce(runFolder, task);

    if (activeWorktree) {
      const info = await inspectWorktree(activeWorktree.worktreePath, { signal: controller.signal });
      if (info.hasChanges) {
        console.error('\nWorktree changes (' + info.changedFiles.length + ' file(s)):\n' + (info.diffStat || info.status));
        const shouldApply = await approve({
          title: 'Apply ' + info.changedFiles.length + ' changed file(s) from worktree ' + activeWorktree.branch + ' to workspace?',
          detail: info.diffStat || info.status
        });
        if (shouldApply) {
          const applied = await applyWorktree(activeWorktree.repoRoot, activeWorktree.worktreePath, { signal: controller.signal });
          if (applied.ok) {
            console.error('Applied ' + applied.files.length + ' file(s) to workspace.');
          } else {
            keepWorktree = true;
            console.error(applied.error + ' Worktree preserved on branch ' + activeWorktree.branch + '.');
          }
        } else {
          keepWorktree = true;
          console.error('Kept worktree on branch ' + activeWorktree.branch + ' at ' + activeWorktree.worktreePath);
        }
      } else {
        console.error('No files changed in worktree.');
      }
    }

    const result = { type: 'finish', mode: 'code', assessment: lastAssessment, actions, elapsedMs: Date.now() - start, answer };
    await record(result);
    console.log(answer);
    return result;
  } catch (error) {
    const result = { type: 'failure', mode: 'code', assessment: lastAssessment, actions, elapsedMs: Date.now() - start, error: error.message };
    await record(result);
    console.error(error.message);
    return result;
  } finally {
    process.removeListener('SIGINT', onSigInt);
    if (activeWorktree && !keepWorktree) {
      await removeWorktree(activeWorktree.repoRoot, activeWorktree.worktreePath, { branch: activeWorktree.branch, deleteBranch: true }).catch(() => {});
    }
    console.error('Run log ' + log);
  }
}

if (values.help || !command) {
  console.log([
    'node cli.mjs code "<task>" [--folder <dir>] [--plan] [--worktree] [--best-of <N>] [--verify "<cmd>"] [--auto-approve] [--model <tag>] [--log-dir <dir>]',
    'node cli.mjs browse <https-url> "<task>" [--headless] [--log-dir <dir>]',
    'node cli.mjs benchmark [--headless] [--log-dir <dir>]'
  ].join('\n'));
} else if (command === 'code' && rest.length) {
  const folder = resolve(values.folder || process.cwd());
  const result = await executeCode({
    task: rest.join(' '),
    folder,
    planOnly: Boolean(values.plan),
    verifyCommand: values.verify || '',
    worktree: Boolean(values.worktree),
    bestOf: values['best-of'] ? Number(values['best-of']) : 0,
    autoApprove: Boolean(values['auto-approve']),
    modelName: values.model || '',
    logDir: values['log-dir'] || ''
  });
  process.exitCode = (result.type === 'failure' || isUnverifiedAssessment(result.assessment)) ? 1 : 0;
} else if (command === 'browse' && url && words.length) {
  const target = new URL(url);
  if (!['https:', 'http:'].includes(target.protocol) || target.username || target.password) {
    throw new Error('Provide an HTTP(S) URL without credentials.');
  }
  const result = await execute({ target: target.href, task: words.join(' '), mode: 'browser', logDir: values['log-dir'] || '' });
  process.exitCode = (result.type === 'failure' || isUnverifiedAssessment(result.assessment)) ? 1 : 0;
} else if (command === 'benchmark' && !url) {
  const fixture = await startFixture();
  try {
    const results = [];
    for (const mode of ['plain', 'browser', 'skill']) {
      console.error('\nRunning ' + mode);
      results.push(await execute({
        target: fixture.target, fixture, mode, logDir: values['log-dir'] || '',
        task: 'Click the blue square, then report the exact verified code and cite the page URL.'
      }));
    }
    console.table(results.map(({ mode, verified, actions, elapsedMs, error }) => ({
      mode, verified, actions, seconds: (elapsedMs / 1000).toFixed(1), error
    })));
    process.exitCode = results.at(-1).verified ? 0 : 1;
  } finally {
    await fixture.close();
  }
} else {
  console.error('Invalid command. Run node cli.mjs --help.');
  process.exitCode = 2;
}
