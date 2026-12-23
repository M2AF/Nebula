import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  buildSaveDialogFilters, createCodeFile, createCodeFolder, detectLanguage,
  languageLabel, listCodeDirectory, readCodeFile, readCodeFileAtAbsolutePath,
  relativePathIfInsideRoot, renameCodeEntry, resolveCodeEntryForDelete,
  saveCodeFile, saveCodeFileAtAbsolutePath, searchCodeFiles
} from './code-explorer.mjs';
import { SELECTABLE_LANGUAGES, suggestedFilenameForLanguage } from './code-languages.mjs';
import { highlightLines } from './code-highlight.mjs';

test('code-explorer lists directories first, detects languages, reads, searches, and saves safely', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nebula-code-'));
  try {
    await mkdir(join(root, 'src'));
    await mkdir(join(root, 'node_modules'));
    await writeFile(join(root, 'src', 'app.mjs'), 'export function greet(name) {\n  return `Hello ${name}`;\n}\n', 'utf8');
    await writeFile(join(root, 'README.md'), '# Sample\n', 'utf8');
    await writeFile(join(root, 'binary.dat'), Buffer.from([0x89, 0x50, 0x4e, 0x00, 0x0d, 0x0a]));
    await writeFile(join(root, 'node_modules', 'dep.js'), 'module.exports = 1;\n', 'utf8');

    const listed = await listCodeDirectory(root, '');
    assert.deepEqual(listed.entries.map(e => [e.name, e.kind, e.dimmed]), [
      ['node_modules', 'dir', true],
      ['src', 'dir', false],
      ['binary.dat', 'file', false],
      ['README.md', 'file', false]
    ]);

    const sub = await listCodeDirectory(root, 'src');
    assert.equal(sub.entries.length, 1);
    assert.equal(sub.entries[0].path, 'src/app.mjs');
    assert.equal(sub.entries[0].language, 'javascript');

    const file = await readCodeFile(root, 'src/app.mjs');
    assert.equal(file.language, 'javascript');
    assert.equal(file.languageLabel, 'JavaScript');
    assert.equal(file.binary, false);
    assert.equal(file.tooLarge, false);
    assert.equal(file.lineCount, 4);
    assert.match(file.content, /export function greet/);

    const bin = await readCodeFile(root, 'binary.dat');
    assert.equal(bin.binary, true);
    assert.equal(bin.content, '');

    // Search skips dimmed vendor folders like node_modules
    const found = await searchCodeFiles(root, 'app');
    assert.deepEqual(found.results.map(r => r.path), ['src/app.mjs']);
    const ignored = await searchCodeFiles(root, 'dep.js');
    assert.deepEqual(ignored.results, []);

    // Path traversal refused
    await assert.rejects(listCodeDirectory(root, '../'), /inside the project folder/i);
    await assert.rejects(readCodeFile(root, '../../package.json'), /inside the project folder/i);

    // Save with mtime check and conflict rejection
    const saved = await saveCodeFile(root, {
      path: 'src/app.mjs',
      content: 'export function greet(name) {\n  return `Hi ${name}`;\n}\n',
      expectedMtimeMs: file.mtimeMs,
      eol: 'LF'
    });
    assert.equal(await readFile(join(root, 'src', 'app.mjs'), 'utf8'), 'export function greet(name) {\n  return `Hi ${name}`;\n}\n');
    await assert.rejects(saveCodeFile(root, {
      path: 'src/app.mjs',
      content: 'stale',
      expectedMtimeMs: saved.mtimeMs - 5000
    }), /changed on disk/i);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('code-highlight assigns VS Code token categories for JS, Python, CSS, HTML, and JSON', () => {
  assert.equal(detectLanguage('addons.mjs'), 'javascript');
  assert.equal(detectLanguage('Dockerfile'), 'shell');
  assert.equal(detectLanguage('.env.local'), 'ini');

  const jsLines = highlightLines('import { readFile } from "node:fs";\n// note\nexport async function run(x) { return new Map(); }', 'javascript');
  assert.equal(jsLines.length, 3);
  assert.ok(jsLines[0].some(t => t.type === 'control' && t.text === 'import'));
  assert.ok(jsLines[0].some(t => t.type === 'string' && t.text === '"node:fs"'));
  assert.ok(jsLines[1].some(t => t.type === 'comment' && t.text === '// note'));
  assert.ok(jsLines[2].some(t => t.type === 'keyword' && t.text === 'function'));
  assert.ok(jsLines[2].some(t => t.type === 'fn' && t.text === 'run'));
  assert.ok(jsLines[2].some(t => t.type === 'type' && t.text === 'Map'));

  const pyLines = highlightLines('def compute(n):\n    # comment\n    return n * 42', 'python');
  assert.ok(pyLines[0].some(t => t.type === 'keyword' && t.text === 'def'));
  assert.ok(pyLines[0].some(t => t.type === 'fn' && t.text === 'compute'));
  assert.ok(pyLines[1].some(t => t.type === 'comment'));
  assert.ok(pyLines[2].some(t => t.type === 'number' && t.text === '42'));

  const jsonLines = highlightLines('{"enabled": true, "count": 3}', 'json');
  assert.ok(jsonLines[0].some(t => t.type === 'prop' && t.text === '"enabled"'));
  assert.ok(jsonLines[0].some(t => t.type === 'const' && t.text === 'true'));
  assert.ok(jsonLines[0].some(t => t.type === 'number' && t.text === '3'));

  const cssLines = highlightLines('.btn { color: #ff00aa; padding: 8px; }', 'css');
  assert.ok(cssLines[0].some(t => t.type === 'tag' && t.text === '.btn'));
  assert.ok(cssLines[0].some(t => t.type === 'prop' && t.text === 'color'));
  assert.ok(cssLines[0].some(t => t.type === 'number' && t.text === '8px'));

  const htmlLines = highlightLines('<button id="go">Run</button>', 'html');
  assert.ok(htmlLines[0].some(t => t.type === 'tag' && t.text === 'button'));
  assert.ok(htmlLines[0].some(t => t.type === 'attr' && t.text === 'id'));
  assert.ok(htmlLines[0].some(t => t.type === 'string' && t.text === '"go"'));
});

test('code-explorer creates files/folders, renames, validates names, and supports standalone Save As', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nebula-code-crud-'));
  const outside = await mkdtemp(join(tmpdir(), 'nebula-code-out-'));
  try {
    // Create file in nested folder (auto-creates parent dirs)
    const created = await createCodeFile(root, { path: 'scripts/hello.py', content: 'print("hi")\n', eol: 'LF' });
    assert.equal(created.path, 'scripts/hello.py');
    assert.equal(created.language, 'python');
    assert.equal(created.languageLabel, 'Python');
    assert.equal(await readFile(join(root, 'scripts', 'hello.py'), 'utf8'), 'print("hi")\n');

    // Duplicate file refused unless overwrite: true
    await assert.rejects(createCodeFile(root, { path: 'scripts/hello.py', content: 'x' }), /already exists/i);
    await createCodeFile(root, { path: 'scripts/hello.py', content: 'print("v2")\n', overwrite: true });
    assert.equal(await readFile(join(root, 'scripts', 'hello.py'), 'utf8'), 'print("v2")\n');

    // Invalid names, traversal, absolute paths, and Windows reserved device names rejected
    await assert.rejects(createCodeFile(root, { path: '../escape.txt' }), /inside the project folder/i);
    await assert.rejects(createCodeFile(root, { path: 'C:\\abs.txt' }), /relative/i);
    await assert.rejects(createCodeFile(root, { path: 'bad:name.txt' }), /invalid characters/i);
    await assert.rejects(createCodeFile(root, { path: 'CON.txt' }), /reserved system name/i);
    await assert.rejects(createCodeFile(root, { path: 'trailing.' }), /space or period/i);

    // Create folder
    const folder = await createCodeFolder(root, 'assets/styles');
    assert.equal(folder.path, 'assets/styles');
    await assert.rejects(createCodeFolder(root, 'assets/styles'), /already exists/i);

    // Rename file (changes language detection automatically)
    const renamed = await renameCodeEntry(root, { from: 'scripts/hello.py', to: 'scripts/hello.ts' });
    assert.equal(renamed.to, 'scripts/hello.ts');
    assert.equal(renamed.language, 'typescript');
    await assert.rejects(renameCodeEntry(root, { from: '', to: 'x' }), /choose an item/i);

    // Delete target validation
    const delInfo = await resolveCodeEntryForDelete(root, 'scripts/hello.ts');
    assert.equal(delInfo.rel, 'scripts/hello.ts');
    await assert.rejects(resolveCodeEntryForDelete(root, '.'), /cannot delete the project root/i);

    // CRLF preservation on save
    await saveCodeFile(root, { path: 'scripts/hello.ts', content: 'a\nb\n', eol: 'CRLF', force: true });
    assert.equal(await readFile(join(root, 'scripts', 'hello.ts'), 'utf8'), 'a\r\nb\r\n');

    // Standalone Save As & read outside workspace
    const extTarget = join(outside, 'scratch.rs');
    const savedExt = await saveCodeFileAtAbsolutePath(extTarget, { content: 'fn main() {}\n', eol: 'LF' });
    assert.equal(savedExt.language, 'rust');
    assert.equal(savedExt.name, 'scratch.rs');
    assert.equal(await relativePathIfInsideRoot(root, extTarget), null);
    assert.equal(await relativePathIfInsideRoot(root, join(root, 'scripts', 'hello.ts')), 'scripts/hello.ts');
    const readExt = await readCodeFileAtAbsolutePath(extTarget);
    assert.equal(readExt.content, 'fn main() {}\n');
    assert.equal(readExt.language, 'rust');
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test('code-languages covers VS Code and Notepad++ file types and builds Save As filters', () => {
  assert.ok(SELECTABLE_LANGUAGES.length >= 45, 'Expected comprehensive selectable language catalog');
  assert.equal(detectLanguage('main.cpp'), 'cpp');
  assert.equal(detectLanguage('Program.cs'), 'csharp');
  assert.equal(detectLanguage('script.ps1'), 'powershell');
  assert.equal(detectLanguage('build.bat'), 'batch');
  assert.equal(detectLanguage('infra.tf'), 'hcl');
  assert.equal(detectLanguage('kernel.zig'), 'zig');
  assert.equal(detectLanguage('paper.tex'), 'latex');
  assert.equal(detectLanguage('frag.glsl'), 'shader');
  assert.equal(detectLanguage('Contract.sol'), 'solidity');
  assert.equal(detectLanguage('changes.diff'), 'diff');
  assert.equal(detectLanguage('Makefile'), 'shell');
  assert.equal(detectLanguage('CMakeLists.txt'), 'shell');
  assert.equal(detectLanguage('Gemfile'), 'ruby');
  assert.equal(languageLabel('hcl'), 'Terraform / HCL');

  const pyFilters = buildSaveDialogFilters('python');
  assert.equal(pyFilters[0].name, 'Python');
  assert.ok(pyFilters[0].extensions.includes('py'));
  assert.equal(pyFilters[1].name, 'All Files');
  assert.deepEqual(pyFilters[1].extensions, ['*']);
  assert.ok(pyFilters.length >= 60, 'Expected >= 60 save dialog file type filters');

  const jsxFilters = buildSaveDialogFilters('.jsx');
  assert.equal(jsxFilters[0].name, 'JavaScript JSX');

  assert.equal(suggestedFilenameForLanguage('Untitled-1', 'python', { forceExtension: true }), 'Untitled-1.py');
  assert.equal(suggestedFilenameForLanguage('notes.md', 'python', { forceExtension: false }), 'notes.md');
});
