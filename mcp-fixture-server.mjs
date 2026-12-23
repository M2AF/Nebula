// Minimal stdio MCP server used by mcp.test.mjs.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const server = new McpServer({ name: 'fixture', version: '1.0.0' });
server.registerTool('add', {
  description: 'Add two integers.',
  inputSchema: { a: z.number().int(), b: z.number().int() },
  annotations: { readOnlyHint: true }
}, async ({ a, b }) => ({ content: [{ type: 'text', text: String(a + b) }] }));
server.registerTool('fail', {
  description: 'Always fails.',
  inputSchema: {}
}, async () => ({ isError: true, content: [{ type: 'text', text: 'fixture failure' }] }));
await server.connect(new StdioServerTransport());
