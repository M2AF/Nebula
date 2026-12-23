// Service side of the Blender bridge protocol: launch an owned Blender, authenticate it over
// loopback, frame requests and match replies. See apps/blender/python/ENGINE-FINDINGS.md.
import { spawn, execFile } from 'node:child_process';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createWriteStream, mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROTOCOL = 1;
export const MAX_FRAME = 4 * 1024 * 1024;
const here = dirname(fileURLToPath(import.meta.url));
export const BOOTSTRAP = resolve(here, '..', 'python', 'bootstrap.py');

export class BridgeError extends Error {
  constructor(code, message, extra = {}) { super(message); this.code = code; this.extra = extra; }
}

export function encodeFrame(obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  if (body.length > MAX_FRAME) throw new BridgeError('FRAME_TOO_LARGE', 'Request exceeds the 4 MiB frame limit.');
  const head = Buffer.alloc(4); head.writeUInt32BE(body.length);
  return Buffer.concat([head, body]);
}

export class FrameDecoder {
  constructor() { this.buf = Buffer.alloc(0); }
  push(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    const frames = [];
    while (this.buf.length >= 4) {
      const n = this.buf.readUInt32BE(0);
      if (n > MAX_FRAME) throw new BridgeError('FRAME_TOO_LARGE', 'Incoming frame exceeds the 4 MiB limit.');
      if (this.buf.length < 4 + n) break;
      frames.push(JSON.parse(this.buf.subarray(4, 4 + n).toString('utf8')));
      this.buf = this.buf.subarray(4 + n);
    }
    return frames;
  }
}

/** Kill an owned process tree. Only ever called with PIDs this service spawned. */
export function killTree(child) {
  return new Promise(done => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return done(false);
    let timer;
    const finish = () => { clearTimeout(timer); done(true); };
    child.once('exit', finish);
    if (process.platform === 'win32') execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
    else child.kill('SIGKILL');
    timer = setTimeout(() => { child.off('exit', finish); done(child.exitCode !== null); }, 10000);
  });
}

/**
 * Launch Blender with the bridge and wait until it answers a ping (GUI "hello" can precede the
 * event loop by seconds). Resolves to a BridgeLink.
 */
export async function launchBridge({ exe, mode, roots, sessionId, epoch = 1, profileDir, logFile, test = false,
  readyTimeoutMs = 120000, bootstrap = BOOTSTRAP, spawnArgs = null }) {
  if (!['background', 'gui'].includes(mode)) throw new BridgeError('BAD_ARGS', 'mode must be background or gui.');
  const token = randomBytes(32).toString('hex');
  const server = createServer();
  await new Promise((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', ok); });
  const port = server.address().port;
  mkdirSync(profileDir, { recursive: true });
  mkdirSync(dirname(logFile), { recursive: true });
  const log = createWriteStream(logFile, { flags: 'a' });
  // spawnArgs exists only for the offline protocol tests (a fake bridge under node); the service never sets it.
  const args = spawnArgs ?? ['--factory-startup', '--disable-autoexec', '--offline-mode', ...(mode === 'background' ? ['--background'] : []), '--python', bootstrap];
  const env = { ...process.env, BLENDER_USER_RESOURCES: profileDir, NEBULA_BRIDGE_PORT: String(port), NEBULA_BRIDGE_TOKEN: token,
    NEBULA_BRIDGE_SESSION: sessionId, NEBULA_BRIDGE_ROOTS: JSON.stringify(roots), NEBULA_BRIDGE_EPOCH: String(epoch),
    NEBULA_BRIDGE_TEST: test ? '1' : '' };
  const t0 = Date.now();
  const child = spawn(exe, args, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: mode === 'background' });
  child.stdout.pipe(log, { end: false }); child.stderr.pipe(log, { end: false });
  const exited = new Promise(r => child.once('exit', (code, signal) => { log.end(); r({ code, signal }); }));
  child.once('error', () => {});
  try {
    const socket = await new Promise((ok, fail) => {
      const timer = setTimeout(() => fail(new BridgeError('START_TIMEOUT', `Blender did not connect within ${readyTimeoutMs / 1000}s.`)), readyTimeoutMs);
      server.once('connection', s => {
        if (s.remoteAddress !== '127.0.0.1' && s.remoteAddress !== '::ffff:127.0.0.1') { s.destroy(); return; }
        clearTimeout(timer); ok(s);
      });
      child.once('error', e => { clearTimeout(timer); fail(new BridgeError('START_FAILED', `Could not start Blender: ${e.message}`)); });
      exited.then(x => { clearTimeout(timer); fail(new BridgeError('START_FAILED', `Blender exited (${x.code ?? x.signal}) before connecting; see ${logFile}.`)); });
    });
    server.close(); // exactly one bridge per process
    const link = new BridgeLink({ child, socket, sessionId, exited, logFile, mode });
    const hello = await link.nextRaw(readyTimeoutMs);
    const good = hello?.type === 'hello' && typeof hello.token === 'string' && hello.token.length === token.length
      && timingSafeEqual(Buffer.from(hello.token), Buffer.from(token)) && hello.sessionId === sessionId;
    if (!good) throw new BridgeError('AUTH_FAILED', 'The Blender bridge failed authentication.');
    if (hello.protocol !== PROTOCOL) throw new BridgeError('PROTOCOL_MISMATCH', `Bridge protocol ${hello.protocol}, service ${PROTOCOL}.`);
    socket.write(encodeFrame({ type: 'welcome', token, protocol: PROTOCOL }));
    link.hello = { ...hello, token: undefined };
    link.helloMs = Date.now() - t0;
    const ping = await link.call('ping', {}, { timeoutMs: readyTimeoutMs });
    if (!ping.ok) throw new BridgeError('START_FAILED', 'Bridge did not answer the readiness ping.');
    link.readyMs = Date.now() - t0;
    link.epoch = ping.sceneEpoch; link.revision = ping.revision;
    return link;
  } catch (error) {
    server.close();
    await killTree(child);
    throw error;
  }
}

export class BridgeLink {
  constructor({ child, socket, sessionId, exited, logFile, mode }) {
    Object.assign(this, { child, socket, sessionId, exited, logFile, mode });
    this.pid = child.pid;
    this.decoder = new FrameDecoder();
    this.pending = new Map(); // requestId -> {resolve, reject, timer, operation}
    this.raw = []; this.rawWaiters = [];
    this.alive = true; this.unresponsive = false; this.exit = null;
    socket.on('data', chunk => {
      let frames;
      try { frames = this.decoder.push(chunk); } catch (e) { this.failAll('PROTOCOL_ERROR', e.message); socket.destroy(); return; }
      for (const f of frames) this.dispatch(f);
    });
    socket.on('error', () => {});
    socket.on('close', () => { this.alive = false; this.failAll('OUTCOME_UNKNOWN', 'Blender disconnected before replying; the operation may or may not have happened.'); });
    exited.then(x => { this.exit = x; this.alive = false; this.failAll('OUTCOME_UNKNOWN', `Blender exited (${x.code ?? x.signal}) before replying.`); });
  }
  dispatch(frame) {
    if (frame.type === 'hello' || !this.hello) { const w = this.rawWaiters.shift(); return w ? w(frame) : this.raw.push(frame); }
    const entry = this.pending.get(frame.requestId);
    if (!entry) return; // late reply after a timeout: the bridge keeps the receipt for a retry
    this.pending.delete(frame.requestId); clearTimeout(entry.timer);
    this.unresponsive = false;
    if (typeof frame.sceneEpoch === 'number') { this.epoch = frame.sceneEpoch; this.revision = frame.revision; }
    entry.resolve(frame);
  }
  nextRaw(timeoutMs) {
    if (this.raw.length) return Promise.resolve(this.raw.shift());
    return new Promise((ok, fail) => {
      const t = setTimeout(() => fail(new BridgeError('START_TIMEOUT', 'No hello from Blender.')), timeoutMs);
      this.rawWaiters.push(f => { clearTimeout(t); ok(f); });
    });
  }
  /** Send one operation. Resolves to the bridge reply (ok or error); rejects on transport failure/timeout. */
  call(operation, args = {}, { sceneEpoch, expectedRevision, requestId = randomUUID(), timeoutMs = 120000 } = {}) {
    if (!this.alive) return Promise.reject(new BridgeError('SESSION_EXITED', 'The Blender session is not running.'));
    const req = { requestId, operation, sessionId: this.sessionId, sceneEpoch, expectedRevision, args };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        this.unresponsive = true;
        reject(new BridgeError('TIMEOUT', `Blender did not finish ${operation} within ${Math.round(timeoutMs / 1000)}s. It may still be working; the outcome is unknown.`, { requestId, outcome: 'unknown' }));
      }, timeoutMs);
      this.pending.set(requestId, { resolve, reject, timer, operation });
      try { this.socket.write(encodeFrame(req)); } catch (e) { clearTimeout(timer); this.pending.delete(requestId); reject(e); }
    });
  }
  failAll(code, message) {
    for (const [id, e] of this.pending) { clearTimeout(e.timer); e.reject(new BridgeError(code, message, { requestId: id, operation: e.operation, outcome: 'unknown' })); }
    this.pending.clear();
  }
  /** Ask the bridge to stop; fall back to killing the owned process. */
  async shutdown(graceMs = 20000) {
    if (this.alive) { try { await this.call('shutdown', {}, { timeoutMs: graceMs }); } catch { /* fall through */ } }
    let timer;
    const exited = await Promise.race([this.exited.then(() => true), new Promise(r => { timer = setTimeout(() => r(false), graceMs); })]);
    clearTimeout(timer);
    if (!exited) await killTree(this.child);
    this.socket.destroy();
    return { exit: this.exit, killed: !exited };
  }
  kill() { this.socket.destroy(); return killTree(this.child); }
}

export const newId = prefix => `${prefix}-${randomUUID().replace(/-/g, '').slice(0, 16)}`;
