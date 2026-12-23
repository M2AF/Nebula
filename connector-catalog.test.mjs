import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addConnector, addConnectorByAddress, addNocaConnector, connectorCatalog, removeConnector } from './connector-catalog.mjs';
import { parseMcpConfig } from './mcp.mjs';

const byId = id => connectorCatalog.find(entry => entry.id === id);
const office = JSON.stringify({ mcpServers: { office: { command: 'node', args: ['office-mcp.mjs'], timeoutSeconds: 1800 } } });

test('every remote catalog connector is a valid https MCP server entry', () => {
  for (const entry of connectorCatalog.filter(entry => entry.auth !== 'local')) {
    assert.match(entry.url, /^https:\/\//, entry.id);
    const config = parseMcpConfig(addConnector('', entry, { token: 'github_pat_' + 'x'.repeat(30) }));
    assert.equal(config[entry.id].type, 'http');
  }
});

test('NOCA Lite uses a local MCP process with a fixed sandbox and preserves existing connectors', () => {
  const runtime = { command: 'Nebula.exe', script: 'noca-lite-mcp.mjs', env: { ELECTRON_RUN_AS_NODE: '1' } };
  const config = parseMcpConfig(addNocaConnector(office, { ...runtime, sandbox: ' desktop-vm ' }));
  assert.equal(config.noca_lite.type, 'stdio');
  assert.deepEqual(config.noca_lite.args, [runtime.script]);
  assert.deepEqual(config.noca_lite.env, { ELECTRON_RUN_AS_NODE: '1', NEBULA_NOCA_SANDBOX: 'desktop-vm' });
  assert.deepEqual(config.office, parseMcpConfig(office).office);
  assert.throws(() => addNocaConnector('', { ...runtime, sandbox: '--force' }), /sandbox name/);
});

test('adding a browser connector keeps the other connectors as they were', () => {
  const text = addConnector(office, byId('canva'));
  const servers = JSON.parse(text).mcpServers;
  assert.deepEqual(servers.office, JSON.parse(office).mcpServers.office);
  assert.deepEqual(servers.canva, { url: 'https://mcp.canva.com/mcp' });
  assert.ok(JSON.parse(addConnector('{"notion": {"url": "https://mcp.notion.com/mcp"}}', byId('canva'))).mcpServers.notion, 'the bare format is read too');
});

test('GitHub takes a token, sent as a bearer header', () => {
  const servers = JSON.parse(addConnector(office, byId('github'), { token: '  github_pat_ABC123def456ghi789jkl0  ' })).mcpServers;
  assert.deepEqual(servers.github.headers, { Authorization: 'Bearer github_pat_ABC123def456ghi789jkl0' });
  assert.throws(() => addConnector(office, byId('github'), { token: '' }), /Paste the whole GitHub token/);
  assert.throws(() => addConnector(office, byId('github'), { token: 'bad token with spaces and more text' }), /Paste the whole/);
});

test('a server added by address gets a short name and never replaces another one', () => {
  const first = addConnectorByAddress(office, 'https://mcp.example.com/mcp');
  assert.equal(first.name, 'example');
  const second = addConnectorByAddress(first.text, 'https://example.org/other/mcp');
  assert.equal(second.name, 'example-2');
  assert.equal(addConnectorByAddress(second.text, 'https://mcp.example.com/mcp').name, 'example', 'the same address again is the same entry');
  assert.throws(() => addConnectorByAddress(office, 'mcp.example.com'), /full address/);
  assert.throws(() => addConnectorByAddress(office, 'http://example.com/mcp'), /https/);
});

test('removing a connector leaves the rest', () => {
  const text = removeConnector(addConnector(office, byId('notion')), 'notion');
  assert.deepEqual(Object.keys(JSON.parse(text).mcpServers), ['office']);
});
