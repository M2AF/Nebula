import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractJsSymbols, workspaceSymbols } from './code-intel.mjs';

test('extractJsSymbols extracts functions, classes, methods, arrow exports, and TS types with line ranges', () => {
  const src = [
    'export const VERSION = "1.0.0";',
    'export async function loadData(id) {',
    '  return { id };',
    '}',
    'export class Engine {',
    '  async run(task) {',
    '    return task;',
    '  }',
    '}',
    'export interface Config {',
    '  port: number;',
    '}',
    'export const helper = (x) => {',
    '  return x * 2;',
    '};'
  ].join('\n');

  const syms = extractJsSymbols(src);
  const names = syms.map(s => s.name);
  assert.deepEqual(names, ['VERSION', 'loadData', 'Engine', 'Engine.run', 'Config', 'helper']);
  assert.equal(syms[1].startLine, 2);
  assert.equal(syms[1].endLine, 4);
  assert.equal(syms[3].startLine, 6);
  assert.equal(syms[3].endLine, 8);
});

test('workspaceSymbols outlines a folder, supports query filtering, and blocks workspace escape', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'nebula-syms-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'alpha.mjs'), 'export function parseAlpha(x) {\n  return x;\n}\n', 'utf8');
  await writeFile(join(dir, 'beta.mjs'), 'export function parseBeta(y) {\n  return y;\n}\n', 'utf8');

  const all = await workspaceSymbols(dir);
  assert.equal(all.filesScanned, 2);
  assert.match(all.outline, /alpha\.mjs:1-3\s+export function parseAlpha\(x\)/);
  assert.match(all.outline, /beta\.mjs:1-3\s+export function parseBeta\(y\)/);

  const filtered = await workspaceSymbols(dir, { query: 'Beta' });
  assert.equal(filtered.count, 1);
  assert.match(filtered.outline, /parseBeta/);

  await assert.rejects(workspaceSymbols(dir, { path: '../outside' }), /escapes workspace/i);
});
