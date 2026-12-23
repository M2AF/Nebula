import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { runWorkspace, workspaceTools, workspaceWriteTools } from './workspace-tools.mjs';
import { runShell } from './shell-tool.mjs';
import { redact } from './pc-files.mjs';
import { validateCall } from './tools.mjs';

const execFileAsync = promisify(execFile);

const explorerTools = workspaceTools.filter(tool => tool.function.name !== 'workspace_view_image');
const explorerToolNames = new Set(explorerTools.map(tool => tool.function.name));

const explorerSystemPrompt = [
  'You are a focused read-only codebase explorer subagent.',
  'Your job is to inspect the workspace using workspace_glob, workspace_list, workspace_search, and workspace_read, then return a concise, factual report answering the question.',
  'Rules:',
  '- Cite exact relative file paths and line numbers for everything you report.',
  '- Never invent file paths, symbols, or behavior you did not observe.',
  '- Keep the final report dense and well-structured (under 600 words) so the main agent can act on it immediately.',
  '- You may call multiple read-only tools in one turn.'
].join('\n');

const reviewerSystemPrompt = [
  'You are a strict, read-only code review subagent inspecting changes in a fresh context.',
  'Review the provided git diff and use workspace_read/workspace_search/workspace_glob if you need surrounding context.',
  'Focus on real bugs, logic errors, regressions, security issues, missing edge cases, or broken imports/contracts. Ignore style nitpicks.',
  'Rules:',
  '- Cite exact relative file paths and line numbers for every finding.',
  '- Never invent issues you did not verify in the diff or files.',
  '- End your review with a single final line: VERDICT: PASS (if no blocking issues) or VERDICT: ISSUES (if real bugs/regressions need fixing).',
  '- Keep the review concise and actionable (under 600 words).'
].join('\n');

async function inferSubagentWithRetry(infer, messages, tools, signal) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await infer(messages, tools, { silent: true });
    } catch (error) {
      if (signal?.aborted || attempt >= 2 || !/fetch failed|ECONNRESET|ECONNREFUSED|socket|HTTP (?:502|503|504)\b/i.test(String(error?.message || ''))) throw error;
      await new Promise(resolve => setTimeout(resolve, 600));
    }
  }
}

async function runReadOnlySubagentLoop({ folder, systemPrompt, userPrompt, maxSteps, statusLabel, budgetMessage, emptyMessage, infer, signal, onStatus }) {
  const limit = Math.max(2, Math.min(12, Math.floor(maxSteps || 8)));
  const messages = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt }
  ];
  const filesRead = new Set();
  let steps = 0;
  let stallRetries = 0;

  for (let step = 0; step <= limit; step++) {
    signal?.throwIfAborted();
    const finalTurn = step >= limit;
    if (finalTurn) messages.push({ role: 'user', content: budgetMessage });
    onStatus?.(statusLabel + ' (step ' + (step + 1) + '/' + (limit + 1) + ')…');
    const reply = await inferSubagentWithRetry(infer, messages, finalTurn ? [] : explorerTools, signal);
    signal?.throwIfAborted();

    const calls = finalTurn ? [] : (reply.tool_calls ?? []);
    if (!calls.length) {
      if ((reply.doneReason === 'repetition' || reply.doneReason === 'thinking-limit') && !finalTurn && stallRetries < 1) {
        stallRetries++;
        messages.push({ role: 'assistant', content: reply.content || '' },
          { role: 'user', content: 'Stop repeating or overthinking and either call a read tool or return your concise factual report now.' });
        continue;
      }
      const answer = (reply.content || '').trim() || emptyMessage;
      return { answer: answer.slice(0, 8000), steps, filesRead: [...filesRead] };
    }

    steps++;
    messages.push({ role: 'assistant', content: reply.content || '', tool_calls: calls, ...(reply.thinking ? { thinking: reply.thinking } : {}) });
    const outcomes = await Promise.all(calls.map(async ({ function: call }) => {
      const name = call?.name;
      const args = call?.arguments && typeof call.arguments === 'object' ? call.arguments : {};
      try {
        if (!explorerToolNames.has(name)) {
          throw new Error('Tool "' + name + '" is unavailable in read-only subagent mode. Use: ' + [...explorerToolNames].join(', '));
        }
        validateCall(name, args);
        const output = await runWorkspace(folder, name, args);
        if (name === 'workspace_read' && args.path) filesRead.add(args.path);
        return { name, result: { ok: true, ...output.data } };
      } catch (error) {
        if (signal?.aborted) throw error;
        return { name, result: { ok: false, error: String(error?.message ?? error).slice(0, 800) } };
      }
    }));

    for (const { name, result } of outcomes) {
      const text = JSON.stringify(result);
      messages.push({
        role: 'tool',
        tool_name: name,
        content: text.length > 14000 ? text.slice(0, 14000) + '…[truncated]' : text
      });
    }
  }
  return { answer: emptyMessage, steps, filesRead: [...filesRead] };
}

/**
 * Run a bounded, read-only exploration subagent using the same already-loaded model (`infer`),
 * avoiding VRAM reloads while keeping raw search/read noise out of the main agent's context.
 */
export async function runExploreSubagent({ folder, question, path = '.', maxSteps = 8, infer, signal, onStatus }) {
  if (!folder) throw new Error('No workspace folder is open.');
  return runReadOnlySubagentLoop({
    folder,
    systemPrompt: explorerSystemPrompt,
    userPrompt: 'Workspace folder: ' + folder + '\nFocus area: ' + path + '\nQuestion: ' + question,
    maxSteps,
    statusLabel: 'Exploring codebase',
    budgetMessage: 'Exploration step budget reached. Return your concise, factual report now with the file paths and line numbers you found.',
    emptyMessage: 'No findings returned by explorer.',
    infer,
    signal,
    onStatus
  });
}

async function gitOutput(folder, args, signal) {
  try {
    const { stdout } = await execFileAsync('git', args, {
      cwd: folder,
      timeout: 5000,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
      signal
    });
    return stdout;
  } catch {
    return null;
  }
}

/**
 * Run a fresh-context, read-only code review subagent on the workspace's git diff using the same loaded model.
 */
export async function runReviewSubagent({ folder, focus = '', staged = false, maxSteps = 6, infer, signal, onStatus }) {
  if (!folder) throw new Error('No workspace folder is open.');
  const diffArgs = staged ? ['diff', '--staged'] : ['diff'];
  const [diffRaw, statusRaw] = await Promise.all([
    gitOutput(folder, diffArgs, signal),
    gitOutput(folder, ['status', '--short'], signal)
  ]);
  if (diffRaw === null && statusRaw === null) {
    throw new Error('This workspace is not a git repository, so there is no git diff to review.');
  }
  const diff = redact((diffRaw || '').trim());
  const status = redact((statusRaw || '').trim());
  if (!diff && !status) {
    return { review: 'No uncommitted changes found to review.', verdict: 'no_changes', steps: 0, filesRead: [] };
  }
  const maxDiffChars = 20000;
  const clippedDiff = diff.length > maxDiffChars ? diff.slice(0, maxDiffChars) + '\n…[diff truncated; use workspace_read to inspect remaining files]' : diff;
  const userPrompt = [
    'Workspace folder: ' + folder,
    ...(focus ? ['Review focus: ' + focus] : []),
    'Git status:\n' + (status || '(clean)'),
    'Git diff (' + (staged ? 'staged' : 'working tree') + '):\n' + (clippedDiff || '(no tracked diff; inspect untracked files listed in git status)')
  ].join('\n\n');

  const result = await runReadOnlySubagentLoop({
    folder,
    systemPrompt: reviewerSystemPrompt,
    userPrompt,
    maxSteps,
    statusLabel: 'Reviewing changes',
    budgetMessage: 'Review step budget reached. Return your concise review now and end with VERDICT: PASS or VERDICT: ISSUES.',
    emptyMessage: 'No review findings returned.',
    infer,
    signal,
    onStatus
  });
  const verdict = /VERDICT:\s*ISSUES\b/i.test(result.answer) ? 'issues'
    : /VERDICT:\s*PASS\b/i.test(result.answer) ? 'pass' : 'unknown';
  return { review: result.answer, verdict, steps: result.steps, filesRead: result.filesRead };
}

/** Extra tool entry for runAgent: a read-only Explore subagent on the same loaded model. */
export function exploreSubagentTool({ folder, infer, onStatus }) {
  return {
    definition: {
      type: 'function',
      function: {
        name: 'explore_codebase',
        description: 'Launch a focused, read-only exploration subagent on the workspace to answer a codebase question (find files, trace call paths, summarize modules) without filling your main context with raw file reads. Uses the same already-loaded model.',
        parameters: {
          type: 'object',
          properties: {
            question: { type: 'string', minLength: 5, maxLength: 1000 },
            path: { type: 'string', minLength: 1, maxLength: 300 },
            max_steps: { type: 'integer', minimum: 2, maximum: 12 }
          },
          required: ['question'],
          additionalProperties: false
        }
      }
    },
    risk: 'read',
    run: async (args, signal) => {
      const result = await runExploreSubagent({
        folder,
        question: args.question,
        path: args.path || '.',
        maxSteps: args.max_steps || 8,
        infer,
        signal,
        onStatus
      });
      return { data: result };
    }
  };
}

/** Extra tool entry for runAgent: a fresh-context code review subagent on the same loaded model. */
export function reviewSubagentTool({ folder, infer, onStatus }) {
  return {
    definition: {
      type: 'function',
      function: {
        name: 'review_changes',
        description: 'Launch a fresh-context, read-only code review subagent on the workspace git diff to catch bugs, regressions, or missing edge cases before finishing. Uses the same already-loaded model.',
        parameters: {
          type: 'object',
          properties: {
            focus: { type: 'string', minLength: 1, maxLength: 600 },
            staged: { type: 'boolean' },
            max_steps: { type: 'integer', minimum: 2, maximum: 10 }
          },
          additionalProperties: false
        }
      }
    },
    risk: 'read',
    run: async (args, signal) => {
      const result = await runReviewSubagent({
        folder,
        focus: args?.focus || '',
        staged: Boolean(args?.staged),
        maxSteps: args?.max_steps || 6,
        infer,
        signal,
        onStatus
      });
      return { data: result };
    }
  };
}

const activeWriteFolders = new Set();
const writerTools = [...explorerTools, ...workspaceWriteTools];
const writerToolNames = new Set(writerTools.map(tool => tool.function.name));
const writerMutatingNames = new Set(['workspace_write', 'workspace_edit', 'workspace_patch', 'workspace_delete', 'workspace_rename']);

const writerSystemPrompt = [
  'You are a focused, step-isolated coding subagent working on ONE milestone inside an isolated workspace/worktree.',
  'Use workspace_read, workspace_search, workspace_edit, workspace_patch, and workspace_write to complete the milestone cleanly.',
  'Rules:',
  '- Touch only the files needed for this milestone.',
  '- Read the relevant lines before editing; fix any syntaxError reported immediately.',
  '- When finished, give a brief factual summary of what you changed and why.'
].join('\n');

/**
 * Run a bounded, step-isolated writer sub-run inside a workspace/worktree.
 * Enforces strict single-writer serialization per folder, runs optional `verifyCommand` with 2-strike escalation,
 * and returns a structured JSON handoff receipt so the orchestrator never loses exact details.
 */
export async function runWriteSubagent({
  folder,
  goal,
  targetFiles = [],
  priorReceipts = [],
  verifyCommand = '',
  verifyTimeoutSeconds = 120,
  maxSteps = 10,
  infer,
  signal,
  onStatus,
  beforeWrite = null
}) {
  if (!folder) throw new Error('No workspace folder is open.');
  const lockKey = folder.replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase();
  if (activeWriteFolders.has(lockKey)) {
    throw new Error('Another writer sub-run is already active on this workspace. Run writer milestones serially.');
  }
  activeWriteFolders.add(lockKey);

  try {
    const limit = Math.max(2, Math.min(12, Math.floor(maxSteps || 10)));
    const contextParts = [
      'Milestone goal: ' + goal,
      ...(targetFiles.length ? ['Target files: ' + targetFiles.join(', ')] : []),
      ...(priorReceipts.length ? ['Prior milestone receipts:\n' + JSON.stringify(priorReceipts.slice(-4), null, 2).slice(0, 4000)] : [])
    ];
    const messages = [
      { role: 'system', content: writerSystemPrompt },
      { role: 'user', content: contextParts.join('\n\n') }
    ];
    const changed = new Map();
    const failedAttempts = [];
    let steps = 0;
    let verifyAttempts = 0;
    let verifyPassed = verifyCommand ? null : true;
    let lastErrorLines = [];
    let summary = '';
    let status = 'passed';

    for (let step = 0; step <= limit; step++) {
      signal?.throwIfAborted();
      const finalTurn = step >= limit;
      if (finalTurn) messages.push({ role: 'user', content: 'Milestone step budget reached. Summarize what you changed and what remains.' });
      onStatus?.('Writer sub-run (step ' + (step + 1) + '/' + (limit + 1) + ')…');
      const reply = await inferSubagentWithRetry(infer, messages, finalTurn ? [] : writerTools, signal);
      signal?.throwIfAborted();

      const calls = finalTurn ? [] : (reply.tool_calls ?? []);
      if (!calls.length) {
        summary = (reply.content || '').trim() || 'Milestone completed.';
        if (verifyCommand && changed.size > 0 && verifyPassed !== true) {
          onStatus?.('Verifying milestone (' + verifyCommand + ')…');
          const check = await runShell({ command: verifyCommand, timeout_seconds: verifyTimeoutSeconds }, { cwd: folder, signal });
          const ok = check.data.exitCode === 0 && !check.data.timedOut;
          if (ok) {
            verifyPassed = true;
            lastErrorLines = [];
            status = 'passed';
            break;
          }
          verifyAttempts++;
          verifyPassed = false;
          const outText = String(check.data.output || '').trim();
          lastErrorLines = outText.split(/\r?\n/).filter(Boolean).slice(-12);
          failedAttempts.push('Verify #' + verifyAttempts + ' failed (exit ' + check.data.exitCode + '): ' + (lastErrorLines.at(-1) || 'unknown error').slice(0, 200));
          // 2-strike escalation: stop immediately instead of burning GPU time in a retry loop.
          if (verifyAttempts >= 2 || finalTurn) {
            status = 'failed';
            break;
          }
          messages.push(
            { role: 'assistant', content: summary },
            { role: 'user', content: 'Verification failed for `' + verifyCommand + '` (attempt ' + verifyAttempts + '/2). Fix the issue now:\n' + outText.slice(0, 4000) }
          );
          continue;
        }
        break;
      }

      steps++;
      messages.push({ role: 'assistant', content: reply.content || '', tool_calls: calls, ...(reply.thinking ? { thinking: reply.thinking } : {}) });
      // Execute writer calls sequentially in order to keep file mutations deterministic.
      for (const { function: call } of calls) {
        const name = call?.name;
        const args = call?.arguments && typeof call.arguments === 'object' ? call.arguments : {};
        let result;
        try {
          if (!writerToolNames.has(name)) throw new Error('Tool "' + name + '" is unavailable in writer sub-run.');
          validateCall(name, args);
          const output = await runWorkspace(folder, name, args, beforeWrite ? { beforeWrite } : {});
          result = { ok: true, ...output.data };
          if (writerMutatingNames.has(name)) {
            const p = args.path || args.to || args.from || 'unknown';
            changed.set(p, { path: p, status: output.data?.status || 'edited', ...(output.data?.syntaxError ? { syntaxError: output.data.syntaxError } : {}) });
            verifyPassed = verifyCommand ? null : true;
          }
        } catch (error) {
          if (signal?.aborted) throw error;
          const msg = String(error?.message ?? error).slice(0, 800);
          result = { ok: false, error: msg };
          failedAttempts.push(name + ': ' + msg.slice(0, 160));
        }
        const text = JSON.stringify(result);
        messages.push({ role: 'tool', tool_name: name, content: text.length > 14000 ? text.slice(0, 14000) + '…[truncated]' : text });
      }
    }

    const [statOut, diffOut] = await Promise.all([
      gitOutput(folder, ['diff', '--stat'], signal),
      gitOutput(folder, ['diff', '--unified=2'], signal)
    ]);
    return {
      status,
      summary: summary.slice(0, 2000),
      filesChanged: [...changed.values()],
      diffStat: redact((statOut || '').trim()).slice(0, 2000),
      diffSnippet: redact((diffOut || '').trim()).slice(0, 6000),
      verifyCommand: verifyCommand || null,
      verifyPassed,
      errorLines: lastErrorLines,
      failedAttempts: failedAttempts.slice(-6),
      steps
    };
  } finally {
    activeWriteFolders.delete(lockKey);
  }
}

/** Extra tool entry for runAgent: a step-isolated writer sub-run with structured handoff receipt. */
export function writeSubagentTool({ folder, infer, verifyCommand = '', onStatus, beforeWrite = null }) {
  return {
    definition: {
      type: 'function',
      function: {
        name: 'run_milestone_writer',
        description: 'Execute one bounded coding milestone in a fresh context inside the active workspace/worktree and return a structured JSON handoff receipt (files changed, diff stat, verification status, errors). Runs serially.',
        parameters: {
          type: 'object',
          properties: {
            goal: { type: 'string', minLength: 5, maxLength: 1500 },
            target_files: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 300 }, maxItems: 12 },
            verify_command: { type: 'string', minLength: 1, maxLength: 300 },
            max_steps: { type: 'integer', minimum: 2, maximum: 12 }
          },
          required: ['goal'],
          additionalProperties: false
        }
      }
    },
    risk: 'write',
    describe: args => ({ title: 'Run milestone writer sub-agent', detail: String(args.goal || '').slice(0, 200), undoable: true }),
    run: async (args, signal) => {
      const receipt = await runWriteSubagent({
        folder,
        goal: args.goal,
        targetFiles: args.target_files || [],
        verifyCommand: args.verify_command || verifyCommand,
        maxSteps: args.max_steps || 10,
        infer,
        signal,
        onStatus,
        beforeWrite
      });
      return { data: receipt };
    }
  };
}
