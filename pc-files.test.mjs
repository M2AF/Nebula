// Unit tests for the PC-wide file tools: find, search, read and list, and the secret protections around them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { globToRegExp, isProtected, isSecretContent, pcFileTools, pcFind, pcList, pcRead, pcSearch, redact } from './pc-files.mjs';

async function pc(t) {
  const home = await mkdtemp(join(tmpdir(), 'pc-files-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const put = async (path, text = '') => {
    await mkdir(join(home, path, '..'), { recursive: true });
    await writeFile(join(home, path), text);
  };
  await put('Documents/Gemma Harness/package.json', JSON.stringify({ name: 'gemma-harness' }));
  await mkdir(join(home, 'Documents/Gemma Harness/.git'), { recursive: true });
  await put('Documents/Gemma Harness/.gitignore', 'dist/\n*.log\n/secret-notes.txt\n');
  await put('Documents/Gemma Harness/agent.mjs', 'import x from "y";\nexport async function runAgent() {\n  return compact(messages);\n}\n');
  await put('Documents/Gemma Harness/src/tools.js', 'export function compact() {}\n// TODO compact faster\n');
  await put('Documents/Gemma Harness/src/old.ts', 'const COMPACT = 1;\n');
  await put('Documents/Gemma Harness/dist/bundle.js', 'compact compact compact\n');
  await put('Documents/Gemma Harness/debug.log', 'compact\n');
  await put('Documents/Gemma Harness/secret-notes.txt', 'compact\n');
  await put('Documents/Gemma Harness/node_modules/lib/index.js', 'compact\n');
  await put('Documents/Gemma Harness/.env', 'API_KEY=compact\n');
  await put('Documents/Gemma Harness/logo.bin', Buffer.from([0, 1, 2, 99, 111, 109, 112, 97, 99, 116]).toString('latin1'));
  await put('Documents/Gemma Harness/config.json', '{ "api_key": "abcdefghijklmnop123", "name": "compact" }\n');
  await put('Documents/service-account.json', '{ "type": "service_account", "private_key": "-----BEGIN PRIVATE KEY-----\\nMIIE" }');
  await put('Desktop/old/gemma-harness-backup/readme.md', 'backup');
  await put('Downloads/Tax Return 2025.pdf', 'pdf');
  await put('.ssh/id_ed25519', 'key');
  const long = Array.from({ length: 1000 }, (_, index) => 'line ' + (index + 1)).join('\n');
  await put('Documents/long.txt', long);
  const old = new Date('2020-01-01');
  await utimes(join(home, 'Downloads/Tax Return 2025.pdf'), old, old);
  return { home, roots: [{ path: home, depth: 7 }] };
}

test('globs work like a shell: *, **, ?, {a,b} and [..], case-insensitive', () => {
  assert.ok(globToRegExp('**/*.mjs').test('a/b/c.mjs'));
  assert.ok(globToRegExp('**/*.mjs').test('c.mjs'));
  assert.ok(!globToRegExp('*.mjs').test('a/c.mjs'));
  assert.ok(globToRegExp('src/**/*.{js,ts}').test('src/x/y.TS'));
  assert.ok(globToRegExp('report?.pdf').test('report1.pdf'));
  assert.ok(globToRegExp('file[0-9].txt').test('file7.txt'));
  assert.ok(!globToRegExp('file[!0-9].txt').test('file7.txt'));
});

test('pc_find: plain words find names anywhere, projects first; globs find files below a root, newest first', async t => {
  const { home, roots } = await pc(t);
  const byName = await pcFind({ pattern: 'gemma harness' }, { roots, home });
  assert.equal(byName.matches[0].path, join(home, 'Documents', 'Gemma Harness'));
  assert.equal(byName.matches[0].project, 'gemma-harness');
  assert.ok(byName.matches.some(match => match.path.endsWith('gemma-harness-backup')));
  const folders = await pcFind({ pattern: 'gemma', type: 'folder' }, { roots, home });
  assert.ok(folders.matches.every(match => match.type === 'folder'));
  const scripts = await pcFind({ pattern: '**/*.{js,mjs,ts}', root: join(home, 'Documents', 'Gemma Harness') }, { home });
  assert.deepEqual(scripts.matches.map(match => match.path.slice(home.length + 1).replace(/\\/g, '/')).sort(),
    ['Documents/Gemma Harness/agent.mjs', 'Documents/Gemma Harness/src/old.ts', 'Documents/Gemma Harness/src/tools.js'], 'dist, node_modules and .gitignore are skipped');
  const tax = await pcFind({ pattern: 'tax return' }, { roots, home });
  assert.equal(tax.matches[0].type, 'file');
  assert.equal((await pcFind({ pattern: 'tax return', modified_within_days: 30 }, { roots, home })).matches.length, 0, 'old files drop out');
  assert.equal((await pcFind({ pattern: 'id_ed25519' }, { roots, home })).matches.length, 0, 'protected files are never listed');
});

test('pc_search: content with line numbers and context, files and counts, glob filter, case, and skipped files', async t => {
  const { home } = await pc(t);
  const project = join(home, 'Documents', 'Gemma Harness');
  const content = await pcSearch({ pattern: 'compact', path: project }, { home });
  const files = content.results.map(result => result.file.slice(project.length + 1).replace(/\\/g, '/')).sort();
  assert.deepEqual(files, ['agent.mjs', 'config.json', 'src/old.ts', 'src/tools.js'], 'skips dist, logs, .gitignore\'d, node_modules, .env and binary files');
  const agent = content.results.find(result => result.file.endsWith('agent.mjs'));
  assert.deepEqual(agent.lines, ['3:   return compact(messages);']);
  const withContext = await pcSearch({ pattern: 'return compact', path: project, context: 1 }, { home });
  assert.deepEqual(withContext.results[0].lines, ['2- export async function runAgent() {', '3:   return compact(messages);', '4- }']);
  const cased = await pcSearch({ pattern: 'COMPACT', path: project, case_sensitive: true, output: 'files' }, { home });
  assert.deepEqual(cased.results.map(file => file.endsWith('old.ts')), [true]);
  const counted = await pcSearch({ pattern: 'compact', path: project, glob: '*.js', output: 'count' }, { home });
  assert.deepEqual(counted.results.map(result => result.matches), [2]);
  const config = content.results.find(result => result.file.endsWith('config.json'));
  assert.match(config.lines[0], /"api_key": "\[redacted\]/, 'secrets in matching lines are blanked out');
  await assert.rejects(pcSearch({ pattern: '(', path: project }, { home }), /Invalid regular expression/);
  await assert.rejects(pcSearch({ pattern: 'x', path: join(home, '.ssh') }, { home }), /protected/);
  const all = await pcSearch({ pattern: 'private', path: join(home, 'Documents') }, { home });
  assert.equal(all.results.length, 0);
  assert.match(all.protectedFiles, /1 files holding keys/);
});

test('pc_read: numbered lines in pieces, images, and refusals for secrets, binaries and missing files', async t => {
  const { home } = await pc(t);
  const first = await pcRead({ path: join(home, 'Documents', 'long.txt'), limit: 3 }, { home });
  assert.equal(first.data.text, '1\tline 1\n2\tline 2\n3\tline 3');
  assert.equal(first.data.nextLine, 4);
  const later = await pcRead({ path: '~/Documents/long.txt', line: 999 }, { home });
  assert.equal(later.data.text, '999\tline 999\n1000\tline 1000');
  assert.equal(later.data.nextLine, null);
  await assert.rejects(pcRead({ path: join(home, 'Documents', 'Gemma Harness', '.env') }, { home }), /protected/);
  await assert.rejects(pcRead({ path: join(home, 'Documents', 'service-account.json') }, { home }), /service-account credentials/);
  await assert.rejects(pcRead({ path: join(home, 'Documents', 'Gemma Harness', 'logo.bin') }, { home }), /binary file/);
  await assert.rejects(pcRead({ path: join(home, 'nope.txt') }, { home }), /Nothing exists.*pc_find/);
  await assert.rejects(pcRead({ path: join(home, 'Documents') }, { home }), /is a folder.*pc_list/);
});

test('pc_list: folders first with sizes, protected entries marked', async t => {
  const { home } = await pc(t);
  const listed = await pcList({ path: join(home, 'Documents', 'Gemma Harness') }, { home });
  assert.equal(listed.entries[0].type, 'folder');
  assert.equal(listed.entries.find(entry => entry.name === '.env').protected, true);
  assert.equal(listed.entries.find(entry => entry.name === 'agent.mjs').size > 0, true);
  assert.equal(listed.parent, join(home, 'Documents'));
});

test('secret paths, secret contents and redaction', () => {
  for (const path of ['C:/Users/me/.env', 'C:/Users/me/app/.env.local', 'C:/x/server.pem', 'C:/Users/me/.ssh/config', 'C:/Users/me/.agent-office/openrouter.key',
    'C:/Users/me/AppData/Local/Google/Chrome/User Data/Default/Cookies', 'C:/p/wallet.dat', 'C:/p/auth-profiles.json', 'C:/p/credentials.json']) {
    assert.equal(isProtected(path), true, path);
  }
  for (const path of ['C:/Users/me/Desktop/Magic Money Wallet/src/wallet.ts', 'C:/p/keyboard.js', 'C:/p/environment.md', 'C:/p/tokenizer.py']) {
    assert.equal(isProtected(path), false, path);
  }
  assert.equal(isSecretContent('-----BEGIN OPENSSH PRIVATE KEY-----\nabc'), true);
  assert.equal(isSecretContent('{"type": "service_account"}'), true);
  assert.equal(isSecretContent('just text about private keys'), false);
  assert.equal(redact('token sk-or-v1-abcdefghijklmnopqrstuvwxyz0123 and ghp_abcdefghijklmnopqrstuvwxyz'), 'token [redacted] and [redacted]');
  assert.equal(redact('password = "hunter2hunter2"'), 'password = "[redacted]"');
});

test('the four tools are read-only and described for the model', () => {
  const tools = pcFileTools();
  assert.deepEqual(tools.map(tool => tool.definition.function.name), ['pc_find', 'pc_search', 'pc_read', 'pc_list']);
  assert.ok(tools.every(tool => tool.risk === 'read'));
});
