// Host channel to the Agent Wallet service: the real `walletDappRequest` adapter (replaces the 4200 stub).
//
// Main process only. The service announces a named pipe and a per-launch key on its stderr (never on stdout/MCP),
//   {"agentWallet":"host","pipe":"\\\\.\\pipe\\nebula-agent-wallet-<hex>","key":"<64 hex>"}
// which desktop.mjs reads beside the page address and redacts the same way. A web page cannot open a named pipe and
// Gemma's tools never see the key. Protocol v1 (Magic Money Wallet src/agent-wallet/host.ts):
//   S→H hello {sn}; H→S auth {hn, launchId, proof=HMAC(key,"nebula-agent-wallet/host/v1|sn|hn|launchId")};
//   S→H ready {proof=HMAC(key,"nebula-agent-wallet/service/v1|sn|hn|launchId")}  (mutual proof, fresh nonces)
//   then every frame {seq, body:"<json>", mac=HMAC(session, dir|seq|body)}, session=HMAC(key,"nebula-agent-wallet/session/v1|sn|hn|launchId"),
//   seq +1 per direction from 1. Bodies H→S: request {request}, cancel {requestId}, current {checkId, current};
//   S→H: result {requestId, ok, result|error}, check {requestId, checkId} (answered from the broker's isCurrent()).
// One session per broker launchId: a broker reset (new launchId) ends the session, which revokes the service's
// document connections. Aborting a request sends cancel; a dropped connection rejects everything in flight.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { connect as netConnect } from 'node:net';
import { WalletDappError } from './desktop-wallet-bridge.mjs';

const hostLine = /\{"agentWallet":"host"[^\r\n]*\}/g;
const windowsPipe = /^\\\\\.\\pipe\\nebula-agent-wallet-[a-f0-9]{32}$/;
const unixSocket = /^\/[\w./-]*nebula-agent-wallet-[a-f0-9]{32}\.sock$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const hmac = (key, text) => createHmac('sha256', key).update(text).digest('hex');
const equalHex = (a, b) => typeof a === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const MAX_LINE = 256 * 1024;

/** The host channel the service printed on stderr (the last complete announcement), or null. */
export function walletHostAddress(text) {
  let found = null;
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (!line.startsWith('{"agentWallet":"host"')) continue;
    try {
      const value = JSON.parse(line);
      const pipeOk = typeof value.pipe === 'string' && value.pipe.length <= 200 &&
        (windowsPipe.test(value.pipe) || unixSocket.test(value.pipe));
      if (Object.keys(value).length === 3 && pipeOk && typeof value.key === 'string' && /^[a-f0-9]{64}$/.test(value.key)) found = { pipe: value.pipe, key: value.key };
    } catch { /* a partial line; wait for the rest */ }
  }
  return found;
}
/** Stderr with the host channel (a per-launch credential) removed. */
export function redactWalletHost(text) {
  return String(text ?? '').replace(hostLine, '{"agentWallet":"host","pipe":"[hidden]","key":"[hidden]"}');
}

const disconnected = () => new WalletDappError(4100, 'The Agent Wallet service disconnected.');

/**
 * @param {{pipe: string, key: string, connect?: typeof netConnect, handshakeMs?: number}} options
 * @returns {{request: (request: object, lifecycle: {signal: AbortSignal, isCurrent: () => boolean}) => Promise<unknown>, close: () => void}}
 */
export function createWalletHostClient({ pipe, key, connect = netConnect, handshakeMs = 5000 }) {
  if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)) throw new Error('Invalid wallet host key.');
  const secret = Buffer.from(key, 'hex');
  let session = null; // { socket, launchId, ready: Promise, key, outSeq, inSeq, pending: Map }
  let closed = false;

  function end(s, error = disconnected()) {
    if (session === s) session = null;
    for (const entry of s.pending.values()) entry.reject(error);
    s.pending.clear();
    s.socket.destroy();
  }
  function send(s, body) {
    const text = JSON.stringify(body), seq = ++s.outSeq;
    s.socket.write(`${JSON.stringify({ seq, body: text, mac: hmac(s.key, `h2s|${seq}|${text}`) })}\n`);
  }
  function open(launchId) {
    const socket = connect(pipe);
    const hn = randomBytes(32).toString('hex');
    const s = { socket, launchId, key: null, outSeq: 0, inSeq: 0, pending: new Map(), sn: '' };
    let buffer = '';
    s.ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => { reject(new WalletDappError(4200, 'The Agent Wallet service did not answer.')); end(s); }, handshakeMs);
      timer.unref?.();
      const fail = () => { clearTimeout(timer); reject(new WalletDappError(4200, 'Agent Wallet dApp support is not available.')); };
      socket.on('error', () => { fail(); end(s); });
      socket.on('close', () => { fail(); end(s); });
      socket.setEncoding('utf8');
      socket.on('data', chunk => {
        buffer += chunk;
        if (buffer.length > MAX_LINE && !buffer.includes('\n')) { end(s); return; }
        let at;
        while ((at = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, at); buffer = buffer.slice(at + 1);
          let frame;
          try { frame = JSON.parse(line); } catch { end(s); return; }
          if (!s.key) {
            const tail = () => `|${s.sn}|${hn}|${launchId}`;
            if (frame.t === 'hello' && frame.v === 1 && typeof frame.sn === 'string' && /^[0-9a-f]{64}$/.test(frame.sn) && !s.sn) {
              s.sn = frame.sn;
              socket.write(`${JSON.stringify({ t: 'auth', hn, launchId, proof: hmac(secret, `nebula-agent-wallet/host/v1${tail()}`) })}\n`);
            } else if (frame.t === 'ready' && s.sn && equalHex(frame.proof, hmac(secret, `nebula-agent-wallet/service/v1${tail()}`))) {
              s.key = Buffer.from(hmac(secret, `nebula-agent-wallet/session/v1${tail()}`), 'hex');
              clearTimeout(timer); resolve();
            } else { end(s); return; } // not our service (no key) or out of order
            continue;
          }
          if (frame.seq !== s.inSeq + 1 || typeof frame.body !== 'string' || !equalHex(frame.mac, hmac(s.key, `s2h|${frame.seq}|${frame.body}`))) { end(s); return; }
          s.inSeq = frame.seq;
          let body;
          try { body = JSON.parse(frame.body); } catch { end(s); return; }
          const entry = s.pending.get(body.requestId);
          if (body.t === 'check') {
            let current = false;
            try { current = Boolean(entry && !entry.signal.aborted && entry.isCurrent()); } catch { current = false; }
            send(s, { t: 'current', checkId: String(body.checkId), current });
          } else if (body.t === 'result' && entry) {
            s.pending.delete(body.requestId);
            if (body.ok) entry.resolve(body.result ?? null);
            else entry.reject(new WalletDappError(Number.isInteger(body.error?.code) ? body.error.code : -32603, String(body.error?.message ?? 'Agent Wallet request failed.').slice(0, 300)));
          }
        }
      });
    });
    s.ready.catch(() => {});
    return s;
  }

  async function request(input, { signal, isCurrent }) {
    if (closed) throw disconnected();
    if (!input || typeof input.requestId !== 'string' || !UUID.test(input.launchId)) throw new WalletDappError(-32602, 'Invalid wallet request.');
    if (signal?.aborted) throw new WalletDappError(4100, 'The dApp document changed.');
    if (session && session.launchId !== input.launchId) end(session, new WalletDappError(4100, 'Agent Wallet restarted or was removed.'));
    session ??= open(input.launchId);
    const s = session;
    await s.ready;
    if (s.pending.has(input.requestId)) throw new WalletDappError(4100, 'Duplicate wallet request.');
    return new Promise((resolve, reject) => {
      const entry = { resolve, reject, signal, isCurrent };
      const abort = () => {
        if (!s.pending.delete(input.requestId)) return;
        try { send(s, { t: 'cancel', requestId: input.requestId }); } catch { /* the connection is gone anyway */ }
        reject(new WalletDappError(4100, 'The dApp document changed.'));
      };
      const done = fn => value => { signal?.removeEventListener?.('abort', abort); fn(value); };
      entry.resolve = done(resolve); entry.reject = done(reject);
      s.pending.set(input.requestId, entry);
      signal?.addEventListener?.('abort', abort, { once: true });
      send(s, { t: 'request', request: input });
    });
  }

  return {
    request,
    close() { closed = true; if (session) end(session); }
  };
}
