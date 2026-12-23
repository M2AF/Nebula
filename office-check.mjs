// Agent Office, checked independently through its real entry point: the office's own HTTP server and its MCP server,
// reached through Nebula's office connector and agent loop. The instance is private: its own free port (never 4317),
// home and app-data folders in temp, its local Gemma agent on a scripted local Ollama, every cloud agent pointed
// at a program or address that does not exist. The live office and the user's agents are never touched.
// 1. A delegated read-only task that the office reports done: Nebula's run is verified.
// 2. A run that only claims the office finished: not verified, the office requirement is missing.
// 3. A delegated task cancelled through the office: not verified.
// Usage: node office-check.mjs   (NEBULA_OFFICE_DIR picks the Agent Office checkout)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findAgentOffice, officeCandidates, officeConnector } from './agent-office.mjs';
import { McpManager, parseMcpConfig } from './mcp.mjs';
import { runAgent } from './agent.mjs';
import { succeeded } from './run-outcome.mjs';

const found = await findAgentOffice(officeCandidates(process.env.NEBULA_OFFICE_DIR || ''));
if (!found) { console.log('SKIP no Agent Office checkout found'); process.exit(0); }
const root = await mkdtemp(join(tmpdir(), 'nebula-office-check-'));
const home = join(root, 'home'), appData = join(root, 'appdata'), localAppData = join(root, 'localappdata'), project = join(root, 'project');
for (const dir of [home, appData, localAppData, project]) await mkdir(dir, { recursive: true });
await writeFile(join(project, 'README.md'), '# Fixture\n\nThis project holds one README for the office check.\n');
const freePort = () => new Promise(resolve => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

// The office's local agents talk to this scripted Ollama. `hold` keeps a reply pending (to cancel it).
let hold = false;
const officeCalls = [];
const ollama = createServer(async (req, res) => {
  let raw = ''; for await (const c of req) raw += c;
  res.setHeader('content-type', 'application/json');
  if (req.url === '/api/chat') {
    officeCalls.push(JSON.parse(raw || '{}').model);
    if (hold) return;                                   // never answers: the task stays running until cancelled
    return res.end(JSON.stringify({ message: { role: 'assistant', content: 'README.md says the project holds one README for the office check.' },
      done: true, prompt_eval_count: 120, eval_count: 14 }));
  }
  res.end(JSON.stringify(req.url === '/api/ps' ? { models: [] } : req.url === '/api/tags' ? { models: [{ name: 'gemma4:12b' }] } : req.url === '/api/version' ? { version: '0.40.21' } : {}));
});
await new Promise(r => ollama.listen(0, '127.0.0.1', r));
const ollamaUrl = 'http://127.0.0.1:' + ollama.address().port;
let port = await freePort();
while (port === 4317) port = await freePort();
const missing = join(root, 'not-installed');
const officeEnv = { ...process.env, OFFICE_PORT: String(port), AGENT_OFFICE_HOME: home, AGENT_OFFICE_LOCALAPPDATA: localAppData,
  APPDATA: appData, LOCALAPPDATA: localAppData, OFFICE_LOCAL_AGENTS: '1', OFFICE_IGNORE_GPU: '1', OFFICE_OLLAMA_URL: ollamaUrl,
  OFFICE_CLAUDE_BIN: join(missing, 'claude.exe'), OFFICE_AGY_BIN: join(missing, 'agy.exe'), OFFICE_CODEX_JS: join(missing, 'codex.js'),
  OFFICE_GH_SCRIPT: join(missing, 'gh.mjs'), OFFICE_DEEPSEEK_URL: 'http://127.0.0.1:9', OFFICE_OPENROUTER_URL: 'http://127.0.0.1:9',
  DEEPSEEK_API_KEY: '', OPENROUTER_API_KEY: '', OFFICE_USER_INSTRUCTIONS: '' };

let office, manager;
const stopOffice = async () => {
  if (!office || office.exitCode !== null) return;
  const exited = new Promise(resolve => office.once('exit', resolve));
  if (process.platform === 'win32') spawn('taskkill', ['/PID', String(office.pid), '/T', '/F'], { windowsHide: true });
  else office.kill();
  await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 5000))]);
};
const results = [];
try {
  // Only this child, started here against the private home, is ever stopped (by its own PID).
  office = spawn(process.execPath, [join(found.dir, 'server', 'index.js')], { cwd: found.dir, env: officeEnv, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let officeLog = '';
  office.stdout.on('data', b => { officeLog += b; });
  office.stderr.on('data', b => { officeLog += b; });
  const end = Date.now() + 30000;
  while (!officeLog.includes('127.0.0.1:' + port)) {
    if (office.exitCode !== null || Date.now() > end) throw new Error('Agent Office did not start: ' + officeLog.slice(-800));
    await new Promise(r => setTimeout(r, 100));
  }
  // Nebula's own connector for the office, pointed at the private instance.
  const config = officeConnector(found, { command: process.execPath, env: { OFFICE_PORT: String(port), AGENT_OFFICE_HOME: home, OFFICE_PROJECT: project, OFFICE_LOCAL_AGENTS: '1' } });
  manager = new McpManager({ store: { load: async () => ({}), save: async () => {} }, openExternal: async () => {} });
  await manager.init(parseMcpConfig({ mcpServers: { office: config } }));
  const [status] = manager.status();
  assert.equal(status.status, 'connected', status.error);
  const tools = manager.agentTools();
  assert.ok(tools.some(tool => tool.definition.function.name === 'mcp_office_delegate_task'), tools.map(t => t.definition.function.name).join(', '));

  const task = 'Delegate a read-only review of README.md to the gemma agent in Agent Office and tell me what it found.';
  const run = async (script, label) => {
    const events = [];
    let assessment = null;
    const answer = await runAgent({ task, folder: project, writable: true, extraTools: tools, settings: { model: 'gemma4:12b', numCtx: 8192 },
      approve: async () => true, record: async event => events.push(event), hooks: { onFinish: info => { assessment = info.assessment; } },
      infer: (messages, offered) => script(events, offered)() });
    results.push({ label, outcome: assessment?.outcome, missing: assessment?.missing, tools: events.map(e => e.name) });
    return { answer, events, assessment };
  };
  const brief = event => { try { return JSON.parse(event.result.result); } catch { return null; } };
  // As in the app: a tool that routing did not offer yet is found with tool_search first.
  const use = (offered, name, args) => ({ tool_calls: [{ function: offered?.some(tool => tool.function.name === name) ? { name, arguments: args }
    : { name: 'tool_search', arguments: { query: name.replace(/^mcp_office_/, 'office ').replace(/_/g, ' ') } } }] });

  // 1. Verified: the office reports the delegated task done.
  const verified = await run((events, offered) => async () => {
    const last = events.at(-1), delegated = events.find(e => e.name === 'mcp_office_delegate_task');
    if (!delegated) return events.filter(e => e.name === 'tool_search').length > 3 ? { content: 'The office tools could not be found.' }
      : use(offered, 'mcp_office_delegate_task', { role: 'gemma', read_only: true, title: 'README review', prompt: 'Read README.md in the project and say in one sentence what it says.', project });
    const id = brief(delegated)?.id;
    if (!id) return { content: 'The office refused the task: ' + (delegated.result.error || delegated.result.result) };
    if (last.name !== 'mcp_office_wait_for_task' || brief(last)?.status === 'running') return use(offered, 'mcp_office_wait_for_task', { id });
    return { content: 'The office agent reviewed README.md: ' + (brief(last)?.result ?? '') };
  }, 'verified');
  const done = brief(verified.events.findLast(e => e.name === 'mcp_office_wait_for_task'));
  assert.equal(done?.status, 'done', JSON.stringify(verified.events.map(e => [e.name, e.result.ok, (e.result.result || e.result.error || '').slice(0, 300)])));
  assert.match(done.result, /one README/);
  assert.equal(verified.assessment.outcome, 'verified', JSON.stringify(verified.assessment));
  assert.equal(succeeded(verified.assessment), true);
  assert.ok(officeCalls.length >= 1, 'the office ran its gemma agent on the private Ollama');
  console.log('  ok  a delegated task the office reports done verifies the run');

  // 2. Fabricated: no office tool, a claim of completion.
  const claimed = await run(() => async () => ({ content: 'I delegated the review to Agent Office and it finished: README.md is fine.' }), 'fabricated');
  assert.notEqual(claimed.assessment.outcome, 'verified');
  assert.ok(claimed.assessment.missing.includes('office'), JSON.stringify(claimed.assessment));
  assert.equal(succeeded(claimed.assessment), false);
  console.log('  ok  a made-up office completion is not verified (' + claimed.assessment.outcome + ')');

  // 3. Cancelled through the office: the task never finishes, so the run is not verified.
  hold = true;
  const cancelled = await run((events, offered) => async () => {
    const delegated = events.find(e => e.name === 'mcp_office_delegate_task'), names = events.map(e => e.name);
    if (!delegated) return events.filter(e => e.name === 'tool_search').length > 3 ? { content: 'The office tools could not be found.' }
      : use(offered, 'mcp_office_delegate_task', { role: 'gemma', read_only: true, title: 'README review to cancel', prompt: 'Read README.md and summarise it.', project });
    const id = brief(delegated)?.id;
    if (!id) return { content: 'The office refused the task.' };
    if (!names.includes('mcp_office_cancel_task')) return use(offered, 'mcp_office_cancel_task', { id });
    if (!names.includes('mcp_office_read_task')) return use(offered, 'mcp_office_read_task', { id });
    return { content: 'The office review finished.' };
  }, 'cancelled');
  const stopped = brief(cancelled.events.findLast(e => e.name === 'mcp_office_read_task'));
  assert.notEqual(stopped?.status, 'done', JSON.stringify(stopped));
  assert.notEqual(cancelled.assessment.outcome, 'verified', JSON.stringify(cancelled.assessment));
  console.log('  ok  a delegated task cancelled through the office is not verified (office status ' + stopped?.status + ')');
  console.log('PASS Agent Office check on private port ' + port + ' (' + results.map(r => r.label + '=' + r.outcome).join(', ') + ')');
} catch (error) {
  console.error(JSON.stringify(results, null, 1));
  process.exitCode = 1;
  throw error;
} finally {
  hold = false;
  await manager?.closeAll().catch(() => {});
  await stopOffice();
  ollama.closeAllConnections(); ollama.close();
  await rm(root, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
}
