// Following Agent Office's live updates, what needs the user, the watcher's "check now", and the graphics card note.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { clearHarnessBusy, harnessBusyFile, markHarnessBusy, OfficeWatcher, officeConnector } from './agent-office.mjs';
import { needsYou, OfficeEvents, parseSse, pendingApprovals } from './office-events.mjs';

test('server-sent events are split into whole data payloads, keeping an unfinished one for later', () => {
  const { events, rest } = parseSse('data: {"a":1}\n\ndata: {"b":\r\n\r\ndata: {"c"');
  assert.deepEqual(events, ['{"a":1}', '{"b":']);
  assert.equal(rest, 'data: {"c"');
});

test('what needs the user: approvals, questions, reviews nobody is still working on, facts and stuck steps', () => {
  const waiting = needsYou({
    agents: [{ name: 'Opus', approval: { id: 'a1' } }],
    approvals: [{ id: 'a1', tool: 'Bash', detail: 'npm test' }, { id: 'a2', tool: 'AskUserQuestion', questions: [{}] }],
    reviews: [{ status: 'open', busy: false, title: 'Fix login' }, { status: 'open', busy: true, title: 'Still going' }, { status: 'accepted', title: 'Old' }],
    memoryQueue: [{ fact: 'Uses pnpm' }],
    runs: [{ steps: [{ title: 'Deploy', needsUser: true }, { title: 'Build' }] }]
  });
  assert.equal(waiting.count, 5);
  assert.deepEqual(waiting.items.map(item => item.kind), ['approval', 'question', 'review', 'memory', 'step']);
  assert.equal(waiting.items[0].text, 'Opus: wants to run Bash npm test');
  assert.deepEqual(needsYou({}), { count: 0, items: [] });
});

test('approvals come from the office list, or from the agents when an older office has no list', () => {
  const fromAgents = pendingApprovals({ agents: [{ name: 'Opus', approval: { id: 'a1', tool: 'Bash' } }, { name: 'Sol' }] });
  assert.deepEqual(fromAgents.map(entry => entry.id), ['a1']);
  const both = pendingApprovals({ approvals: [{ id: 'a1', tool: 'Bash', detail: 'x' }, { id: 'a2', tool: 'Edit' }], agents: [{ approval: { id: 'a1' } }] });
  assert.deepEqual(both.map(entry => entry.id), ['a1', 'a2'], 'one entry per id, the full list wins');
  assert.equal(needsYou({ agents: [{ name: 'Opus', approval: { id: 'a1', tool: 'Bash', detail: 'ls' } }] }).count, 1);
});

test('the event feed reads each snapshot and retries while the office is down', async () => {
  const encoder = new TextEncoder();
  const seen = [];
  let checks = 0;
  const events = new OfficeEvents({
    isUp: async () => ++checks > 1,
    sleep: async () => { if (seen.length >= 2) events.stop(); },
    fetchImpl: async (url, options) => {
      assert.match(url, /\/api\/events$/);
      assert.equal(options.headers.origin, 'http://127.0.0.1:4317');
      return { ok: true, body: (async function* () { yield encoder.encode('data: {"n":1}\n\ndata: {"n"'); yield encoder.encode(':2}\n\n'); })() };
    },
    onSnapshot: snapshot => { seen.push(snapshot.n); }
  });
  events.start();
  for (let i = 0; i < 50 && events.running; i++) await new Promise(done => setTimeout(done, 5));
  assert.deepEqual(seen.slice(0, 2), [1, 2]);
  assert.equal(checks >= 2, true, 'it waited for the office before connecting');
});

test('nudging the watcher checks a task at once instead of waiting for the next interval', async () => {
  let reads = 0;
  const done = [];
  const watcher = new OfficeWatcher({
    interval: 60_000, sleep: () => new Promise(() => {}),
    readTask: async () => (++reads > 0 ? { id: 't1', status: 'done' } : null),
    onDone: (entry, brief) => { done.push(brief.status); }
  });
  const watching = watcher.watch({ id: 't1' });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(reads, 0, 'still waiting out the interval');
  watcher.nudge();
  await watching;
  assert.deepEqual(done, ['done']);
});

test('the graphics card note is written only where Agent Office is set up, and cleared after', async t => {
  const home = await mkdtemp(join(tmpdir(), 'harness-busy-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  assert.equal(await markHarnessBusy('gemma4:12b', { home }), false, 'no office here: nothing written');
  await mkdir(join(home, '.agent-office'));
  assert.equal(await markHarnessBusy('gemma4:12b', { home, pid: 42, now: 1000, ttlMs: 500 }), true);
  assert.deepEqual(JSON.parse(await readFile(harnessBusyFile(home), 'utf8')), { pid: 42, model: 'gemma4:12b', until: 1500 });
  await clearHarnessBusy({ home });
  await assert.rejects(stat(harnessBusyFile(home)));
});

test('the office connector runs the read-only text tools without asking', () => {
  const connector = officeConnector({ mcp: 'C:/ao/mcp/office-mcp.mjs' });
  for (const name of ['list_reviews', 'read_review', 'read_board', 'agent_details']) assert.ok(connector.readOnlyTools.includes(name), name);
});
