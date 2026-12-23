// Agent Office integration: find the user's Agent Office checkout, tell whether it is running, start or open it, and
// build the connector that gives Gemma its delegation tools. Agent Office runs Claude, Codex and OpenRouter models
// with its own review branches, approvals and usage limits; Gemma Harness only talks to it.
import { spawn as nodeSpawn, spawnSync } from 'node:child_process';
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

export const officePort = Number(process.env.OFFICE_PORT || 4317);
export const officeOrigin = 'http://127.0.0.1:' + officePort;
/** The connector's name, so its tools are mcp_office_<tool>. */
export const officeServerName = 'office';

const exists = path => access(path).then(() => true, () => false);

/**
 * Folders where an Agent Office checkout usually lives, after the one the user chose. The copy bundled with the
 * app comes last, so a checkout the user works on always wins over it.
 */
export function officeCandidates(chosen = '', home = homedir(), bundled = '') {
  return [chosen, join(home, 'Documents', 'agent-office'), join(home, 'agent-office'), join(home, 'Desktop', 'agent-office'), bundled].filter(Boolean);
}

/** The first folder that is really an Agent Office checkout: { dir, mcp, launcher|null, bundled } or null. */
export async function findAgentOffice(candidates, { bundled = '' } = {}) {
  for (const candidate of candidates) {
    const dir = resolve(candidate);
    try {
      const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
      const mcp = join(dir, 'mcp', 'office-mcp.mjs');
      if (pkg.name !== 'agent-office' || !(await exists(mcp))) continue;
      const launcher = join(dir, 'dist', 'AgentOffice.exe');
      return { dir, mcp, launcher: (await exists(launcher)) ? launcher : null, bundled: Boolean(bundled) && dir === resolve(bundled) };
    } catch { /* not this one */ }
  }
  return null;
}

/** True only when Agent Office itself answers on its port, not just anything listening there. */
export async function officeIsUp({ fetchImpl = fetch, timeout = 1500 } = {}) {
  try {
    const response = await fetchImpl(officeOrigin + '/api/state', { headers: { origin: officeOrigin }, signal: AbortSignal.timeout(timeout) });
    if (!response.ok) return false;
    return Array.isArray((await response.json()).roster);
  } catch {
    return false;
  }
}

/**
 * The connector entry. Look-only tools run without an approval card; delegating, follow-ups and cancelling still ask.
 * Office plans only work inside an Agent Office chat, and approving tool calls is the user's job, so those are hidden.
 */
export function officeConnector(found, runtime = { command: 'node', env: {} }) {
  return {
    command: runtime.command.replace(/\\/g, '/'), args: [found.mcp.replace(/\\/g, '/')],
    env: { ...runtime.env, OFFICE_MCP_MODE: 'orchestrator' }, timeoutSeconds: 600,
    hideTools: ['ask_permission', 'submit_plan', 'plan_template', 'mark_validated'],
    readOnlyTools: ['list_roster', 'project_status', 'wait_for_task', 'read_task', 'search_history', 'read_log', 'list_reviews', 'read_review', 'read_board', 'agent_details']
  };
}

/** Add or replace the office connector in the user's connector JSON, keeping every other connector as it was. */
export function withOfficeConnector(configText, found, runtime) {
  let parsed = {};
  if (String(configText ?? '').trim()) {
    parsed = JSON.parse(configText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('The current connector settings are not a JSON object.');
  }
  const servers = parsed.mcpServers && typeof parsed.mcpServers === 'object' ? parsed.mcpServers
    : Object.keys(parsed).length ? parsed : {};
  const next = { mcpServers: { ...servers, [officeServerName]: officeConnector(found, runtime) } };
  return JSON.stringify(next, null, 2);
}

/**
 * Office tools that take a project get the chat's folder: Agent Office needs an absolute path, and a model easily
 * passes "." or a name. An absolute path the model gave is kept. Without a folder, the error says what to do.
 */
export function withProject(tool, args, folder) {
  if (!tool?.definition?.function?.parameters?.properties?.project) return args;
  const given = typeof args?.project === 'string' ? args.project.trim() : '';
  // A drive path (C:\ or C:/) or a network share (\\server); a bare "\folder" is relative to the current drive.
  if (given && isAbsolute(given) && /^(?:[A-Za-z]:[\\/]|\\\\)/.test(given)) return args;
  if (folder) return { ...args, project: given && given !== '.' && !isAbsolute(given) ? resolve(folder, given) : folder };
  throw new Error('This chat has no project folder, and Agent Office needs one. Use pc_find to locate the project and pass its full path as project, or ask the user to click "Choose folder" in the top bar.');
}

// Words that show the user wants the office involved: the office itself, delegating, or a member by name.
const officeRequest = /\b(?:agent office|the office|office|delegat\w*|hand (?:it|this) off|agents?|orchestrator|claude|codex|opus|sonnet|sol|luna|gemini|neon|hydrogen|open-?router|deepseek)\b/i;

/**
 * Delegating spends the user's Claude, Codex or paid-model usage, so Gemma delegates only when the user asked for
 * the office in this chat: in the current task, one of their recent messages, or Gemma's last reply (so a plain "yes" to
 * "Should I delegate this to Opus?" counts).
 * Otherwise this returns the reason to give Gemma: do the task itself, or tell the user what it needs.
 * @param {string[]} userTexts the current task, the user's recent messages and Gemma's last reply
 * @returns {string | null}
 */
export function delegationRefusal(userTexts) {
  if (userTexts.some(text => officeRequest.test(String(text ?? '')))) return null;
  return 'The user did not ask for Agent Office in this chat, so do not delegate. Do the task yourself with your own tools. ' +
    'If you cannot (for example no folder is chosen, so you cannot write files or run commands), tell the user what you need, ' +
    'or ask whether they want it delegated to Agent Office.';
}

/**
 * Agent Office lets writers work only in a git repository with at least one commit, so their work can be tracked
 * and undone. For a project folder the app made itself (in Gemma Artifacts), the app sets that up before
 * delegating: git init, then a first commit of whatever is there. Folders the user chose are never touched here.
 * Resolves with what was done: 'ready' (already set up), 'committed' or 'initialised'.
 * @param {string} folder
 * @param {{run?: (args: string[]) => {status: number | null, stdout?: string, stderr?: string}}} [options]
 */
export function ensureProjectRepo(folder, { run = args => spawnSync('git', args, { cwd: folder, encoding: 'utf8', windowsHide: true }) } = {}) {
  const ok = args => run(args)?.status === 0;
  const inside = ok(['rev-parse', '--is-inside-work-tree']);
  if (inside && ok(['rev-parse', '--verify', 'HEAD'])) return 'ready';
  if (!inside && !ok(['init'])) throw new Error('Could not set up git in ' + folder + '. Is Git for Windows installed? Agent Office needs it to track agents\' work.');
  // A PC with no git identity still gets a first commit, signed as the app.
  const named = ok(['config', 'user.email']);
  const identity = named ? [] : ['-c', 'user.name=Gemma Harness', '-c', 'user.email=gemma-harness@localhost'];
  if (!ok(['add', '-A'])) throw new Error('Could not add the files in ' + folder + ' to git.');
  const result = run([...identity, 'commit', '--allow-empty', '-m', 'Start project']);
  if (result?.status !== 0) throw new Error('Could not make the first git commit in ' + folder + ': ' + String(result?.stderr ?? '').trim());
  return inside ? 'committed' : 'initialised';
}

/**
 * The task id in a delegate_task result (the office replies with the task as JSON), or ''.
 * @param {any} result
 */
export function officeTaskId(result) {
  const text = String(result?.data?.result ?? result?.result ?? '');
  try {
    const id = JSON.parse(text)?.id;
    if (typeof id === 'string' && /^[\w-]{1,80}$/.test(id)) return id;
  } catch { /* not JSON: look for the field */ }
  return /"id"\s*:\s*"([\w-]{1,80})"/.exec(text)?.[1] ?? '';
}

/**
 * Writers Gemma delegates one after another in a chat build on each other: every later writer task in the same
 * project names the chat's first one as builds_on, so all of them share one change set (one review branch) and each
 * sees the files the earlier ones wrote. Plan steps, read-only tasks and an explicit builds_on are left as they are.
 * Returns the arguments to send, and remembers the first writer task once the office has started it.
 * @param {Record<string, string>} chains the chat's first writer task per project folder (kept with the chat)
 * @param {any} args the delegate_task arguments, with project filled in
 * @param {boolean} supported whether this office's delegate_task takes builds_on
 */
export function chainDelegation(chains, args, supported) {
  const key = String(args?.project ?? '').toLowerCase();
  const writer = key && args.read_only !== true && !args.step;
  const root = writer ? chains[key] : '';
  const send = supported && root && args.builds_on === undefined ? { ...args, builds_on: root } : args;
  return {
    args: send,
    /** Call with the office's result: the first writer task of the chat for this project becomes the one to build on. */
    remember(result) {
      if (!writer || !supported || chains[key]) return;
      const id = officeTaskId(result);
      if (id) chains[key] = id;
    }
  };
}

/**
 * The office's "not a git repository" and "no commits yet" errors, with what Gemma should do about them in a
 * folder the user chose: set it up with its own shell tool (the user approves each command), not ask the user.
 * @param {string} message
 */
export function repoHint(message) {
  if (!/run "git init"|has no commits yet/.test(message)) return message;
  return message + ' Fix it yourself with shell_run in the project folder (the user approves each command): ' +
    'git init (if it is not a repository yet), git add -A, then git commit -m "Start project". Then delegate again. Do not ask the user to run these.';
}

/**
 * The Node.js that runs the office: the PC's own Node when it is version 22 or newer, otherwise the one built into
 * this app (its executable run as plain Node), so the office works on a PC without Node installed. The PC's Node
 * is preferred because an office running on the app's executable keeps that file in use while it runs.
 */
export function nodeRuntime({ execPath = process.execPath, run = spawnSync } = {}) {
  const found = run('where.exe', ['node'], { encoding: 'utf8', windowsHide: true });
  const node = found?.status === 0 ? String(found.stdout).split(/\r?\n/).map(line => line.trim()).find(line => line.toLowerCase().endsWith('.exe')) : null;
  if (node) {
    const version = run(node, ['-v'], { encoding: 'utf8', windowsHide: true });
    const major = Number(/^v(\d+)/.exec(String(version?.stdout ?? '').trim())?.[1]);
    if (version?.status === 0 && major >= 22) return { command: node, env: {} };
  }
  return { command: execPath, env: { ELECTRON_RUN_AS_NODE: '1' } };
}

/**
 * Start Agent Office's server in the background, with no window, if it is not running; resolves to { started }
 * once it answers. The app shows the office in its own tab, so nothing opens here. The server keeps running when
 * the app closes, so delegated work is not cut off; stopAgentOffice stops it.
 */
export async function startAgentOffice(found, { runtime, spawn = nodeSpawn, isUp = () => officeIsUp(), wait = 30000, sleep = ms => new Promise(done => setTimeout(done, ms)), onOutput = null } = {}) {
  if (!found) throw new Error('Agent Office was not found. Choose its folder in Settings → Connections.');
  if (await isUp()) return { started: false };
  const node = runtime ?? nodeRuntime();
  // On Windows, detached: true forces CREATE_NEW_CONSOLE and pops up a visible terminal window even with windowsHide.
  // Keeping detached: false with windowsHide: true and piped stdio prevents any popup and streams logs into Nebula's terminal.
  const child = spawn(node.command, [join('server', 'supervise.js')], {
    cwd: found.dir, detached: false, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, ...node.env }
  });
  if (onOutput) {
    for (const stream of [child.stdout, child.stderr]) {
      stream?.setEncoding?.('utf8');
      stream?.on?.('data', chunk => onOutput(String(chunk)));
    }
  } else {
    child.stdout?.resume?.();
    child.stderr?.resume?.();
  }
  child.unref?.();
  const end = Date.now() + wait;
  while (!(await isUp())) {
    if (Date.now() > end) throw new Error('Agent Office did not start within ' + Math.round(wait / 1000) + ' seconds. Its crash log is in the .agent-office folder in your user folder (crashes.log).');
    await sleep(500);
  }
  return { started: true };
}

/** The office's live state, or null when it is not answering. */
export async function officeState({ fetchImpl = fetch, timeout = 3000 } = {}) {
  try {
    const response = await fetchImpl(officeOrigin + '/api/state', { headers: { origin: officeOrigin }, signal: AbortSignal.timeout(timeout) });
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

/** The process id listening on the office port, from `netstat -ano` output, or 0. */
export function listeningPid(netstatText, port = officePort) {
  for (const row of String(netstatText ?? '').split(/\r?\n/)) {
    const parts = row.trim().split(/\s+/);
    if (parts[0] === 'TCP' && parts[3] === 'LISTENING' && parts[1]?.endsWith(':' + port)) return Number(parts[4]) || 0;
  }
  return 0;
}

/**
 * Stop the office whoever started it: the process listening on its port together with its supervisor (which
 * would otherwise restart it) and the agents it runs. Resolves to { stopped } (false when nothing was running).
 */
export async function stopAgentOffice({ run = spawnSync, isUp = () => officeIsUp(), sleep = ms => new Promise(done => setTimeout(done, ms)), readState = officeState } = {}) {
  // An office that says which process it is wins; older offices are found by their port.
  let server = Number((await readState().catch(() => null))?.server?.pid) || 0;
  if (!server) server = listeningPid(run('netstat.exe', ['-ano', '-p', 'tcp'], { encoding: 'utf8', windowsHide: true })?.stdout);
  // netstat can leave out sockets it is not allowed to see; Windows' own port list is the second place to look.
  if (!server) {
    const owner = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      '(Get-NetTCPConnection -LocalPort ' + officePort + ' -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess'],
      { encoding: 'utf8', windowsHide: true });
    server = Number(String(owner?.stdout ?? '').trim()) || 0;
  }
  if (!server) return { stopped: false };
  const script = '$p = Get-CimInstance Win32_Process -Filter "ProcessId=' + server + '"; ' +
    '$q = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $p.ParentProcessId); "$($p.ParentProcessId)|$($q.CommandLine)"';
  const query = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true });
  const [parentText, ...rest] = String(query?.stdout ?? '').trim().split('|');
  const parent = Number(parentText);
  const target = parent > 0 && /supervise\.js/i.test(rest.join('|')) ? parent : server;
  run('taskkill.exe', ['/PID', String(target), '/T', '/F'], { encoding: 'utf8', windowsHide: true });
  for (let i = 0; i < 20 && await isUp(); i++) await sleep(250);
  return { stopped: true };
}

// ---------------------------------------------------------------------------------------------------------------
// Delegated tasks that outlive the run that started them

const roleLabels = { opus: 'Opus', sonnet: 'Sonnet', sol: 'Codex Sol', luna: 'Codex Luna', gemini: 'Gemini Neon', hydrogen: 'Gemini Hydrogen', 'open-router': 'OpenRouter', gemma: 'Gemma', qwen: 'Qwen', deepseek: 'DeepSeek', deepseekpro: 'DeepSeek Pro' };

function taskBrief(receipt) {
  if (!receipt?.result?.ok) return null;
  try {
    const brief = JSON.parse(receipt.result.result);
    return brief && typeof brief.id === 'string' ? brief : null;
  } catch { return null; }
}

/**
 * Office tasks a run started (or followed up) that were still running when it ended, from its tool receipts in
 * order: [{ id, title, role }]. A later wait_for_task or read_task that saw the task stop removes it.
 */
export function pendingOfficeTasks(receipts) {
  const tasks = new Map();
  for (const receipt of receipts ?? []) {
    if (receipt?.type !== 'tool' || !/^mcp_office_(?:delegate_task|send_followup|wait_for_task|read_task)$/.test(receipt.name)) continue;
    const brief = taskBrief(receipt);
    if (!brief) continue;
    if (brief.status === 'running') tasks.set(brief.id, { id: brief.id, title: brief.title ?? '', role: brief.role ?? '' });
    else tasks.delete(brief.id);
  }
  return [...tasks.values()];
}

/** The chat message for a finished office task: who did it, how it ended, and its full report. */
export function officeResultMessage(brief) {
  const who = roleLabels[brief.role] ?? brief.role ?? 'An agent';
  const ended = brief.status === 'done' ? 'finished' : brief.status === 'cancelled' ? 'was cancelled' : 'stopped (' + brief.status + ')';
  const report = String(brief.result ?? '').trim();
  const lines = ['**Agent Office: ' + who + ' ' + ended + (brief.title ? ' “' + brief.title + '”' : '') + '** (task `' + brief.id + '`).'];
  if (brief.error) lines.push('', 'Error: ' + brief.error);
  if (report) lines.push('', report.length > 30000 ? report.slice(0, 30000) + '\n\n…[report shortened; the full report is in Agent Office]' : report);
  if (brief.branch) lines.push('', 'Its changes are on the review branch `' + brief.branch + '`, waiting in Agent Office’s Review tab.');
  return lines.join('\n');
}

/**
 * Watches office tasks until they stop, then calls onDone(entry, brief). readTask(id) resolves to the task's brief
 * (or throws while the office is unreachable, which is retried). Each task is watched once, for at most maxMs.
 */
export class OfficeWatcher {
  constructor({ readTask, onDone, onGiveUp, interval = 15000, maxMs = 3 * 3600000, now = Date.now, sleep = ms => new Promise(done => setTimeout(done, ms)) }) {
    Object.assign(this, { readTask, onDone, onGiveUp, interval, maxMs, now, sleep });
    this.watching = new Map();
    this.wake = null;
  }

  /** Check every watched task now instead of at the next interval, as when the office says one stopped. */
  nudge() {
    const wake = this.wake;
    this.wake = null;
    wake?.resolve();
  }

  /** The interval, cut short by nudge(). */
  pause() {
    if (!this.wake) { let resolve; const promise = new Promise(done => { resolve = done; }); this.wake = { promise, resolve }; }
    return Promise.race([this.sleep(this.interval), this.wake.promise]);
  }

  watch(entry, context) {
    if (!entry?.id || this.watching.has(entry.id)) return this.watching.get(entry?.id);
    // Registered before the loop starts: the loop runs until the first await, and checks that it is still watched.
    let resolveRun;
    this.watching.set(entry.id, new Promise(done => { resolveRun = done; }));
    const run = (async () => {
      const end = this.now() + this.maxMs;
      while (this.now() < end && this.watching.has(entry.id)) {
        await this.pause();
        let brief;
        try { brief = await this.readTask(entry.id); } catch { continue; }
        if (brief && brief.status !== 'running') {
          this.watching.delete(entry.id);
          await this.onDone?.(entry, brief, context);
          return brief;
        }
      }
      if (this.watching.delete(entry.id)) await this.onGiveUp?.(entry, context);
      return null;
    })();
    run.then(resolveRun, () => resolveRun(null));
    return this.watching.get(entry.id) ?? run;
  }

  stop() { this.watching.clear(); }
}

// ---------------------------------------------------------------------------------------------------------------
// Sharing the graphics card with the office

/**
 * While Gemma answers, a note in the office's folder tells Agent Office which model is on the graphics card, so a
 * local task that needs a different one waits instead of pushing it out mid-answer. The note runs out by itself
 * (until), so a crash never leaves the office blocked. Written only when Agent Office is set up on this PC.
 */
export function harnessBusyFile(home = process.env.AGENT_OFFICE_HOME || homedir()) {
  return join(home, '.agent-office', 'harness-busy.json');
}

export async function markHarnessBusy(model, { home = process.env.AGENT_OFFICE_HOME || homedir(), pid = process.pid, now = Date.now(), ttlMs = 90000 } = {}) {
  const folder = join(home, '.agent-office');
  if (!(await exists(folder))) return false;
  await mkdir(folder, { recursive: true });
  await writeFile(harnessBusyFile(home), JSON.stringify({ pid, model, until: now + ttlMs }));
  return true;
}

export async function clearHarnessBusy({ home = process.env.AGENT_OFFICE_HOME || homedir() } = {}) {
  await rm(harnessBusyFile(home), { force: true });
}
