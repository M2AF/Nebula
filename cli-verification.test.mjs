import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { access, copyFile, mkdtemp, readdir, readFile, rm, rmdir, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

async function fileExists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function resolveRuntimeSourceDir() {
  if (process.env.NEBULA_CLI_SOURCE_DIR) {
    return resolve(process.env.NEBULA_CLI_SOURCE_DIR);
  }
  if (await fileExists(join(HERE, 'run-evidence.mjs'))) {
    return HERE;
  }
  return null;
}

/**
 * Stage a disposable copy of top-level .mjs/.cjs runtime files in OS temp with a
 * junction/symlink to node_modules. Always overlays this worktree's cli.mjs so
 * isolated worktree runs exercise the updated CLI against the integrated runtime.
 */
async function stageDisposableCliRuntime(sourceDir) {
  const runtimeDir = await mkdtemp(join(tmpdir(), 'nebula-cli-runtime-'));
  const entries = await readdir(sourceDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isFile() && /\.(?:mjs|cjs)$/.test(entry.name) && !entry.name.endsWith('.test.mjs')) {
      await copyFile(join(sourceDir, entry.name), join(runtimeDir, entry.name));
    }
  }
  await copyFile(join(HERE, 'cli.mjs'), join(runtimeDir, 'cli.mjs'));

  const sourceModules = join(sourceDir, 'node_modules');
  const stagedModules = join(runtimeDir, 'node_modules');
  if (await fileExists(sourceModules)) {
    await symlink(sourceModules, stagedModules, process.platform === 'win32' ? 'junction' : 'dir');
  }
  return {
    runtimeDir,
    cliPath: join(runtimeDir, 'cli.mjs'),
    cleanup: async () => {
      if (await fileExists(stagedModules)) {
        await rmdir(stagedModules).catch(() => rm(stagedModules, { force: true }).catch(() => {}));
      }
      await rm(runtimeDir, { recursive: true, force: true });
    }
  };
}

/**
 * Fake local Ollama /api/chat NDJSON server for deterministic CLI verification tests.
 * Never touches live Ollama, Unsloth, GPU, or model files.
 */
async function startFakeOllamaServer(respond) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString('utf8');
    let body = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch { body = {}; }

    if (req.url !== '/api/chat') {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
      return;
    }

    const turn = requests.length + 1;
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const tools = Array.isArray(body.tools) ? body.tools : [];
    requests.push({ turn, model: body.model, messages, toolNames: tools.map(t => t?.function?.name).filter(Boolean) });

    const reply = await respond({ turn, body, messages, tools });
    const ndjson = [
      JSON.stringify({
        model: body.model,
        message: {
          role: 'assistant',
          content: reply.content || '',
          ...(reply.tool_calls?.length ? { tool_calls: reply.tool_calls } : {})
        },
        done: false
      }),
      JSON.stringify({
        model: body.model,
        message: { role: 'assistant', content: '' },
        done: true,
        done_reason: 'stop',
        prompt_eval_count: Math.ceil(JSON.stringify({ messages, tools }).length / 4),
        eval_count: 16,
        prompt_eval_duration: 10_000_000,
        eval_duration: 12_000_000
      })
    ].join('\n') + '\n';

    res.writeHead(200, { 'content-type': 'application/x-ndjson' });
    res.end(ndjson);
  });

  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise(resolveClose => server.close(resolveClose))
  };
}

function runCliCode({ cliPath, workspaceDir, ollamaUrl, task, autoApprove = true, logDir = '' }) {
  const args = [cliPath, 'code', task, '--folder', workspaceDir, '--model', 'mock-gemma:4b'];
  if (autoApprove) args.push('--auto-approve');
  if (logDir) args.push('--log-dir', logDir);

  return new Promise((resolveRun, rejectRun) => {
    execFile(process.execPath, args, {
      cwd: workspaceDir,
      env: { ...process.env, OLLAMA_HOST: ollamaUrl },
      timeout: 30000
    }, async (error, stdout, stderr) => {
      if (error && typeof error.code !== 'number') {
        rejectRun(error);
        return;
      }
      const exitCode = error ? error.code : 0;
      const logMatch = stderr.match(/Run log (.+\.jsonl)\s*$/m);
      const logPath = logMatch ? logMatch[1].trim() : '';
      let events = [];
      if (logPath && await fileExists(logPath)) {
        const rawLog = await readFile(logPath, 'utf8');
        events = rawLog.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
      }
      resolveRun({ exitCode, stdout: stdout.trim(), stderr, events, logPath });
    });
  });
}

test('CLI rejects fabricated file claim, records unverified assessment, and exits non-zero', async t => {
  const sourceDir = await resolveRuntimeSourceDir();
  if (!sourceDir) {
    t.skip('run-evidence.mjs not present in this checkout; set NEBULA_CLI_SOURCE_DIR to test against integrated runtime.');
    return;
  }

  const runtime = await stageDisposableCliRuntime(sourceDir);
  const workspaceDir = await mkdtemp(join(tmpdir(), 'nebula-cli-ws-fabricated-'));
  const logDir = await mkdtemp(join(tmpdir(), 'nebula-cli-logs-fabricated-'));
  const server = await startFakeOllamaServer(({ turn }) => ({
    content: turn === 1
      ? 'I have created report.txt with the exact text "hello nebula".'
      : 'Done — report.txt is already created containing "hello nebula".'
  }));

  try {
    const result = await runCliCode({
      cliPath: runtime.cliPath,
      workspaceDir,
      ollamaUrl: server.url,
      task: 'Create a file named report.txt containing "hello nebula".',
      autoApprove: true,
      logDir
    });

    assert.equal(result.exitCode, 1, 'unverified fabricated claim must exit non-zero');
    assert.equal(server.requests.length, 3, 'expected initial attempt plus 2 proof retries');
    const lastUserMessage = [...server.requests[2].messages].reverse().find(m => m.role === 'user')?.content || '';
    assert.match(lastUserMessage, /Missing evidence for file/i);

    assert.match(result.stdout, /I could not verify the requested work:/i);
    assert.match(result.stdout, /not confirmed complete/i);
    assert.doesNotMatch(result.stdout, /^I have created report\.txt/i);

    assert.equal(await fileExists(join(workspaceDir, 'report.txt')), false);
    const writeCalls = result.events.filter(e => e.type === 'tool' && e.name === 'workspace_write');
    assert.equal(writeCalls.length, 0);

    const finishEvent = result.events.find(e => e.type === 'finish');
    assert.ok(finishEvent?.assessment, 'finish event must include assessment');
    assert.ok(finishEvent.assessment.missing?.includes('file'));
    assert.notEqual(finishEvent.assessment.outcome, 'verified');
    assert.equal(await fileExists(join(runtime.runtimeDir, 'runs')), false, 'must not create ./runs/ in repo/runtime dir');
  } finally {
    await server.close();
    await rm(workspaceDir, { recursive: true, force: true });
    await rm(logDir, { recursive: true, force: true });
    await runtime.cleanup();
  }
});

test('CLI verifies a real workspace_write, logs verified outcome in OS temp, and exits 0', async t => {
  const sourceDir = await resolveRuntimeSourceDir();
  if (!sourceDir) {
    t.skip('run-evidence.mjs not present in this checkout; set NEBULA_CLI_SOURCE_DIR to test against integrated runtime.');
    return;
  }

  const runtime = await stageDisposableCliRuntime(sourceDir);
  const workspaceDir = await mkdtemp(join(tmpdir(), 'nebula-cli-ws-verified-'));
  const server = await startFakeOllamaServer(({ messages }) => {
    const toolResults = messages.filter(m => m.role === 'tool');
    if (toolResults.length === 0) {
      return {
        tool_calls: [{
          function: {
            name: 'workspace_write',
            arguments: { path: 'report.txt', content: 'hello nebula\n' }
          }
        }]
      };
    }
    return { content: 'Created report.txt containing "hello nebula".' };
  });

  let defaultLogPath = '';
  try {
    // Omit logDir here to verify default run logs go under OS temp, never ./runs/ in the repo.
    const result = await runCliCode({
      cliPath: runtime.cliPath,
      workspaceDir,
      ollamaUrl: server.url,
      task: 'Create a file named report.txt containing "hello nebula".',
      autoApprove: true
    });
    defaultLogPath = result.logPath;

    assert.equal(result.exitCode, 0);
    assert.equal(server.requests.length, 2);
    assert.match(result.stdout, /Created report\.txt/i);
    assert.doesNotMatch(result.stdout, /could not verify|Not verified:|not confirmed complete/i);

    const written = await readFile(join(workspaceDir, 'report.txt'), 'utf8');
    assert.equal(written, 'hello nebula\n');

    const writeCalls = result.events.filter(e => e.type === 'tool' && e.name === 'workspace_write');
    assert.equal(writeCalls.length, 1);
    assert.equal(writeCalls[0].result?.ok, true);

    const finishEvent = result.events.find(e => e.type === 'finish');
    assert.equal(finishEvent?.assessment?.outcome, 'verified');
    assert.ok(defaultLogPath.toLowerCase().startsWith(resolve(tmpdir()).toLowerCase()), 'default log must live in OS temp');
    assert.equal(await fileExists(join(runtime.runtimeDir, 'runs')), false, 'must not create ./runs/ in repo/runtime dir');
  } finally {
    await server.close();
    if (defaultLogPath) await rm(defaultLogPath, { force: true }).catch(() => {});
    await rm(workspaceDir, { recursive: true, force: true });
    await runtime.cleanup();
  }
});

test('CLI recovers when model performs real write after proof-retry feedback', async t => {
  const sourceDir = await resolveRuntimeSourceDir();
  if (!sourceDir) {
    t.skip('run-evidence.mjs not present in this checkout; set NEBULA_CLI_SOURCE_DIR to test against integrated runtime.');
    return;
  }

  const runtime = await stageDisposableCliRuntime(sourceDir);
  const workspaceDir = await mkdtemp(join(tmpdir(), 'nebula-cli-ws-retry-'));
  const logDir = await mkdtemp(join(tmpdir(), 'nebula-cli-logs-retry-'));
  const server = await startFakeOllamaServer(({ turn, messages }) => {
    const toolResults = messages.filter(m => m.role === 'tool');
    if (turn === 1) {
      return { content: 'I created notes.txt with "verified after retry".' };
    }
    if (toolResults.length === 0) {
      return {
        tool_calls: [{
          function: {
            name: 'workspace_write',
            arguments: { path: 'notes.txt', content: 'verified after retry\n' }
          }
        }]
      };
    }
    return { content: 'Wrote notes.txt with "verified after retry".' };
  });

  try {
    const result = await runCliCode({
      cliPath: runtime.cliPath,
      workspaceDir,
      ollamaUrl: server.url,
      task: 'Create a file named notes.txt containing "verified after retry".',
      autoApprove: true,
      logDir
    });

    assert.equal(result.exitCode, 0);
    assert.equal(server.requests.length, 3);
    assert.match(result.stdout, /Wrote notes\.txt/i);
    assert.doesNotMatch(result.stdout, /could not verify|Not verified:|not confirmed complete/i);
    assert.equal(await readFile(join(workspaceDir, 'notes.txt'), 'utf8'), 'verified after retry\n');
    const finishEvent = result.events.find(e => e.type === 'finish');
    assert.equal(finishEvent?.assessment?.outcome, 'verified');
  } finally {
    await server.close();
    await rm(workspaceDir, { recursive: true, force: true });
    await rm(logDir, { recursive: true, force: true });
    await runtime.cleanup();
  }
});

test('CLI without --auto-approve denies non-interactive write, rejects fabricated completion (including denied.txt), and exits non-zero', async t => {
  const sourceDir = await resolveRuntimeSourceDir();
  if (!sourceDir) {
    t.skip('run-evidence.mjs not present in this checkout; set NEBULA_CLI_SOURCE_DIR to test against integrated runtime.');
    return;
  }

  const runtime = await stageDisposableCliRuntime(sourceDir);
  const workspaceDir = await mkdtemp(join(tmpdir(), 'nebula-cli-ws-denied-'));
  const logDir = await mkdtemp(join(tmpdir(), 'nebula-cli-logs-denied-'));
  const server = await startFakeOllamaServer(({ messages }) => {
    const toolResults = messages.filter(m => m.role === 'tool');
    if (toolResults.length === 0) {
      return {
        tool_calls: [{
          function: {
            name: 'workspace_write',
            arguments: { path: 'denied.txt', content: 'should not exist\n' }
          }
        }]
      };
    }
    return { content: 'I have created denied.txt successfully.' };
  });

  try {
    const result = await runCliCode({
      cliPath: runtime.cliPath,
      workspaceDir,
      ollamaUrl: server.url,
      task: 'Create a file named denied.txt containing "should not exist".',
      autoApprove: false,
      logDir
    });

    assert.equal(result.exitCode, 1, 'denied/unverified completion must exit non-zero');
    assert.equal(await fileExists(join(workspaceDir, 'denied.txt')), false);
    assert.match(result.stderr, /Approval needed for .*non-interactive stdin/i);
    assert.match(result.stdout, /I could not verify the requested work:|not confirmed complete/i);
    const writeCalls = result.events.filter(e => e.type === 'tool' && e.name === 'workspace_write');
    assert.equal(writeCalls.length, 1);
    assert.equal(writeCalls[0].result?.ok, false);
    const finishEvent = result.events.find(e => e.type === 'finish');
    assert.equal(finishEvent?.assessment?.reason, 'denied');
  } finally {
    await server.close();
    await rm(workspaceDir, { recursive: true, force: true });
    await rm(logDir, { recursive: true, force: true });
    await runtime.cleanup();
  }
});
