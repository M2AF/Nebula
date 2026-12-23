// One-click connectors for Settings → Connections. The remote entries are official servers listed in the MCP
// registry. Browser ones were checked on 2026-11-29 to accept sign-in from an app like this one (OAuth discovery and
// dynamic client registration); Slack, Figma, Google Drive, Asana and HubSpot were left out because they only accept
// apps they have approved. GitHub's server takes a personal access token instead.

/** @typedef {{id: string, name: string, about: string, url?: string, auth: 'browser' | 'token' | 'local', tokenUrl?: string, tokenHint?: string}} Connector */

/** @type {readonly Connector[]} */
export const connectorCatalog = Object.freeze([
  { id: 'noca_lite', name: 'NOCA Lite', auth: 'local',
    about: 'Observe and control a VM desktop through a linked NOCA Lite sandbox. Requires a running Lite session.' },
  { id: 'github', name: 'GitHub', about: 'Repositories, issues, pull requests and code search.', url: 'https://api.githubcopilot.com/mcp/', auth: 'token',
    tokenUrl: 'https://github.com/settings/personal-access-tokens/new', tokenHint: 'A fine-grained personal access token. Give it only the repositories and permissions Gemma should use.' },
  { id: 'canva', name: 'Canva', about: 'Search, create, edit and export designs.', url: 'https://mcp.canva.com/mcp', auth: 'browser' },
  { id: 'notion', name: 'Notion', about: 'Search, read and update pages and databases.', url: 'https://mcp.notion.com/mcp', auth: 'browser' },
  { id: 'linear', name: 'Linear', about: 'Issues, projects and cycles.', url: 'https://mcp.linear.app/mcp', auth: 'browser' },
  { id: 'supabase', name: 'Supabase', about: 'Databases, auth and storage in your projects.', url: 'https://mcp.supabase.com/mcp', auth: 'browser' },
  { id: 'vercel', name: 'Vercel', about: 'Projects, deployments and their logs.', url: 'https://mcp.vercel.com/', auth: 'browser' },
  { id: 'cloudflare', name: 'Cloudflare', about: 'Workers, KV, R2 and D1 in your account.', url: 'https://bindings.mcp.cloudflare.com/mcp', auth: 'browser' },
  { id: 'sentry', name: 'Sentry', about: 'Errors and issues in your projects.', url: 'https://mcp.sentry.dev/mcp', auth: 'browser' },
  { id: 'stripe', name: 'Stripe', about: 'Payments data and the Stripe API. Anything that changes data asks you first.', url: 'https://mcp.stripe.com/', auth: 'browser' }
].map(entry => Object.freeze(entry)));

/** The connector settings as { mcpServers: {...} }, whichever of the two accepted shapes the text uses. */
function readServers(configText) {
  const parsed = JSON.parse(String(configText ?? '').trim() || '{}');
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('The connector settings are not a JSON object.');
  return { ...(parsed.mcpServers && typeof parsed.mcpServers === 'object' ? parsed.mcpServers : parsed) };
}

const write = servers => JSON.stringify({ mcpServers: servers }, null, 2);

/**
 * The connector settings with a catalog connector added (or replaced), leaving every other entry as it was.
 * @param {string} configText
 * @param {Connector} connector
 * @param {{token?: string}} [options]
 */
export function addConnector(configText, connector, { token = '' } = {}) {
  if (connector.auth === 'local') throw new Error('Use the local connector setup.');
  const servers = readServers(configText);
  const entry = { url: connector.url };
  if (connector.auth === 'token') {
    const clean = String(token).trim();
    if (!/^[A-Za-z0-9_-]{20,255}$/.test(clean)) throw new Error('Paste the whole ' + connector.name + ' token (letters, numbers, "_" and "-").');
    entry.headers = { Authorization: 'Bearer ' + clean };
  }
  servers[connector.id] = entry;
  return write(servers);
}

/** Configure the bundled NOCA MCP server with an operator-selected sandbox. */
export function addNocaConnector(configText, { sandbox, command, script, env }) {
  const name = typeof sandbox === 'string' ? sandbox.trim() : '';
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/.test(name)) throw new Error('Enter a valid NOCA Lite sandbox name.');
  const servers = readServers(configText);
  servers.noca_lite = { command, args: [script], env: { ...env, NEBULA_NOCA_SANDBOX: name } };
  return write(servers);
}

export function setNocaTarget(configText, windowsFolder) {
  const servers = readServers(configText);
  const current = servers.noca_lite;
  if (!current?.env?.NEBULA_NOCA_SANDBOX || current.disabled) throw new Error('Connect NOCA Lite in Settings → Connections first.');
  const env = { ...current.env };
  if (windowsFolder) env.NEBULA_NOCA_WINDOWS_TARGET = windowsFolder;
  else delete env.NEBULA_NOCA_WINDOWS_TARGET;
  servers.noca_lite = { ...current, env };
  return write(servers);
}

/**
 * The connector settings with a server added by its address alone (a remote MCP server that signs in through the
 * browser). Resolves the name it was saved under, made from the host name.
 * @param {string} configText
 * @param {string} address
 */
export function addConnectorByAddress(configText, address) {
  let url;
  try { url = new URL(String(address).trim()); } catch { throw new Error('Enter the full address, starting with https://'); }
  if (url.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(url.hostname)) throw new Error('Use an https:// address.');
  const servers = readServers(configText);
  const base = url.hostname.replace(/^(?:www|mcp|api)\./, '').split('.')[0].toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 24) || 'connector';
  let name = base;
  for (let index = 2; servers[name] && servers[name].url !== url.href; index++) name = base + '-' + index;
  servers[name] = { url: url.href };
  return { text: write(servers), name };
}

/**
 * The connector settings without the named entry.
 * @param {string} configText
 * @param {string} name
 */
export function removeConnector(configText, name) {
  const servers = readServers(configText);
  delete servers[name];
  return write(servers);
}
