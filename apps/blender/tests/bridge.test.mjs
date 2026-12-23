// Offline tests for the Blender service: framing, the authenticated loopback handshake, request
// matching, transport failures, MCP plumbing and tool policy metadata. No Blender needed:
// a fake bridge (fake-bridge.mjs) speaks the protocol under node. Real-engine checks live in
// service-check.mjs and domain-check.mjs.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { BridgeError, encodeFrame, FrameDecoder, launchBridge, MAX_FRAME } from '../service/bridge-link.mjs';
import { callTool, createMcpServer, errorResult, parseArgs } from '../service/blender-service.mjs';
import { validate } from '../service/support.mjs';
import { BlenderService } from '../service/service.mjs';
import { listTools, TOOLS } from '../service/tools.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const FAKE = join(here, 'fake-bridge.mjs');

async function launchFake(behaviour, opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'nb-bridge-test-'));
  process.env.FAKE_BRIDGE = behaviour;
  try {
    const link = await launchBridge({ exe: process.execPath, spawnArgs: [FAKE], mode: 'background', roots: [dir], sessionId: 's-test',
      profileDir: join(dir, 'profile'), logFile: join(dir, 'bridge.log'), readyTimeoutMs: 10000, ...opts });
    return { link, dir };
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  } finally { delete process.env.FAKE_BRIDGE; }
}

test('frames round-trip across arbitrary chunk boundaries', () => {
  const msgs = [{ a: 1 }, { b: 'ü'.repeat(1000) }, { c: [1, 2, 3] }];
  const bytes = Buffer.concat(msgs.map(encodeFrame));
  for (const size of [1, 3, 7, 4096]) {
    const d = new FrameDecoder(); const got = [];
    for (let i = 0; i < bytes.length; i += size) got.push(...d.push(bytes.subarray(i, i + size)));
    assert.deepEqual(got, msgs);
  }
});

test('oversized frames are refused in both directions', () => {
  assert.throws(() => encodeFrame({ x: 'a'.repeat(MAX_FRAME) }), e => e.code === 'FRAME_TOO_LARGE');
  const head = Buffer.alloc(4); head.writeUInt32BE(MAX_FRAME + 1);
  assert.throws(() => new FrameDecoder().push(head), e => e.code === 'FRAME_TOO_LARGE');
});

test('handshake authenticates, pings and tracks scene position', async () => {
  const { link, dir } = await launchFake('good', { epoch: 4 });
  try {
    assert.equal(link.epoch, 4);
    assert.equal(link.revision, 0);
    assert.equal(link.hello.token, undefined, 'the token is not kept on the link');
    const m = await link.call('mutate', {}, { sceneEpoch: 4, expectedRevision: 0 });
    assert.equal(m.ok, true); assert.equal(link.revision, 1);
    const stale = await link.call('mutate', {}, { sceneEpoch: 4, expectedRevision: 0 });
    assert.equal(stale.error.code, 'STALE_REVISION');
    const oldEpoch = await link.call('mutate', {}, { sceneEpoch: 3, expectedRevision: 1 });
    assert.equal(oldEpoch.error.code, 'STALE_EPOCH');
    const first = await link.call('mutate', {}, { requestId: 'r-1', sceneEpoch: 4, expectedRevision: 1 });
    const again = await link.call('mutate', {}, { requestId: 'r-1', sceneEpoch: 4, expectedRevision: 1 });
    assert.equal(again.duplicate, true); assert.equal(again.result.revision, first.result.revision);
    assert.equal(link.revision, 2, 'a duplicate request does not run twice');
    const both = await Promise.all([link.call('echo', { n: 1 }), link.call('echo', { n: 2 })]);
    assert.deepEqual(both.map(r => r.result.n), [1, 2], 'replies match their requests');
    const bye = await link.shutdown(5000);
    assert.equal(bye.killed, false);
  } finally { link.kill(); rmSync(dir, { recursive: true, force: true }); }
});

test('a bridge with the wrong token is rejected and killed', async () => {
  await assert.rejects(launchFake('bad-token'), e => e.code === 'AUTH_FAILED');
});

test('a bridge with another protocol version is rejected', async () => {
  await assert.rejects(launchFake('bad-protocol'), e => e.code === 'PROTOCOL_MISMATCH');
});

test('timeouts mark the link unresponsive; exits fail pending calls as OUTCOME_UNKNOWN', async () => {
  const { link, dir } = await launchFake('good');
  try {
    await assert.rejects(link.call('hang', {}, { timeoutMs: 200 }), e => e.code === 'TIMEOUT' && e.extra.outcome === 'unknown');
    assert.equal(link.unresponsive, true);
    await link.call('ping');
    assert.equal(link.unresponsive, false, 'a later reply clears the flag');
    await assert.rejects(link.call('die'), e => e.code === 'OUTCOME_UNKNOWN');
    await link.exited;
    await assert.rejects(link.call('ping'), e => e.code === 'SESSION_EXITED');
  } finally { link.kill(); rmSync(dir, { recursive: true, force: true }); }
});

test('a malformed frame from Blender fails pending calls instead of hanging', async () => {
  const { link, dir } = await launchFake('good');
  try {
    await assert.rejects(link.call('garbage', {}, { timeoutMs: 5000 }), e => ['PROTOCOL_ERROR', 'OUTCOME_UNKNOWN'].includes(e.code));
  } finally { await link.kill(); rmSync(dir, { recursive: true, force: true }); }
});

test('tool policy metadata: every tool has a class, schema and no test operations', () => {
  const classes = new Set(['read', 'session', 'file', 'edit', 'job', 'python']);
  const listed = listTools();
  assert.equal(listed.length, TOOLS.length);
  assert.equal(new Set(listed.map(t => t.name)).size, listed.length, 'names are unique');
  for (const t of listed) {
    assert.match(t.name, /^blender_[a-z_]+$/);
    assert.ok(classes.has(t._meta.nebula.class), `${t.name} class`);
    assert.equal(t.inputSchema.type, 'object');
    assert.equal(t.annotations.readOnlyHint, t._meta.nebula.class === 'read');
  }
  const ops = TOOLS.map(t => t.op).filter(Boolean);
  assert.ok(!ops.some(op => op.startsWith('test.') || op === 'probe.operator' || op === 'shutdown'), 'diagnostic ops are not tools');
  assert.equal(listed.find(t => t.name === 'blender_python')._meta.nebula.class, 'python');
  assert.ok(listed.some(t => t.name === 'blender_capabilities'));
});

test('schema validation rejects bad arguments before reaching the service', async () => {
  const calls = [];
  const svc = { idempotent: (_t, _r, fn) => fn(), sceneOp: async (op, args, o) => { calls.push([op, o.mutating]); return { ok: true, result: {} }; } };
  await assert.rejects(callTool(svc, 'blender_objects', { action: 42 }), e => e.code === 'BAD_ARGS');
  await assert.rejects(callTool(svc, 'blender_nope', {}), e => e.code === 'UNKNOWN_TOOL');
  assert.equal(calls.length, 0);
  await callTool(svc, 'blender_objects', { action: 'create', type: 'cube' });
  await callTool(svc, 'blender_export', { path: 'a.glb', format: 'glb' });
  await callTool(svc, 'blender_scene_info', {});
  assert.deepEqual(calls.map(c => c[1]), [true, false, false], 'export and reads do not count as scene mutations');
  assert.equal(validate({ type: 'array', items: { anyOf: [{ type: 'integer' }, { type: 'array', items: { type: 'integer' } }] } }, [1, [2, 3]]), null);
  assert.match(validate({ type: 'object', properties: { n: { type: 'number', minimum: 0 } } }, { n: -1 }), /n/);
});

test('MCP server: initialize, tools/list, errors and unknown methods', async () => {
  const out = [];
  const onLine = createMcpServer({ idempotent: (_t, _r, fn) => fn() }, { write: s => out.push(JSON.parse(s)) });
  await onLine(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }));
  assert.equal(out[0].result.protocolVersion, '2025-03-26');
  await onLine(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }));
  assert.equal(out.length, 1, 'notifications get no reply');
  await onLine(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }));
  assert.equal(out[1].result.tools.length, TOOLS.length);
  await onLine(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'blender_mesh', arguments: { action: 7 } } }));
  assert.equal(out[2].result.isError, true);
  assert.equal(out[2].result.structuredContent.error.code, 'BAD_ARGS');
  await onLine(JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'resources/list' }));
  assert.equal(out[3].error.code, -32601);
  await onLine('{not json');
  assert.equal(out[4].error.code, -32700);
  assert.equal(errorResult(new BridgeError('X', 'm', { a: 1 })).structuredContent.error.a, 1);
});

test('process arguments are strict', () => {
  const o = parseArgs(['--data-dir', 'd', '--blender', 'b.exe', '--project-root', 'p', '--allow-gpu', '--idle-minutes', '0']);
  assert.equal(o.allowGpu, true); assert.equal(o.idleMinutes, 0); assert.equal(o.projectRoots.length, 1);
  assert.throws(() => parseArgs(['--blender', 'b']), /data-dir/);
  assert.throws(() => parseArgs(['--data-dir', 'd', '--blender', 'b', '--exec', 'x']), /Unknown argument/);
  assert.throws(() => parseArgs(['--data-dir', 'd', '--blender', 'b', '--idle-minutes', '-1']), /idle/);
});

test('the next render waits for the current worker to release its resources', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nb-worker-queue-'));
  const service = new BlenderService({dataDir:dir, blender:process.execPath});
  try {
    const started = [];
    const releases = new Map();
    service.runJob = async job => {
      started.push(job.jobId);
      job.state = 'preparing';
      await new Promise(resolve => releases.set(job.jobId,resolve));
      job.state = 'completed';
    };
    const first = {jobId:'j-first',state:'queued'};
    const second = {jobId:'j-second',state:'queued'};
    service.jobs.set(first.jobId,first);
    service.jobs.set(second.jobId,second);
    service.jobQueue.push(first.jobId,second.jobId);
    service.pumpJobs();
    service.pumpJobs();
    assert.deepEqual(started,[first.jobId]);
    assert.equal(service.jobView(first).workerActive,true);
    const firstDone = service.activeJob.done;
    releases.get(first.jobId)();
    await firstDone;
    assert.equal(service.jobView(first).workerActive,false);
    assert.deepEqual(started,[first.jobId,second.jobId]);
    const secondDone = service.activeJob.done;
    releases.get(second.jobId)();
    await secondDone;
    assert.equal(service.activeJob,null);
  } finally {
    rmSync(dir,{recursive:true,force:true});
  }
});
