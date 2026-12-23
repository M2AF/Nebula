// Stand-in for python/bridge.py, used only by bridge.test.mjs. Speaks the same loopback protocol
// (length-prefixed JSON, hello/welcome token exchange) without Blender. FAKE_BRIDGE selects a behaviour.
import { connect } from 'node:net';
import { encodeFrame, FrameDecoder, PROTOCOL } from '../service/bridge-link.mjs';

const mode = process.env.FAKE_BRIDGE || 'good';
const token = mode === 'bad-token' ? 'f'.repeat(64) : process.env.NEBULA_BRIDGE_TOKEN;
const sessionId = process.env.NEBULA_BRIDGE_SESSION;
const socket = connect(Number(process.env.NEBULA_BRIDGE_PORT), '127.0.0.1');
const decoder = new FrameDecoder();
let welcomed = false, epoch = Number(process.env.NEBULA_BRIDGE_EPOCH || 1), revision = 0;
const receipts = new Map();
const send = obj => socket.write(encodeFrame(obj));

socket.on('connect', () => send({ type: 'hello', protocol: mode === 'bad-protocol' ? PROTOCOL + 1 : PROTOCOL, token, sessionId }));
socket.on('close', () => process.exit(0));
socket.on('error', () => process.exit(1));
socket.on('data', chunk => {
  for (const f of decoder.push(chunk)) {
    if (!welcomed) { welcomed = f.type === 'welcome' && f.token === process.env.NEBULA_BRIDGE_TOKEN; if (!welcomed) process.exit(3); continue; }
    handle(f);
  }
});

function reply(req, body) {
  const out = { requestId: req.requestId, sessionId, sceneEpoch: epoch, revision, ...body };
  receipts.set(req.requestId, out);
  send(out);
}

function handle(req) {
  if (receipts.has(req.requestId)) return send({ ...receipts.get(req.requestId), duplicate: true });
  if (req.sessionId !== sessionId) return reply(req, { ok: false, error: { code: 'WRONG_SESSION', message: 'wrong session' } });
  if (req.sceneEpoch != null && req.sceneEpoch !== epoch) return reply(req, { ok: false, error: { code: 'STALE_EPOCH', message: 'stale epoch' } });
  if (req.expectedRevision != null && req.expectedRevision !== revision)
    return reply(req, { ok: false, error: { code: 'STALE_REVISION', message: 'stale revision' } });
  switch (req.operation) {
    case 'ping': return reply(req, { ok: true, result: { pong: true } });
    case 'mutate': revision += 1; return reply(req, { ok: true, result: { revision } });
    case 'echo': return reply(req, { ok: true, result: req.args });
    case 'hang': return; // never answers
    case 'die': process.exit(7); return;
    case 'garbage': { const head = Buffer.alloc(4); head.writeUInt32BE(64 * 1024 * 1024); socket.write(head); return; }
    case 'shutdown': reply(req, { ok: true, result: {} }); setTimeout(() => process.exit(0), 20); return;
    default: return reply(req, { ok: false, error: { code: 'UNKNOWN_OPERATION', message: req.operation } });
  }
}
