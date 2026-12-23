// Phone access: lets a paired Android phone use the Harness from anywhere, over Tailscale.
//
// Security, in layers:
//  - The server listens only on the PC's Tailscale address (100.64.0.0/10). Nothing is opened on the home network or
//    the internet; Tailscale (WireGuard) encrypts and authenticates the link between the user's own devices.
//  - A phone pairs once with a one-time code from the QR (128-bit, 5 minutes, a few wrong tries end it). It gets its
//    own secret, kept OS-encrypted on the PC. Every later connection proves it holds the secret by signing a fresh
//    random challenge (HMAC-SHA256), so the secret itself is never sent again.
//  - The live link only accepts its own page's origin (no other site can connect from the phone's browser), refuses
//    an address after repeated failures, and runs only the actions listed in phone-actions (no PC file dialogs,
//    connector secrets or settings files).
//  - Agent Office is reached through a second port that needs a one-time ticket from an authenticated phone, then a
//    cookie tied to that phone. Removing a phone closes its connections and ends its Office sessions.
//  - Add-on pages run on their own origins so they never share storage with this page (which holds the phone's
//    secret): port + 2 serves the bundled Margin Markdown/Photoshoot editors (static files only), port + 3 serves
//    official SDK apps under a per-phone session path that an authenticated phone requests over the live link.
//    Both may be framed only by this page. They are optional: if a port is busy, the rest still works.
import { createServer, request as httpRequest } from 'node:http';
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { networkInterfaces, hostname } from 'node:os';
import { join } from 'node:path';
import { connect as netConnect } from 'node:net';
import { WebSocketServer } from 'ws';
import qrcode from 'qrcode-generator';

export const defaultPhonePort = 47821;
const pairingLifetime = 5 * 60 * 1000;
const ticketLifetime = 60 * 1000;
const failureWindow = 15 * 60 * 1000;
const maxFailures = 8;
const maxMessage = 48 * 1024 * 1024;
const appSessionLifetime = 12 * 60 * 60 * 1000;

/** The PC's Tailscale IPv4 address (100.64.0.0/10), or '' when Tailscale is not connected. */
export function tailscaleAddress(interfaces = networkInterfaces()) {
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.family !== 'IPv4' && entry.family !== 4) continue;
      const [a, b] = entry.address.split('.').map(Number);
      if (a === 100 && b >= 64 && b <= 127) return entry.address;
    }
  }
  return '';
}

/** HMAC-SHA256 of the challenge with the device secret, as hex. The phone computes the same. */
export function signChallenge(secret, nonce) {
  return createHmac('sha256', Buffer.from(secret, 'base64url')).update(nonce).digest('hex');
}

function sameText(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && timingSafeEqual(left, right);
}

/** The QR code for a pairing link, as an SVG string. */
export function qrSvg(text) {
  const code = qrcode(0, 'M');
  code.addData(text);
  code.make();
  return code.createSvgTag({ cellSize: 6, margin: 3, scalable: true });
}

const staticFiles = {
  '/app': ['index.html', 'text/html; charset=utf-8'],
  '/app/': ['index.html', 'text/html; charset=utf-8'],
  '/app/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/app/terminal-tabs.mjs': ['../terminal-tabs-ui.mjs', 'text/javascript; charset=utf-8'],
  '/app/file-transfer.mjs': ['../file-transfer-ui.mjs', 'text/javascript; charset=utf-8'],
  '/app/spelling-ui.mjs': ['../spelling-ui.mjs', 'text/javascript; charset=utf-8'],
  '/app/spelling-core.mjs': ['../spelling-core.mjs', 'text/javascript; charset=utf-8'],
  '/app/spelling.css': ['../spelling.css', 'text/css; charset=utf-8'],
  '/app/writing-ui.mjs': ['../writing-ui.mjs', 'text/javascript; charset=utf-8'],
  '/app/writing.css': ['../writing.css', 'text/css; charset=utf-8'],
  '/app/pdf-ui.mjs': ['../pdf-ui.mjs', 'text/javascript; charset=utf-8'],
  '/app/addon-hosts.mjs': ['addon-hosts.mjs', 'text/javascript; charset=utf-8'],
  '/app/margin-md.png': ['../Logos/margin-md.png', 'image/png'],
  '/app/margin-photoshoot.png': ['../Logos/margin-photoshoot.png', 'image/png'],
  '/app/pdf.css': ['../pdf.css', 'text/css; charset=utf-8'],
  '/app/margin-mark.png': ['../native/margin/mark.png', 'image/png'],
  '/app/app.css': ['app.css', 'text/css; charset=utf-8'],
  '/app/sha256.js': ['sha256.js', 'text/javascript; charset=utf-8'],
  '/app/icon.png': ['icon.png', 'image/png'],
  '/app/wordmark.png': ['../nebula-wordmark.png', 'image/png'],
  '/app/markdown-it.js': ['../node_modules/markdown-it/dist/browser/markdown-it.umd.min.js', 'text/javascript; charset=utf-8']
};
/** Headers for the phone page. It may frame only the add-on origins that are running. */
const pageHeaders = (frames = []) => ({
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; media-src 'self' data: blob:; frame-src " + (frames.length ? frames.join(' ') : "'none'") + "; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store'
});
/** An add-on file's own CSP, allowed to be framed only by the phone page. */
const framedBy = (csp, origin) => String(csp || "default-src 'none'").split(';').map(part => part.trim()).filter(part => part && !/^frame-ancestors\b/i.test(part)).concat('frame-ancestors ' + origin).join('; ');

export class PhoneBridge {
  /**
   * @param {object} options
   * @param {string} options.host            address to listen on (the Tailscale address; 127.0.0.1 in tests)
   * @param {number} [options.port]          the app port; Agent Office is served on port + 1
   * @param {string} options.staticDir       folder holding the phone page (mobile/)
   * @param {{load: () => Promise<object[]>, save: (devices: object[]) => Promise<void>}} options.store
   * @param {(name: string, args: unknown[], device: object) => Promise<unknown>} options.call  runs an allowed action
   * @param {string} [options.officeTarget]  where Agent Office runs on this PC
   * @param {() => string} [options.officeCss] the harness theme for the Office page
   * @param {() => string} [options.officePath] the Office page to open (layout and project)
   * @param {(path: string) => Promise<{status?: number, body: any, headers: object}|null>} [options.editorAsset]
   *   a bundled editor file (port + 2), e.g. /margin/index.html
   * @param {(path: string) => Promise<{status?: number, body: any, headers: object}|null>} [options.appAsset]
   *   an SDK app file (port + 3), e.g. /nebula-blender/web/index.html or /nebula-sdk.js
   * @param {(info: object) => void} [options.onChange] devices or connections changed
   * @param {string} [options.pcName]
   */
  constructor({ host, port = defaultPhonePort, staticDir, store, call, officeTarget = 'http://127.0.0.1:4317', officeCss = () => '', officePath = () => '/?embed=harness', editorAsset = null, appAsset = null, onChange = () => {}, pcName = hostname() }) {
    Object.assign(this, { host, port, staticDir, store, call, officeTarget, officeCss, officePath, editorAsset, appAsset, onChange, pcName });
    this.appSessions = new Map();
    this.available = { editors: false, apps: false };
    this.devices = [];
    this.pairing = null;
    this.clients = new Set();
    this.failures = new Map();
    this.tickets = new Map();
    this.officeSessions = new Map();
    this.servers = [];
  }

  get origin() { return 'http://' + this.host + ':' + this.port; }
  get officeOrigin() { return 'http://' + this.host + ':' + (this.port + 1); }
  get editorsOrigin() { return 'http://' + this.host + ':' + (this.port + 2); }
  get appsOrigin() { return 'http://' + this.host + ':' + (this.port + 3); }
  /** Origins of the add-on servers that are running, or null for one that could not start. */
  get addonOrigins() { return { editors: this.available.editors ? this.editorsOrigin : null, apps: this.available.apps ? this.appsOrigin : null }; }

  async start() {
    this.devices = (await this.store.load()) ?? [];
    const app = createServer((request, response) => void this.serveApp(request, response).catch(error => {
      if (!response.headersSent) response.writeHead(500);
      response.end();
      console.error('Phone page:', error.message);
    }));
    this.wss = new WebSocketServer({ noServer: true, maxPayload: maxMessage });
    app.on('upgrade', (request, socket, head) => {
      const address = request.socket.remoteAddress;
      if (request.url !== '/ws' || request.headers.origin !== this.origin || this.blocked(address)) {
        socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
        return;
      }
      this.wss.handleUpgrade(request, socket, head, ws => this.accept(ws, address));
    });
    const office = createServer((request, response) => this.serveOffice(request, response));
    office.on('upgrade', (request, socket, head) => this.upgradeOffice(request, socket, head));
    // Track both listeners before binding, and wait for both attempts before rollback. Otherwise a failure on
    // one port leaves the other listener alive and every retry reports EADDRINUSE against our own server.
    this.servers = [app, office];
    const results = await Promise.allSettled([[app, this.port], [office, this.port + 1]].map(([server, port]) => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, this.host, () => { server.off('error', reject); resolve(); });
    })));
    const failure = results.find(result => result.status === 'rejected');
    if (failure) {
      await this.stop();
      throw failure.reason;
    }
    // Optional add-on origins: a busy port only turns that add-on group off.
    const optional = [['editors', this.port + 2, this.editorAsset, (request, response) => this.serveEditor(request, response)],
      ['apps', this.port + 3, this.appAsset, (request, response) => this.serveAppFrame(request, response)]];
    await Promise.all(optional.map(async ([name, port, resolver, handler]) => {
      if (!resolver) return;
      const server = createServer((request, response) => void handler(request, response).catch(error => {
        if (!response.headersSent) response.writeHead(500);
        response.end();
        console.error('Phone add-on page:', error.message);
      }));
      try {
        await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, this.host, () => { server.off('error', reject); resolve(); }); });
        this.servers.push(server);
        this.available[name] = true;
      } catch (error) { console.error('Phone add-on port ' + port + ' unavailable:', error.message); }
    }));
    this.changed();
  }

  async stop() {
    for (const client of this.clients) client.ws.terminate();
    this.clients.clear();
    this.wss?.close();
    await Promise.all(this.servers.map(server => new Promise(resolve => { server.closeAllConnections?.(); server.close(() => resolve()); })));
    this.servers = [];
    this.available = { editors: false, apps: false };
    this.appSessions.clear();
    this.pairing = null;
  }

  status() {
    const online = new Set([...this.clients].filter(client => client.device).map(client => client.device.id));
    return {
      running: this.servers.length > 0, address: this.host, port: this.port,
      devices: this.devices.map(({ id, name, created, lastSeen }) => ({ id, name, created, lastSeen, online: online.has(id) })),
      pairing: this.pairing && this.pairing.expires > Date.now() ? { expires: this.pairing.expires } : null
    };
  }

  changed() { this.onChange(this.status()); }

  /** A fresh one-time pairing code, its link and QR. The previous code stops working. */
  newPairing() {
    const code = randomBytes(16).toString('base64url');
    this.pairing = { code, expires: Date.now() + pairingLifetime, tries: 0 };
    const link = 'gemmaharness://pair?u=' + encodeURIComponent(this.origin) + '&c=' + code + '&n=' + encodeURIComponent(this.pcName);
    this.changed();
    return { link, qr: qrSvg(link), expires: this.pairing.expires, address: this.origin };
  }

  cancelPairing() { this.pairing = null; this.changed(); }

  async removeDevice(id) {
    this.devices = this.devices.filter(device => device.id !== id);
    await this.store.save(this.devices);
    for (const client of this.clients) if (client.device?.id === id) client.ws.close(4003, 'This phone was removed on the PC.');
    for (const [token, session] of this.officeSessions) if (session.device === id) this.officeSessions.delete(token);
    for (const [token, session] of this.appSessions) if (session.device === id) this.appSessions.delete(token);
    this.changed();
  }

  /** Send an event to every connected, signed-in phone. */
  broadcast(event) {
    if (!this.clients.size) return;
    const text = JSON.stringify({ t: 'event', event });
    for (const client of this.clients) if (client.device && client.ws.readyState === 1) client.ws.send(text);
  }

  blocked(address) {
    const entry = this.failures.get(address);
    if (!entry) return false;
    if (Date.now() - entry.first > failureWindow) { this.failures.delete(address); return false; }
    return entry.count >= maxFailures;
  }

  fail(address) {
    const entry = this.failures.get(address);
    if (!entry || Date.now() - entry.first > failureWindow) this.failures.set(address, { first: Date.now(), count: 1 });
    else entry.count++;
  }

  accept(ws, address) {
    const client = { ws, address, nonce: randomBytes(32).toString('hex'), device: null };
    this.clients.add(client);
    const reply = value => { if (ws.readyState === 1) ws.send(JSON.stringify(value)); };
    // Signing in must happen quickly; an idle unauthenticated socket is dropped.
    const timer = setTimeout(() => { if (!client.device) ws.close(4001, 'Sign-in timed out.'); }, 15000);
    reply({ t: 'hello', nonce: client.nonce, pc: this.pcName });
    ws.on('close', () => {
      clearTimeout(timer);
      this.clients.delete(client);
      if (client.device) this.changed();
    });
    ws.on('error', () => {});
    ws.on('message', (data, binary) => {
      let message;
      try {
        if (binary) throw new Error('binary');
        message = JSON.parse(data.toString('utf8'));
      } catch { ws.close(4000, 'Bad message.'); return; }
      if (!client.device) { void this.signIn(client, message, reply); return; }
      if (message?.t === 'call') void this.run(client, message, reply);
      else if (message?.t === 'ping') reply({ t: 'pong' });
    });
  }

  async signIn(client, message, reply) {
    const refuse = (text, code = 4001) => { this.fail(client.address); client.ws.close(code, text); };
    if (message?.t === 'pair') {
      const pairing = this.pairing;
      if (!pairing || pairing.expires < Date.now()) return refuse('That QR code has expired. Show a new one on the PC.', 4002);
      if (!sameText(message.code, pairing.code)) {
        if (++pairing.tries >= 5) this.pairing = null;
        return refuse('That QR code is not valid.', 4002);
      }
      this.pairing = null;
      const device = { id: randomUUID(), name: String(message.device ?? 'Phone').replace(/[\u0000-\u001f]/g, '').slice(0, 60) || 'Phone',
        secret: randomBytes(32).toString('base64url'), created: Date.now(), lastSeen: Date.now() };
      this.devices.push(device);
      await this.store.save(this.devices);
      client.device = device;
      reply({ t: 'paired', id: device.id, secret: device.secret, pc: this.pcName });
      this.changed();
      return;
    }
    if (message?.t === 'auth') {
      const device = this.devices.find(entry => entry.id === message.id);
      if (!device || !sameText(message.mac, signChallenge(device.secret, client.nonce))) return refuse('This phone is not paired with the PC. Scan a new QR code.', 4003);
      client.device = device;
      device.lastSeen = Date.now();
      void this.store.save(this.devices).catch(() => {});
      reply({ t: 'ready', pc: this.pcName });
      this.changed();
      return;
    }
    refuse('Sign in first.');
  }

  async run(client, message, reply) {
    const { id, name } = message;
    const args = Array.isArray(message.args) ? message.args : [];
    try {
      if (name === 'office-ticket') {
        const ticket = randomBytes(24).toString('base64url');
        this.tickets.set(ticket, { device: client.device.id, expires: Date.now() + ticketLifetime });
        reply({ t: 'result', id, ok: true, value: { url: this.officeOrigin + '/__phone/enter?ticket=' + ticket } });
        return;
      }
      if (name === 'app-session') {
        if (!this.available.apps) throw new Error('Phone apps are unavailable: port ' + (this.port + 3) + ' is in use on the PC.');
        const now = Date.now();
        for (const [token, session] of this.appSessions) if (session.expires < now) this.appSessions.delete(token);
        const token = randomBytes(32).toString('base64url');
        this.appSessions.set(token, { device: client.device.id, expires: now + appSessionLifetime });
        reply({ t: 'result', id, ok: true, value: { base: this.appsOrigin + '/s/' + token + '/' } });
        return;
      }
      const value = await this.call(String(name), args, client.device);
      reply({ t: 'result', id, ok: true, value: value ?? null });
    } catch (error) {
      reply({ t: 'result', id, ok: false, error: String(error?.message ?? error) });
    }
  }

  async serveApp(request, response) {
    const path = new URL(request.url, 'http://x').pathname;
    if (request.method !== 'GET') { response.writeHead(405); response.end(); return; }
    if (path === '/') { response.writeHead(302, { location: '/app' }); response.end(); return; }
    const file = staticFiles[path];
    const headers = pageHeaders(Object.values(this.addonOrigins).filter(Boolean));
    if (!file) { response.writeHead(404, headers); response.end('Not found'); return; }
    const body = await readFile(join(this.staticDir, file[0]));
    response.writeHead(200, { ...headers, 'content-type': file[1] });
    response.end(body);
  }

  /** Send an add-on file, framable only by the phone page. */
  sendAsset(response, asset) {
    if (!asset) { response.writeHead(404, { 'content-type': 'text/plain', 'cache-control': 'no-store' }); response.end('Not found'); return; }
    const headers = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store' };
    for (const [key, value] of Object.entries(asset.headers ?? {})) headers[key.toLowerCase()] = value;
    headers['content-security-policy'] = framedBy(headers['content-security-policy'], this.origin);
    response.writeHead(asset.status ?? 200, headers);
    response.end(asset.body);
  }

  async serveEditor(request, response) {
    if (request.method !== 'GET') { response.writeHead(405); response.end(); return; }
    let path;
    try { path = decodeURIComponent(new URL(request.url, 'http://x').pathname); } catch { response.writeHead(400); response.end(); return; }
    this.sendAsset(response, await this.editorAsset(path));
  }

  /** SDK app files under /s/<session>/<app>/...; the shared SDK script is public. */
  async serveAppFrame(request, response) {
    if (request.method !== 'GET') { response.writeHead(405); response.end(); return; }
    const url = new URL(request.url, 'http://x');
    if (url.pathname === '/nebula-sdk.js') { this.sendAsset(response, await this.appAsset('/nebula-sdk.js')); return; }
    const match = /^\/s\/([A-Za-z0-9_-]{43})(\/.*)$/.exec(url.pathname);
    const session = match && this.appSessions.get(match[1]);
    if (!session || session.expires < Date.now() || !this.devices.some(device => device.id === session.device)) {
      response.writeHead(403, { 'content-type': 'text/plain', 'cache-control': 'no-store' }); response.end('Open this app from the Nebula app.'); return;
    }
    let path;
    try { path = decodeURIComponent(match[2]); } catch { response.writeHead(400); response.end(); return; }
    if (url.search && path.includes('/_artifacts/')) { response.writeHead(404); response.end(); return; }
    this.sendAsset(response, await this.appAsset(path));
  }

  officeSession(request) {
    const cookie = String(request.headers.cookie ?? '').split(/;\s*/).find(part => part.startsWith('gho='));
    const token = cookie?.slice(4);
    const session = token && this.officeSessions.get(token);
    return session && this.devices.some(device => device.id === session.device) ? session : null;
  }

  /** Headers for a request passed on to Agent Office: it sees a same-origin request from its own page. */
  officeHeaders(request) {
    const target = new URL(this.officeTarget);
    const headers = { ...request.headers, host: target.host, 'accept-encoding': 'identity' };
    delete headers.cookie;
    if (headers.origin) headers.origin = target.origin;
    if (headers.referer) headers.referer = target.origin + '/';
    return headers;
  }

  serveOffice(request, response) {
    const url = new URL(request.url, 'http://x');
    if (url.pathname === '/__phone/enter') {
      const ticket = this.tickets.get(url.searchParams.get('ticket') ?? '');
      this.tickets.delete(url.searchParams.get('ticket') ?? '');
      if (!ticket || ticket.expires < Date.now()) { response.writeHead(403, { 'content-type': 'text/plain' }); response.end('This link has expired. Open Agent Office again from the app.'); return; }
      const token = randomBytes(32).toString('base64url');
      this.officeSessions.set(token, { device: ticket.device });
      response.writeHead(302, { location: this.officePath(), 'set-cookie': 'gho=' + token + '; HttpOnly; SameSite=Strict; Path=/', 'cache-control': 'no-store' });
      response.end();
      return;
    }
    if (!this.officeSession(request)) { response.writeHead(403, { 'content-type': 'text/plain' }); response.end('Open Agent Office from the Nebula app.'); return; }
    // Changes must come from the Office page itself (same origin), as Agent Office expects.
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) && request.headers.origin !== this.officeOrigin) { response.writeHead(403); response.end(); return; }
    const target = new URL(this.officeTarget);
    const upstream = httpRequest({ host: target.hostname, port: target.port, method: request.method, path: request.url, headers: this.officeHeaders(request) }, reply => {
      const headers = { ...reply.headers };
      delete headers['content-security-policy'];
      if (/text\/html/.test(headers['content-type'] ?? '')) {
        const chunks = [];
        reply.on('data', chunk => chunks.push(chunk));
        reply.on('end', () => {
          const inject = '<style>' + this.officeCss().replace(/</g, '') + '</style>' +
            '<a href="' + this.origin + '/app" style="position:fixed;left:8px;top:8px;z-index:2147483647;display:flex;align-items:center;height:36px;padding:0 12px;border-radius:18px;background:var(--accent,#2d57da);color:var(--accent-ink,#fff);font:600 14px system-ui;text-decoration:none">← Chat</a>';
          const html = Buffer.concat(chunks).toString('utf8');
          const body = html.includes('</body>') ? html.replace('</body>', inject + '</body>') : html + inject;
          delete headers['content-length'];
          response.writeHead(reply.statusCode ?? 200, headers);
          response.end(body);
        });
        return;
      }
      response.writeHead(reply.statusCode ?? 200, headers);
      reply.pipe(response);
    });
    upstream.on('error', () => {
      if (!response.headersSent) response.writeHead(502, { 'content-type': 'text/plain' });
      response.end('Agent Office is not running on the PC. Start it from the app first.');
    });
    request.pipe(upstream);
  }

  upgradeOffice(request, socket, head) {
    if (!this.officeSession(request) || request.headers.origin !== this.officeOrigin) { socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
    const target = new URL(this.officeTarget);
    const upstream = netConnect(Number(target.port), target.hostname, () => {
      const headers = this.officeHeaders(request);
      const lines = [request.method + ' ' + request.url + ' HTTP/1.1', ...Object.entries(headers).map(([key, value]) => key + ': ' + value), '', ''];
      upstream.write(lines.join('\r\n'));
      if (head?.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on('error', () => socket.destroy());
    socket.on('error', () => upstream.destroy());
  }
}
