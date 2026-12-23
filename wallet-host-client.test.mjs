// Host channel client (the real walletDappRequest adapter) against an in-test service that speaks protocol v1.
// The real service is Magic Money Wallet's src/agent-wallet/host.ts; wallet-host-e2e.test.mjs runs against it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWalletHostClient, redactWalletHost, walletHostAddress } from './wallet-host-client.mjs';
import { WalletDappError } from './desktop-wallet-bridge.mjs';

const hmac = (key, text) => createHmac('sha256', key).update(text).digest('hex');
const pipeName = () => process.platform === 'win32' ? `\\\\.\\pipe\\nebula-agent-wallet-${randomBytes(16).toString('hex')}` : join(tmpdir(), `nebula-agent-wallet-${randomBytes(16).toString('hex')}.sock`);

/** Minimal protocol v1 service. `answer(body, api)` handles each request. */
async function fakeService({ key = randomBytes(32).toString('hex'), proveWith = key, answer } = {}) {
  const pipe = pipeName(), seen = { sessions: [], cancels: [], frames: [] };
  const server = createServer(socket => {
    const sn = randomBytes(32).toString('hex');
    let session = null, outSeq = 0, inSeq = 0, buffer = '';
    socket.setEncoding('utf8');
    socket.on('error', () => {});
    socket.write(`${JSON.stringify({ t: 'hello', v: 1, sn })}\n`);
    const send = body => { const text = JSON.stringify(body), seq = ++outSeq; socket.write(`${JSON.stringify({ seq, body: text, mac: hmac(session, `s2h|${seq}|${text}`) })}\n`); };
    socket.on('data', chunk => {
      buffer += chunk;
      let at;
      while ((at = buffer.indexOf('\n')) >= 0) {
        const frame = JSON.parse(buffer.slice(0, at)); buffer = buffer.slice(at + 1);
        if (!session) {
          const k = Buffer.from(key, 'hex'), tail = `|${sn}|${frame.hn}|${frame.launchId}`;
          if (frame.proof !== hmac(k, `nebula-agent-wallet/host/v1${tail}`)) { socket.destroy(); return; }
          session = Buffer.from(hmac(k, `nebula-agent-wallet/session/v1${tail}`), 'hex');
          seen.sessions.push(frame.launchId);
          socket.write(`${JSON.stringify({ t: 'ready', proof: hmac(Buffer.from(proveWith, 'hex'), `nebula-agent-wallet/service/v1${tail}`) })}\n`);
          continue;
        }
        assert.equal(frame.seq, ++inSeq);
        assert.equal(frame.mac, hmac(session, `h2s|${frame.seq}|${frame.body}`));
        const body = JSON.parse(frame.body);
        seen.frames.push(body);
        if (body.t === 'cancel') seen.cancels.push(body.requestId);
        if (body.t === 'request') void Promise.resolve(answer(body.request, { send, socket })).then(result => { if (result !== undefined) send({ t: 'result', requestId: body.request.requestId, ...result }); });
      }
    });
  });
  await new Promise(resolve => server.listen(pipe, resolve));
  return { pipe, key, seen, close: () => new Promise(resolve => server.close(resolve)) };
}
const request = (launchId = randomUUID(), method = 'personal_sign') => ({ requestId: randomUUID(), launchId, documentId: '1:0', epoch: 0, origin: 'https://opensea.io', trusted: true,
  chainFamily: 'evm', method, params: [], digest: '0'.repeat(64), approvedByOwner: false });
const lifecycle = (isCurrent = () => true) => ({ signal: new AbortController().signal, isCurrent });

test('reads and redacts the host announcement from stderr', () => {
  const pipe = String.raw`\\.\pipe\nebula-agent-wallet-` + 'c'.repeat(32), key = 'd'.repeat(64);
  const line = JSON.stringify({ agentWallet: 'host', pipe, key });
  assert.deepEqual(walletHostAddress(`noise\n{"agentWallet":"page","url":"x"}\n${line}\n`), { pipe, key });
  assert.equal(walletHostAddress(line.slice(0, 40)), null);
  assert.equal(walletHostAddress(JSON.stringify({ agentWallet: 'host', pipe: String.raw`\\.\pipe\other`, key })), null);
  assert.equal(redactWalletHost(`a ${line} b`).includes(key), false);
});

test('handshake, results and errors with their codes; isCurrent answers the service check', async () => {
  let checks = 0;
  const svc = await fakeService({ answer: (r, { send }) => {
    if (r.method === 'fail') return { ok: false, error: { code: 4001, message: 'Owner rejected.' } };
    if (r.method === 'check') { send({ t: 'check', requestId: r.requestId, checkId: 'c1' }); return new Promise(() => {}); }
    return { ok: true, result: `signed:${r.method}` };
  } });
  const client = createWalletHostClient(svc);
  const launchId = randomUUID();
  assert.equal(await client.request(request(launchId), lifecycle()), 'signed:personal_sign');
  await assert.rejects(client.request(request(launchId, 'fail'), lifecycle()), error => error instanceof WalletDappError && error.code === 4001);
  void client.request(request(launchId, 'check'), lifecycle(() => { checks++; return false; })).catch(() => {});
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(checks, 1);
  assert.deepEqual(svc.seen.frames.find(f => f.t === 'current'), { t: 'current', checkId: 'c1', current: false });
  assert.deepEqual(svc.seen.sessions, [launchId]);
  // A broker reset (new launchId) starts a new authenticated session.
  const next = randomUUID();
  assert.equal(await client.request(request(next), lifecycle()), 'signed:personal_sign');
  assert.deepEqual(svc.seen.sessions, [launchId, next]);
  client.close(); await svc.close();
});

test('refuses a service that cannot prove the key, cancels on abort and fails pending requests on disconnect', async () => {
  const impostor = await fakeService({ proveWith: randomBytes(32).toString('hex'), answer: () => ({ ok: true, result: 'x' }) });
  await assert.rejects(createWalletHostClient(impostor).request(request(), lifecycle()), error => error.code === 4200);
  await impostor.close();

  let socket;
  const svc = await fakeService({ answer: (_r, api) => { socket = api.socket; return undefined; } });
  const client = createWalletHostClient(svc);
  const controller = new AbortController();
  const pending = client.request(request(), { signal: controller.signal, isCurrent: () => true });
  await new Promise(resolve => setTimeout(resolve, 50));
  controller.abort();
  await assert.rejects(pending, error => error.code === 4100);
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(svc.seen.cancels.length, 1);
  const dropped = client.request(request(), lifecycle());
  await new Promise(resolve => setTimeout(resolve, 50));
  socket.destroy();
  await assert.rejects(dropped, error => error.code === 4100);
  client.close(); await svc.close();
});
