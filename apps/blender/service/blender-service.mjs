#!/usr/bin/env node
// Nebula Blender service: MCP over stdio at the Nebula boundary, the authenticated loopback bridge to
// Blender behind it. Dependency-free so the signed add-on needs no node_modules.
//
//   node blender-service.mjs --data-dir <dir> --blender <blender.exe> [--project-root <dir>]... [--allow-gpu] [--idle-minutes N]
//
// stdout carries only MCP JSON-RPC (one message per line). Logs go to <data-dir>/logs/service.log.
import { appendFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { BridgeError } from './bridge-link.mjs';
import { BlenderService } from './service.mjs';
import { artifactView, validate } from './support.mjs';
import { TOOL_INDEX, listTools } from './tools.mjs';

export const SERVER_INFO = { name: 'nebula-blender', version: '0.1.0' };
const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const MAX_TEXT = 256 * 1024;
const MAX_IMAGE = 6 * 1024 * 1024;

export function parseArgs(argv) {
  const out = { projectRoots: [], allowGpu: false, idleMinutes: 10, test: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], next = () => { if (i + 1 >= argv.length) throw new Error(`${a} needs a value`); return argv[++i]; };
    if (a === '--data-dir') out.dataDir = resolve(next());
    else if (a === '--blender') out.blender = next();
    else if (a === '--project-root') out.projectRoots.push(resolve(next()));
    else if (a === '--allow-gpu') out.allowGpu = true;
    else if (a === '--idle-minutes') out.idleMinutes = Number(next());
    else if (a === '--test-operations') out.test = true;
    else throw new Error(`Unknown argument ${a}`);
  }
  if (!out.dataDir) throw new Error('--data-dir is required');
  if (!out.blender) throw new Error('--blender is required');
  if (!(out.idleMinutes >= 0)) throw new Error('--idle-minutes must be >= 0');
  return out;
}

/** Map a tool call to the service. Returns {payload, image?: artifact handle}. */
export async function callTool(svc, name, args) {
  const tool = TOOL_INDEX.get(name);
  if (!tool) throw new BridgeError('UNKNOWN_TOOL', `Unknown tool ${name}.`);
  const problem = validate(tool.inputSchema, args ?? {});
  if (problem) throw new BridgeError('BAD_ARGS', problem);
  const { requestId, ...rest } = args ?? {};
  const run = fn => svc.idempotent(name, requestId, fn);
  switch (name) {
    case 'blender_capabilities': return { payload: { ok: true, result: await svc.capabilities() } };
    case 'blender_session_status': return { payload: { ok: true, result: svc.status() } };
    case 'blender_job_status': { const r = await svc.jobStatus(rest.jobId, rest.waitMs ?? 0); return { payload: { ok: true, result: r.job }, image: r.image }; }
    case 'blender_cached_preview': { const r = svc.cachedPreview(); return { payload: { ok: true, result: r }, image: r.image }; }
    case 'blender_session_start': return { payload: { ok: true, result: await run(() => svc.startSession(rest)) } };
    case 'blender_session_transfer': return { payload: { ok: true, result: await run(() => svc.transfer(rest)) } };
    case 'blender_session_stop': return { payload: { ok: true, result: await run(() => svc.stopSession(rest)) } };
    case 'blender_session_recover': return { payload: { ok: true, result: await run(() => svc.recover(rest)) } };
    case 'blender_checkpoint': return { payload: await run(() => svc.explicitCheckpoint()) };
    case 'blender_render_start': return { payload: await run(() => svc.startJob(rest)) };
    case 'blender_job_cancel': return { payload: { ok: true, result: await run(() => svc.cancelJob(rest.jobId)) } };
    case 'blender_viewport_capture': { const p = await run(() => svc.viewportCapture(rest)); return { payload: p, image: p.image }; }
    default: {
      const mutating = tool.class !== 'read' && !['file.save_copy', 'file.export'].includes(tool.op);
      return { payload: await run(() => svc.sceneOp(tool.op, rest, { mutating, requestId })) };
    }
  }
}

export function toMcpResult(svc, { payload, image }) {
  const content = [];
  const text = JSON.stringify(payload);
  content.push({ type: 'text', text: text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) + '…(truncated; request less with limit/offset)' : text });
  if (image) {
    try {
      const data = svc.artifacts.read(image, MAX_IMAGE);
      content.push({ type: 'image', data: data.toString('base64'), mimeType: 'image/png' });
    } catch (e) {
      content.push({ type: 'text', text: JSON.stringify({ imageOmitted: e.code, artifact: artifactView(svc.artifacts.get(image)) }) });
    }
  }
  return { content, structuredContent: payload, isError: payload.ok === false };
}

export function errorResult(e) {
  const payload = { ok: false, error: { code: e.code || 'INTERNAL', message: String(e.message || e).slice(0, 2000), ...(e.extra || {}) } };
  return { content: [{ type: 'text', text: JSON.stringify(payload) }], structuredContent: payload, isError: true };
}

export function createMcpServer(svc, { write, log = () => {} }) {
  const inflight = new Map();
  const send = msg => write(JSON.stringify(msg) + '\n');
  return async function onLine(line) {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
    const { id, method, params } = msg;
    const reply = result => id !== undefined && send({ jsonrpc: '2.0', id, result });
    const fail = (code, message) => id !== undefined && send({ jsonrpc: '2.0', id, error: { code, message } });
    try {
      if (method === 'initialize') {
        const asked = params?.protocolVersion;
        return reply({ protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0], capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO,
          instructions: 'Blender control. Start with blender_capabilities and blender_session_start, inspect with blender_scene_info, edit with structured tools, verify with blender_render_start kind contact_sheet + blender_job_status, and save with blender_save. Rotations are degrees. On STALE_REVISION, inspect again.' });
      }
      if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
        if (method === 'notifications/cancelled') inflight.get(params?.requestId)?.abort();
        return;
      }
      if (method === 'ping') return reply({});
      if (method === 'tools/list') return reply({ tools: listTools() });
      if (method === 'tools/call') {
        const ac = new AbortController(); inflight.set(id, ac);
        try {
          const started = Date.now();
          const out = await callTool(svc, params?.name, params?.arguments ?? {});
          log(`tool ${params?.name} ${out.payload.ok === false ? out.payload.error?.code : 'ok'} ${Date.now() - started}ms`);
          if (!ac.signal.aborted) reply(toMcpResult(svc, out));
        } catch (e) {
          log(`tool ${params?.name} ${e.code || 'error'}: ${e.message}`);
          if (!ac.signal.aborted) reply(errorResult(e));
        } finally { inflight.delete(id); }
        return;
      }
      if (method?.startsWith('notifications/')) return;
      return fail(-32601, `Method not found: ${method}`);
    } catch (e) {
      return fail(-32603, String(e.message || e));
    }
  };
}

async function main() {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); } catch (e) { process.stderr.write(`nebula-blender: ${e.message}\n`); process.exit(2); }
  mkdirSync(join(opts.dataDir, 'logs'), { recursive: true });
  const logFile = join(opts.dataDir, 'logs', 'service.log');
  const log = line => { try { appendFileSync(logFile, `${new Date().toISOString()} ${line}\n`); } catch { /* logging must not break MCP */ } };
  const svc = new BlenderService({ ...opts, log });
  log(`start pid ${process.pid} blender ${opts.blender} roots ${JSON.stringify(svc.roots)} gpu ${opts.allowGpu}`);
  const onLine = createMcpServer(svc, { write: s => process.stdout.write(s), log });
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', line => { onLine(line).catch(e => log(`dispatch error ${e.stack}`)); });
  let closing = false;
  const shutdown = async why => {
    if (closing) return; closing = true;
    log(`shutdown: ${why}`);
    await svc.close().catch(e => log(`close error ${e.message}`));
    process.exit(0);
  };
  rl.on('close', () => shutdown('stdin closed'));
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => shutdown(sig));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
