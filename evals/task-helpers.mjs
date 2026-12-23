// Shared helpers for eval task files.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

export const run = promisify(execFile);

// Execute generated modules only in the supplied sandbox, then judge their data
// on the trusted host. An early process.exit(0) with no result cannot pass.
export async function sandboxModuleResult(runNode, code) {
  const {stdout}=await runNode(['--input-type=module','-e',code]);
  return JSON.parse(String(stdout).trim().split(/\r?\n/).at(-1));
}

export async function write(folder, files) {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(folder, path, '..'), { recursive: true });
    await writeFile(join(folder, path), content);
  }
}

/** Lines of a text file with Windows line endings normalized, so checks don't fail on CRLF rewrites. */
export const linesOf = text => String(text).replace(/\r\n/g, '\n').split('\n');

/** Small deterministic pseudo-random generator so generated fixtures are identical on every run. */
export function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}
