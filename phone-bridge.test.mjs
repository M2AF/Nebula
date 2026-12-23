// Phone access: pairing, signing in, lockouts, the allowed actions, and the Agent Office pass-through.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { PhoneBridge, signChallenge, tailscaleAddress } from './phone-bridge.mjs';

const staticDir = fileURLToPath(new URL('./mobile/', import.meta.url));
let nextPort = 47900 + Math.floor(Math.random() * 250) * 4;

async function bridgeFor(options = {}) {
  let devices = [];
  const calls = [];
  const bridge = new PhoneBridge({
    host: '127.0.0.1', port: nextPort, staticDir, pcName: 'TEST-PC',
    store: { load: async () => devices, save: async list => { devices = structuredClone(list); } },
    call: async (name, args) => { calls.push([name, args]); if (name === 'boom') throw new Error('nope'); return { name, args }; },
    ...options
  });
  nextPort += 4; // app, office, editors, apps
  await bridge.start();
  return { bridge, calls, stored: () => devices };
}

/** A phone: opens the socket, waits for the challenge, and collects messages. */
function phone(bridge, { origin = bridge.origin } = {}) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(bridge.origin.replace('http', 'ws') + '/ws', { origin });
    const messages = [];
    const waiters = [];
    socket.on('message', data => {
      const message = JSON.parse(data.toString());
      messages.push(message);
      for (const waiter of waiters.splice(0)) waiter();
      if (message.t === 'hello') resolve(client);
    });
    let closed = null;
    socket.on('close', (code, reason) => { closed = { code, reason: reason.toString() }; for (const waiter of waiters.splice(0)) waiter(); });
    socket.on('unexpected-response', (request, response) => reject(Object.assign(new Error('refused'), { status: response.statusCode })));
    socket.on('error', error => reject(error));
    const client = {
      socket, messages,
      send: value => socket.send(JSON.stringify(value)),
      next: async type => {
        for (;;) {
          const found = messages.find(message => message.t === type && !message.seen);
          if (found) { found.seen = true; return found; }
          if (closed) throw Object.assign(new Error('closed ' + closed.code), closed);
          await new Promise(done => waiters.push(done));
        }
      },
      closed: async () => { while (!closed) await new Promise(done => waiters.push(done)); return closed; },
      get nonce() { return messages.find(message => message.t === 'hello').nonce; }
    };
  });
}

async function pairedPhone(bridge) {
  const { link } = bridge.newPairing();
  const code = new URL(link.replace('gemmaharness://', 'http://x/')).searchParams.get('c');
  const client = await phone(bridge);
  client.send({ t: 'pair', code, device: 'Pixel Test' });
  const paired = await client.next('paired');
  return { client, device: paired };
}

test('finds the Tailscale address and nothing else', () => {
  assert.equal(tailscaleAddress({ Ethernet: [{ family: 'IPv4', address: '192.168.4.13' }], Tailscale: [{ family: 'IPv4', address: '100.101.7.9' }] }), '100.101.7.9');
  assert.equal(tailscaleAddress({ Ethernet: [{ family: 'IPv4', address: '100.200.1.1' }] }), '', 'outside 100.64.0.0/10');
  assert.equal(tailscaleAddress({}), '');
});

test('a failed start releases both ports so phone access can be retried', async () => {
  for (const offset of [0, 1]) {
    const port = nextPort;
    nextPort += 2;
    const occupied = createServer();
    await new Promise(resolve => occupied.listen(port + offset, '127.0.0.1', resolve));
    const bridge = new PhoneBridge({ host: '127.0.0.1', port, staticDir,
      store: { load: async () => [], save: async () => {} }, call: async () => null });
    try {
      await assert.rejects(bridge.start(), { code: 'EADDRINUSE' });
      assert.equal(bridge.status().running, false);
      const probe = createServer();
      await new Promise((resolve, reject) => probe.once('error', reject).listen(port + (1 - offset), '127.0.0.1', resolve));
      await new Promise(resolve => probe.close(resolve));
      await new Promise(resolve => occupied.close(resolve));
      await bridge.start();
      assert.equal((await fetch(bridge.origin + '/app')).status, 200);
    } finally {
      await bridge.stop();
      if (occupied.listening) await new Promise(resolve => occupied.close(resolve));
    }
  }
});

test('the phone page signs the challenge exactly like the PC checks it', async () => {
  const context = { TextEncoder, atob, Uint8Array, Uint32Array, DataView, Math, Array };
  context.globalThis = context;
  runInNewContext(await readFile(new URL('./mobile/sha256.js', import.meta.url), 'utf8'), context);
  const secret = 'q0Yb3x1n2L9xHq0wqZ8m4o6yJr7Gd2pFh1sKz0aBcDe';
  for (const nonce of ['abc', 'f'.repeat(64), '']) assert.equal(context.gemmaSign(secret, nonce), signChallenge(secret, nonce));
  assert.equal(context.gemmaSha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('pairs once with the QR code, then signs in with the secret, and runs actions', async () => {
  const { bridge, calls, stored } = await bridgeFor();
  try {
    const { client, device } = await pairedPhone(bridge);
    assert.equal(device.pc, 'TEST-PC');
    assert.equal(stored().length, 1);
    assert.equal(stored()[0].name, 'Pixel Test');
    client.send({ t: 'call', id: 1, name: 'load', args: [] });
    assert.deepEqual((await client.next('result')).value, { name: 'load', args: [] });
    client.send({ t: 'call', id: 2, name: 'boom', args: [] });
    assert.deepEqual(await client.next('result'), { t: 'result', id: 2, ok: false, error: 'nope', seen: true });
    bridge.broadcast({ type: 'delta', content: 'hi' });
    assert.equal((await client.next('event')).event.content, 'hi');
    client.socket.close();

    // The same code does not work twice.
    const again = await phone(bridge);
    again.send({ t: 'pair', code: 'whatever', device: 'Thief' });
    assert.equal((await again.closed()).code, 4002);

    // Signing in later: the secret signs the fresh challenge.
    const later = await phone(bridge);
    later.send({ t: 'auth', id: device.id, mac: signChallenge(device.secret, later.nonce) });
    await later.next('ready');
    assert.equal(bridge.status().devices[0].online, true);
    later.send({ t: 'call', id: 7, name: 'switch-chat', args: ['abc'] });
    await later.next('result');
    assert.deepEqual(calls.at(-1), ['switch-chat', ['abc']]);

    // Removing the phone on the PC disconnects it, and it cannot sign in again.
    await bridge.removeDevice(device.id);
    assert.equal((await later.closed()).code, 4003);
    const removed = await phone(bridge);
    removed.send({ t: 'auth', id: device.id, mac: signChallenge(device.secret, removed.nonce) });
    assert.equal((await removed.closed()).code, 4003);
  } finally { await bridge.stop(); }
});

test('refuses wrong secrets, other sites, actions before sign-in, and locks out repeated failures', async () => {
  const { bridge, calls } = await bridgeFor();
  try {
    const { client, device } = await pairedPhone(bridge);
    client.socket.close();
    // A replayed answer to an old challenge fails: each connection gets a new one.
    const first = await phone(bridge);
    const oldMac = signChallenge(device.secret, first.nonce);
    first.socket.close();
    const replay = await phone(bridge);
    replay.send({ t: 'auth', id: device.id, mac: oldMac });
    assert.equal((await replay.closed()).code, 4003);
    // Calling before signing in closes the connection and runs nothing.
    const early = await phone(bridge);
    early.send({ t: 'call', id: 1, name: 'ask', args: ['hi'] });
    assert.equal((await early.closed()).code, 4001);
    assert.equal(calls.length, 0);
    // Another web page cannot open the link from the phone's browser.
    await assert.rejects(phone(bridge, { origin: 'http://evil.example' }), error => error.status === 403);
    // After 8 failures the address is refused for a while, even with the right secret.
    for (let i = 0; i < 6; i++) {
      const guess = await phone(bridge);
      guess.send({ t: 'auth', id: device.id, mac: '0'.repeat(64) });
      await guess.closed();
    }
    await assert.rejects(phone(bridge), error => error.status === 403);
  } finally { await bridge.stop(); }
});

test('a pairing code expires and stops after wrong guesses', async () => {
  const { bridge } = await bridgeFor();
  try {
    const { link } = bridge.newPairing();
    const code = new URL(link.replace('gemmaharness://', 'http://x/')).searchParams.get('c');
    for (let i = 0; i < 5; i++) {
      const guess = await phone(bridge);
      guess.send({ t: 'pair', code: 'x' + i, device: 'Guess' });
      await guess.closed();
    }
    bridge.failures.clear();
    const late = await phone(bridge);
    late.send({ t: 'pair', code, device: 'Real' });
    assert.equal((await late.closed()).code, 4002, 'five wrong guesses end the code');
    bridge.newPairing();
    bridge.pairing.expires = Date.now() - 1;
    const expired = await phone(bridge);
    expired.send({ t: 'pair', code: bridge.pairing.code, device: 'Real' });
    assert.match((await expired.closed()).reason, /expired/);
  } finally { await bridge.stop(); }
});

test('serves only the phone page files, with a strict content policy', async () => {
  const { bridge } = await bridgeFor();
  try {
    const page = await fetch(bridge.origin + '/app');
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
    assert.match(await page.text(), /Nebula/);
    assert.equal((await fetch(bridge.origin + '/app/wordmark.png')).status, 200);
    assert.equal((await fetch(bridge.origin + '/app/markdown-it.js')).status, 200);
    const tabs = await fetch(bridge.origin + '/app/terminal-tabs.mjs');
    assert.equal(tabs.status, 200);
    assert.match(tabs.headers.get('content-type'), /javascript/);
    assert.match(await tabs.text(), /initializeTerminalTabs/);
    for (const path of ['/app/../package.json', '/package.json', '/app/secrets.bin', '/mobile/app.js']) assert.equal((await fetch(bridge.origin + path)).status, 404, path);
    assert.equal((await fetch(bridge.origin + '/app', { method: 'POST' })).status, 405);
  } finally { await bridge.stop(); }
});

test('Agent Office opens only with a ticket from a signed-in phone, and looks like a same-origin request to the office', async () => {
  const seen = [];
  const office = createServer((request, response) => {
    seen.push({ method: request.method, url: request.url, host: request.headers.host, origin: request.headers.origin, cookie: request.headers.cookie });
    if (request.url.startsWith('/api')) { response.writeHead(200, { 'content-type': 'application/json' }); response.end('{"ok":true}'); return; }
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end('<html><body><h1>Office</h1></body></html>');
  });
  await new Promise(done => office.listen(0, '127.0.0.1', done));
  const officeTarget = 'http://127.0.0.1:' + office.address().port;
  const { bridge } = await bridgeFor({ officeTarget, officeCss: () => ':root{--bg:#123456}</style><script>', officePath: () => '/?embed=harness&project=C%3A%5Cp' });
  try {
    assert.equal((await fetch(bridge.officeOrigin + '/')).status, 403, 'no cookie');
    assert.equal((await fetch(bridge.officeOrigin + '/__phone/enter?ticket=made-up', { redirect: 'manual' })).status, 403);
    const { client } = await pairedPhone(bridge);
    client.send({ t: 'call', id: 1, name: 'office-ticket', args: [] });
    const { url } = (await client.next('result')).value;
    const enter = await fetch(url, { redirect: 'manual' });
    assert.equal(enter.status, 302);
    assert.equal(enter.headers.get('location'), '/?embed=harness&project=C%3A%5Cp');
    const cookie = enter.headers.get('set-cookie').split(';')[0];
    assert.match(enter.headers.get('set-cookie'), /HttpOnly/);
    assert.equal((await fetch(url, { redirect: 'manual' })).status, 403, 'a ticket works once');
    const page = await fetch(bridge.officeOrigin + '/?embed=harness', { headers: { cookie } });
    const html = await page.text();
    assert.match(html, /<h1>Office<\/h1>/);
    assert.match(html, /--bg:#123456/);
    assert.doesNotMatch(html, /<script>/, 'the theme cannot close the style tag');
    assert.match(html, /← Chat/);
    // The office sees its own host and origin, and never the phone's cookie.
    const post = await fetch(bridge.officeOrigin + '/api/approvals/1', { method: 'POST', headers: { cookie, origin: bridge.officeOrigin, 'content-type': 'application/json' }, body: '{}' });
    assert.equal(post.status, 200);
    const last = seen.at(-1);
    assert.equal(last.host, new URL(officeTarget).host);
    assert.equal(last.origin, officeTarget);
    assert.equal(last.cookie, undefined);
    // A change from any other page is refused before it reaches the office.
    const count = seen.length;
    assert.equal((await fetch(bridge.officeOrigin + '/api/approvals/1', { method: 'POST', headers: { cookie, origin: 'http://evil.example' }, body: '{}' })).status, 403);
    assert.equal(seen.length, count);
    // Removing the phone ends its office session.
    await bridge.removeDevice(bridge.devices[0].id);
    assert.equal((await fetch(bridge.officeOrigin + '/', { headers: { cookie } })).status, 403);
  } finally {
    await bridge.stop();
    office.close();
  }
});

test('add-on pages get their own origins, framable only by the phone page; SDK apps need a session from a signed-in phone', async () => {
  const editorAsset = async path => path === '/margin/index.html' ? { body: '<h1>Margin</h1>', headers: { 'Content-Type': 'text/html', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'" } } : null;
  const appAsset = async path => path === '/nebula-sdk.js' ? { body: 'export {}', headers: { 'Content-Type': 'text/javascript' } }
    : path === '/nebula-blender/web/index.html' ? { body: '<h1>Studio</h1>', headers: { 'Content-Type': 'text/html', 'Content-Security-Policy': "default-src 'none'" } } : null;
  const { bridge } = await bridgeFor({ editorAsset, appAsset });
  try {
    assert.deepEqual(bridge.addonOrigins, { editors: bridge.editorsOrigin, apps: bridge.appsOrigin });
    const page = await fetch(bridge.origin + '/app');
    const pageCsp = page.headers.get('content-security-policy');
    assert.match(pageCsp, new RegExp("frame-src " + bridge.editorsOrigin + ' ' + bridge.appsOrigin + ';'));
    assert.match(pageCsp, /frame-ancestors 'none'/, 'the phone page itself is never framed');
    const editor = await fetch(bridge.editorsOrigin + '/margin/index.html');
    assert.equal(editor.status, 200);
    assert.equal(await editor.text(), '<h1>Margin</h1>');
    assert.equal(editor.headers.get('content-security-policy'), "default-src 'none'; frame-ancestors " + bridge.origin, 'only the phone page may frame it');
    assert.equal((await fetch(bridge.editorsOrigin + '/margin/../secret')).status, 404);
    assert.equal((await fetch(bridge.editorsOrigin + '/margin/index.html', { method: 'POST' })).status, 405);
    // SDK apps: the shared SDK script is public, app files need a session path.
    assert.equal((await fetch(bridge.appsOrigin + '/nebula-sdk.js')).status, 200);
    assert.equal((await fetch(bridge.appsOrigin + '/nebula-blender/web/index.html')).status, 403);
    assert.equal((await fetch(bridge.appsOrigin + '/s/' + 'a'.repeat(43) + '/nebula-blender/web/index.html')).status, 403);
    const { client } = await pairedPhone(bridge);
    client.send({ t: 'call', id: 1, name: 'app-session', args: [] });
    const { base } = (await client.next('result')).value;
    assert.ok(base.startsWith(bridge.appsOrigin + '/s/'));
    const studio = await fetch(base + 'nebula-blender/web/index.html');
    assert.equal(studio.status, 200);
    assert.match(studio.headers.get('content-security-policy'), new RegExp('frame-ancestors ' + bridge.origin + '$'));
    assert.equal(studio.headers.get('referrer-policy'), 'no-referrer');
    assert.equal((await fetch(base + 'other-app/index.html')).status, 404);
    assert.equal((await fetch(base + 'nebula-blender/_artifacts/x?y=1')).status, 404, 'artifacts take no query');
    // Removing the phone ends its app sessions.
    await bridge.removeDevice(bridge.devices[0].id);
    assert.equal((await fetch(base + 'nebula-blender/web/index.html')).status, 403);
  } finally { await bridge.stop(); }
});

test('a busy add-on port turns that group off without stopping phone access', async () => {
  const port = nextPort;
  const squatter = createServer(() => {});
  await new Promise(done => squatter.listen(port + 2, '127.0.0.1', done));
  const { bridge } = await bridgeFor({ editorAsset: async () => null, appAsset: async () => null });
  try {
    assert.equal(bridge.port, port);
    assert.deepEqual(bridge.addonOrigins, { editors: null, apps: bridge.appsOrigin });
    const csp = (await fetch(bridge.origin + '/app')).headers.get('content-security-policy');
    assert.match(csp, new RegExp('frame-src ' + bridge.appsOrigin + ';'));
    assert.doesNotMatch(csp, new RegExp(bridge.editorsOrigin));
    await bridge.stop();
    assert.deepEqual(bridge.addonOrigins, { editors: null, apps: null });
  } finally { await bridge.stop(); squatter.close(); }
});

test('without add-on resolvers the phone page frames nothing', async () => {
  const { bridge } = await bridgeFor();
  try {
    assert.match((await fetch(bridge.origin + '/app')).headers.get('content-security-policy'), /frame-src 'none'/);
    assert.deepEqual(bridge.addonOrigins, { editors: null, apps: null });
  } finally { await bridge.stop(); }
});
