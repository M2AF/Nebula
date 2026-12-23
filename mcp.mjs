// MCP client manager: connects to stdio and HTTP MCP servers (with OAuth) and exposes their tools to the agent.
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import Ajv from 'ajv';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { effectArgsHash } from './effect-intent.mjs';

export const oauthPort = 33418;
const redirectUrl = 'http://127.0.0.1:' + oauthPort + '/callback';
const ajv = new Ajv({ strict: false, allErrors: false });

/** Parse Claude-Desktop-style config: { "mcpServers": { name: { command, args, env } | { url, headers, transport } } } */
export function parseMcpConfig(text) {
  const parsed = typeof text === 'string' ? JSON.parse(text || '{}') : text;
  const servers = parsed?.mcpServers ?? parsed;
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) throw new Error('Expected an object of MCP servers.');
  const result = {};
  for (const [name, server] of Object.entries(servers)) {
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(name)) throw new Error('Server names use letters, numbers, "-" or "_" (max 32): ' + name);
    if (!server || typeof server !== 'object') throw new Error(name + ': server config must be an object.');
    const base = { disabled: server.disabled === true, ...toolOptions(server, name) };
    if (typeof server.url === 'string') {
      const url = new URL(server.url);
      if (!['https:', 'http:'].includes(url.protocol)) throw new Error(name + ': url must be http(s).');
      result[name] = { ...base, type: server.transport === 'sse' || server.type === 'sse' ? 'sse' : 'http', url: url.href,
        headers: stringMap(server.headers, name + '.headers') };
    } else if (typeof server.command === 'string' && server.command.trim()) {
      if (server.args !== undefined && (!Array.isArray(server.args) || server.args.some(arg => typeof arg !== 'string'))) {
        throw new Error(name + ': args must be an array of strings.');
      }
      result[name] = { ...base, type: 'stdio', command: server.command, args: server.args ?? [],
        env: stringMap(server.env, name + '.env'), cwd: typeof server.cwd === 'string' ? server.cwd : undefined };
    } else throw new Error(name + ': provide either "url" or "command".');
  }
  return result;
}

/**
 * Optional per-server tool settings: timeoutSeconds (10-1800, default 180) for slow tools such as ones that wait on
 * another agent, readOnlyTools (names that only look, so they run without an approval card) and hideTools (names the
 * agent should never see).
 */
function toolOptions(server, label) {
  const names = (value, key) => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.some(entry => typeof entry !== 'string')) throw new Error(label + ': ' + key + ' must be an array of tool names.');
    return value;
  };
  const options = { readOnlyTools: names(server.readOnlyTools, 'readOnlyTools'), hideTools: names(server.hideTools, 'hideTools') };
  if (server.timeoutSeconds !== undefined) {
    const seconds = Number(server.timeoutSeconds);
    if (!Number.isFinite(seconds) || seconds < 10 || seconds > 1800) throw new Error(label + ': timeoutSeconds must be between 10 and 1800.');
    options.timeoutSeconds = seconds;
  }
  return options;
}

function stringMap(value, label) {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Object.values(value).some(entry => typeof entry !== 'string')) {
    throw new Error(label + ' must map names to strings.');
  }
  return { ...value };
}

export function qualifiedName(server, tool) {
  return ('mcp_' + server + '_' + tool).replace(/[^A-Za-z0-9_]/g, '_').slice(0, 64);
}

function flattenResult(result) {
  const texts = [];
  let image;
  for (const item of result.content ?? []) {
    if (item.type === 'text') texts.push(item.text);
    else if (item.type === 'image' && !image) image = Buffer.from(item.data, 'base64');
    else if (item.type === 'resource') texts.push(item.resource?.text ?? '[resource ' + (item.resource?.uri ?? '') + ']');
    else if (item.type === 'resource_link') texts.push('[resource ' + item.uri + '] ' + (item.name ?? ''));
    else texts.push('[' + item.type + ' content]');
  }
  if (!texts.length && result.structuredContent) texts.push(JSON.stringify(result.structuredContent));
  return { text: texts.join('\n'), image };
}

/**
 * store: { load(): Promise<{ oauth: {} }>, save(data): Promise<void> } (encrypted by caller)
 * openExternal(url): opens the system browser for OAuth.
 * onChange(): called when any server status changes.
 */
export class McpManager {
  constructor({ store, openExternal, onChange = () => {}, clientInfo = { name: 'gemma-harness', version: '1.0.0' }, onStderr = () => {}, redactStderr = text => text }) {
    this.store = store;
    // A stdio server's stderr: passed on as it arrives (the Agent Wallet prints its page address there), and
    // redacted before any of it is shown in an error message.
    this.onStderr = onStderr;
    this.redactStderr = redactStderr;
    this.openExternal = openExternal;
    this.onChange = onChange;
    this.clientInfo = clientInfo;
    this.config = {};
    this.servers = new Map();
    this.secrets = { oauth: {} };
    this.interactive = new Set();
    this.pendingAuth = new Map();
  }

  async init(config) {
    this.secrets = { oauth: {}, ...(await this.store.load()) };
    this.config = config;
    await Promise.all(Object.entries(config).filter(([, server]) => !server.disabled)
      .map(([name]) => this.connect(name, { interactive: false }).catch(() => {})));
  }

  async setConfig(config) {
    for (const name of this.servers.keys()) {
      if (!config[name] || JSON.stringify(config[name]) !== JSON.stringify(this.config[name])) await this.disconnect(name);
    }
    for (const name of Object.keys(this.secrets.oauth)) {
      if (!config[name] || config[name].url !== this.config[name]?.url) delete this.secrets.oauth[name];
    }
    await this.store.save(this.secrets);
    this.config = config;
    this.onChange();
    await Promise.all(Object.entries(config).filter(([name, server]) => !server.disabled && !this.servers.get(name)?.client)
      .map(([name]) => this.connect(name, { interactive: false }).catch(() => {})));
  }

  status() {
    return Object.entries(this.config).map(([name, server]) => {
      const entry = this.servers.get(name);
      return {
        name, type: server.type, target: server.url || [server.command, ...server.args].join(' '), disabled: server.disabled,
        status: server.disabled ? 'disabled' : entry?.status || 'disconnected', error: entry?.error || '', tokenRefused: Boolean(entry?.tokenRefused),
        tools: (entry?.tools || []).map(tool => ({ name: tool.qualified, original: tool.name, readOnly: tool.readOnly, description: tool.description }))
      };
    });
  }

  set(name, patch) {
    const entry = { ...(this.servers.get(name) || {}), ...patch };
    this.servers.set(name, entry);
    this.onChange();
    return entry;
  }

  authProvider(name) {
    const manager = this;
    const slot = () => (manager.secrets.oauth[name] ??= {});
    const persist = () => manager.store.save(manager.secrets);
    return {
      get redirectUrl() { return redirectUrl; },
      get clientMetadata() {
        return { client_name: 'Nebula', redirect_uris: [redirectUrl], grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'], token_endpoint_auth_method: 'none' };
      },
      state() { return (slot().state = randomBytes(16).toString('hex')); },
      clientInformation() { return slot().client; },
      async saveClientInformation(info) { slot().client = info; await persist(); },
      tokens() { return slot().tokens; },
      async saveTokens(tokens) { slot().tokens = tokens; await persist(); },
      async saveCodeVerifier(verifier) { slot().verifier = verifier; await persist(); },
      codeVerifier() {
        if (!slot().verifier) throw new Error('Missing OAuth code verifier.');
        return slot().verifier;
      },
      async invalidateCredentials(scope) {
        const data = slot();
        if (scope === 'all' || scope === 'tokens') delete data.tokens;
        if (scope === 'all' || scope === 'client') delete data.client;
        if (scope === 'all' || scope === 'verifier') delete data.verifier;
        await persist();
      },
      async redirectToAuthorization(url) {
        if (!manager.interactive.has(name)) throw new UnauthorizedError('Sign-in required. Click Connect to sign in.');
        const pending = manager.waitForCallback(() => slot().state);
        pending.catch(() => {});
        manager.pendingAuth.set(name, pending);
        await manager.openExternal(url.href);
      }
    };
  }

  /** One-shot loopback server that receives the OAuth redirect. */
  waitForCallback(expectedState) {
    return new Promise((resolvePromise, reject) => {
      const server = createServer((request, response) => {
        const url = new URL(request.url, redirectUrl);
        if (url.pathname !== '/callback') { response.writeHead(404).end(); return; }
        const code = url.searchParams.get('code');
        const error = url.searchParams.get('error');
        const valid = code && url.searchParams.get('state') === expectedState();
        response.writeHead(valid ? 200 : 400, { 'content-type': 'text/html; charset=utf-8' })
          .end('<!doctype html><title>Nebula</title><body style="font:16px system-ui;padding:40px">' +
            (valid ? 'Signed in. You can close this tab and return to Nebula.' : 'Sign-in failed. Return to Nebula and try again.') + '</body>');
        clearTimeout(timer);
        server.close();
        if (valid) resolvePromise(code);
        else reject(new Error(error ? 'Authorization was denied: ' + error : 'OAuth callback was invalid.'));
      });
      const timer = setTimeout(() => { server.close(); reject(new Error('Sign-in timed out after 5 minutes.')); }, 300000);
      server.once('error', error => { clearTimeout(timer); reject(new Error('OAuth callback port ' + oauthPort + ' is unavailable: ' + error.message)); });
      server.listen(oauthPort, '127.0.0.1');
    });
  }

  makeTransport(name, server) {
    if (server.type === 'stdio') {
      return new StdioClientTransport({ command: server.command, args: server.args, env: { ...process.env, ...server.env }, cwd: server.cwd, stderr: 'pipe' });
    }
    const options = { authProvider: this.authProvider(name), requestInit: { headers: server.headers } };
    return server.type === 'sse' ? new SSEClientTransport(new URL(server.url), options) : new StreamableHTTPClientTransport(new URL(server.url), options);
  }

  async connect(name, { interactive = true } = {}) {
    const server = this.config[name];
    if (!server) throw new Error('Unknown MCP server: ' + name);
    await this.disconnect(name);
    this.set(name, { status: 'connecting', error: '', tools: [] });
    if (interactive) this.interactive.add(name);
    let stderr = '';
    try {
      let transport = this.makeTransport(name, server);
      let client = new Client(this.clientInfo, { capabilities: {} });
      transport.stderr?.on?.('data', chunk => {
        stderr = (stderr + chunk).slice(-2000);
        try { this.onStderr(name, String(chunk)); } catch { /* a listener never breaks the connection */ }
      });
      try {
        await client.connect(transport);
      } catch (error) {
        const pending = this.pendingAuth.get(name);
        if (!(error instanceof UnauthorizedError) || !pending || server.type === 'stdio') throw error;
        this.set(name, { status: 'authorizing' });
        const code = await pending;
        await transport.finishAuth(code);
        await client.close().catch(() => {});
        transport = this.makeTransport(name, server);
        client = new Client(this.clientInfo, { capabilities: {} });
        await client.connect(transport);
      }
      const tools = [];
      let cursor;
      do {
        const page = await client.listTools(cursor ? { cursor } : undefined);
        tools.push(...page.tools);
        cursor = page.nextCursor;
      } while (cursor && tools.length < 500);
      this.retries?.delete(name);
      // Self-healing: an unexpected close (crash, network drop) reconnects with backoff; manual disconnects do not.
      client.onclose = () => {
        if (this.servers.get(name)?.client !== client) return;
        this.set(name, { status: 'disconnected', client: null, error: 'Connection closed unexpectedly; reconnecting…' });
        this.scheduleReconnect(name);
      };
      this.set(name, {
        client, transport, status: 'connected', error: '',
        tools: tools.filter(tool => !(server.hideTools ?? []).includes(tool.name)).map(tool => {
          let validate = null;
          try { validate = ajv.compile(tool.inputSchema ?? { type: 'object' }); } catch { /* lenient */ }
          return { name: tool.name, qualified: qualifiedName(name, tool.name), description: (tool.description || '').slice(0, 600),
            inputSchema: tool.inputSchema ?? { type: 'object', properties: {} },
            readOnly: tool.annotations?.readOnlyHint === true || (server.readOnlyTools ?? []).includes(tool.name),
            destructive: tool.annotations?.destructiveHint !== false,
            idempotent: tool.annotations?.idempotentHint === true, validate };
        })
      });
    } catch (error) {
      // A server that takes a token (an Authorization header) and refuses it falls through to browser sign-in, which
      // then fails with an OAuth error that means nothing to the user: say the token was refused instead.
      const tokenRefused = Boolean(server.headers?.Authorization || server.headers?.authorization) &&
        (error instanceof UnauthorizedError || /dynamic client registration|unauthori[sz]ed|\b401\b|invalid_token|authentication failed/i.test(String(error?.message)));
      const needsAuth = error instanceof UnauthorizedError && !tokenRefused;
      this.set(name, { status: needsAuth ? 'needs-auth' : 'error', client: null, tokenRefused,
        error: (tokenRefused ? 'The server refused the token. Check that it was copied whole, has not expired and has the access you want Gemma to have, then remove this connection and add it again with a new token.'
          : needsAuth ? 'Sign-in required. Click Connect to sign in.' : error.message + (stderr ? '\n' + this.redactStderr(stderr).trim() : '')).slice(0, 1500) });
      throw error;
    } finally {
      this.interactive.delete(name);
      this.pendingAuth.delete(name);
    }
  }

  scheduleReconnect(name) {
    this.retries ??= new Map();
    const attempt = (this.retries.get(name) || 0) + 1;
    if (attempt > 3) {
      this.set(name, { status: 'error', error: 'Connection closed and 3 reconnect attempts failed. Click Connect to retry.' });
      return;
    }
    this.retries.set(name, attempt);
    const timer = setTimeout(() => {
      const server = this.config[name];
      if (!server || server.disabled || this.servers.get(name)?.client) return;
      this.connect(name, { interactive: false }).catch(() => this.scheduleReconnect(name));
    }, [3000, 15000, 60000][attempt - 1]);
    timer.unref?.();
  }

  async disconnect(name) {
    const entry = this.servers.get(name);
    if (entry?.client) {
      const { client } = entry;
      entry.client = null;
      await client.close().catch(() => {});
    }
    if (entry) this.set(name, { status: 'disconnected', client: null, tools: [] });
  }

  async signOut(name) {
    delete this.secrets.oauth[name];
    await this.store.save(this.secrets);
    await this.disconnect(name);
  }

  async closeAll() {
    await Promise.all([...this.servers.keys()].map(name => this.disconnect(name)));
  }

  /** Tools for the agent: [{ definition, risk, server, run(args, signal) }] */
  agentTools() {
    const result = [];
    for (const [server, entry] of this.servers) {
      if (entry.status !== 'connected' || !entry.client) continue;
      for (const tool of entry.tools) {
        const { $schema, ...parameters } = tool.inputSchema;
        const officeReadBack = server === 'office' && tool.name === 'cancel_task' && entry.tools.some(candidate => candidate.name === 'read_task' && candidate.readOnly);
        result.push({
          server,
          risk: tool.readOnly ? 'read' : 'external',
          connector: { identity: effectArgsHash(this.config[server]), idempotent: tool.idempotent, destructive: tool.destructive },
          ...(officeReadBack ? {
            describeEffect: args => typeof args.id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(args.id) ? { id: args.id } : null,
            recoverEffect: async ({ id }, signal) => {
              try {
                const output = await entry.client.callTool({ name: 'read_task', arguments: { id } }, undefined, { signal, timeout: 5000 });
                if (output.isError) return false;
                const state = output.structuredContent ?? JSON.parse(flattenResult(output).text);
                return state?.id === id && state.status === 'cancelled';
              } catch { return false; }
            }
          } : {}),
          definition: { type: 'function', function: { name: tool.qualified, description: '[' + server + '] ' + tool.description, parameters } },
          run: async (args, signal) => {
            if (tool.validate && !tool.validate(args)) throw new Error('Invalid tool arguments. ' + ajv.errorsText(tool.validate.errors));
            const output = await entry.client.callTool({ name: tool.name, arguments: args }, undefined, { signal, timeout: (this.config[server]?.timeoutSeconds ?? 180) * 1000 });
            const { text, image } = flattenResult(output);
            if (output.isError) throw new Error(text || 'The MCP tool reported an error.');
            return { data: { result: text }, image };
          }
        });
      }
    }
    return result;
  }
}
