import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, readFile, rm, writeFile, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { restoreCheckpoints, runWorkspace } from './workspace-tools.mjs';

test('workspace tools list and read files without accepting an escaping path', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'gemma-file-scope-'));
  const file = join(folder, 'notes.txt');
  try {
    await writeFile(file, 'first\nsecond');
    const listing = await runWorkspace(folder, 'workspace_list', { path: '.' });
    assert.deepEqual(listing.data.entries, [{ name: 'notes.txt', type: 'file' }]);
    const result = await runWorkspace(folder, 'workspace_read', { path: 'notes.txt', line: 2 });
    assert.equal(result.data.text, 'second');
    await assert.rejects(runWorkspace(folder, 'workspace_read', { path: '../outside', line: 1 }), /outside the workspace/);
    await assert.rejects(runWorkspace(folder, 'workspace_read', { path: file, line: 1 }), /relative to the workspace: "notes\.txt"/);
  } finally {
    await unlink(file);
    await rmdir(folder);
  }
});

test('workspace_glob finds matching files and respects .gitignore', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'gemma-glob-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await mkdir(join(folder, 'src'), { recursive: true });
  await mkdir(join(folder, 'ignored'), { recursive: true });
  await writeFile(join(folder, '.gitignore'), 'ignored/\n*.log\n');
  await writeFile(join(folder, 'index.mjs'), 'export const a = 1;\n');
  await writeFile(join(folder, 'src/util.mjs'), 'export const b = 2;\n');
  await writeFile(join(folder, 'src/util.test.mjs'), 'export const t = 3;\n');
  await writeFile(join(folder, 'ignored/secret.mjs'), 'export const s = 4;\n');
  await writeFile(join(folder, 'debug.log'), 'log\n');

  const allMjs = await runWorkspace(folder, 'workspace_glob', { pattern: '**/*.mjs' });
  assert.deepEqual(allMjs.data.files, ['index.mjs', 'src/util.mjs', 'src/util.test.mjs']);
  const testsOnly = await runWorkspace(folder, 'workspace_glob', { pattern: '*.test.mjs' });
  assert.deepEqual(testsOnly.data.files, ['src/util.test.mjs']);
  const inSrc = await runWorkspace(folder, 'workspace_glob', { path: 'src', pattern: '*.mjs' });
  assert.deepEqual(inSrc.data.files, ['src/util.mjs', 'src/util.test.mjs']);
});

test('workspace_patch applies edits atomically and reports post-edit syntax errors', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'gemma-patch-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await writeFile(join(folder, 'app.mjs'), 'const a = 1;\nconst b = 2;\nexport { a, b };\n');

  // If the second edit fails, nothing is written.
  await assert.rejects(runWorkspace(folder, 'workspace_patch', {
    path: 'app.mjs',
    edits: [
      { old_text: 'const a = 1;', new_text: 'const a = 10;' },
      { old_text: 'nonexistent', new_text: 'x' }
    ]
  }), /Edit #2/);
  assert.match(await readFile(join(folder, 'app.mjs'), 'utf8'), /const a = 1;/);

  // Valid multi-edit succeeds cleanly with no syntaxError.
  const ok = await runWorkspace(folder, 'workspace_patch', {
    path: 'app.mjs',
    edits: [
      { old_text: 'const a = 1;', new_text: 'const a = 10;' },
      { old_text: 'const b = 2;', new_text: 'const b = 20;' }
    ]
  });
  assert.equal(ok.data.replacements, 2);
  assert.equal(ok.data.syntaxError, undefined);

  // Broken JS syntax is surfaced immediately in the tool result.
  const brokenJs = await runWorkspace(folder, 'workspace_edit', {
    path: 'app.mjs',
    old_text: 'export { a, b };',
    new_text: 'export { a, b ;'
  });
  assert.ok(brokenJs.data.syntaxError, 'expected syntaxError for invalid JS');

  // Broken JSON syntax is surfaced immediately in the tool result.
  const brokenJson = await runWorkspace(folder, 'workspace_write', {
    path: 'config.json',
    content: '{ "bad": }'
  });
  assert.ok(brokenJson.data.syntaxError, 'expected syntaxError for invalid JSON');
});

test('workspace_delete and workspace_rename stay inside workspace and undo via checkpoints', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'gemma-del-ren-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await writeFile(join(folder, 'old.txt'), 'hello');
  await writeFile(join(folder, 'remove.txt'), 'bye');

  const checkpoints = [];
  const beforeWrite = (path, before) => checkpoints.push({ path, before });

  await runWorkspace(folder, 'workspace_rename', { from: 'old.txt', to: 'nested/new.txt' }, { beforeWrite });
  assert.equal(await readFile(join(folder, 'nested/new.txt'), 'utf8'), 'hello');
  await assert.rejects(readFile(join(folder, 'old.txt')));

  await runWorkspace(folder, 'workspace_delete', { path: 'remove.txt' }, { beforeWrite });
  await assert.rejects(readFile(join(folder, 'remove.txt')));

  // Refuse overwriting an existing file or escaping workspace.
  await assert.rejects(runWorkspace(folder, 'workspace_rename', { from: 'nested/new.txt', to: 'nested/new.txt' }), /already exists/);
  await assert.rejects(runWorkspace(folder, 'workspace_delete', { path: '../escape.txt' }), /outside/);

  // Undo restores both the deleted and renamed files.
  await restoreCheckpoints(checkpoints, path => rm(path, { force: true }));
  assert.equal(await readFile(join(folder, 'old.txt'), 'utf8'), 'hello');
  assert.equal(await readFile(join(folder, 'remove.txt'), 'utf8'), 'bye');
  await assert.rejects(readFile(join(folder, 'nested/new.txt')));
});



test('a write outside the workspace is refused with what to do instead', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'gemma-outside-'));
  const elsewhere = await mkdtemp(join(tmpdir(), 'gemma-elsewhere-'));
  t.after(() => Promise.all([rm(folder, { recursive: true, force: true }), rm(elsewhere, { recursive: true, force: true })]));
  const refused = await runWorkspace(folder, 'workspace_write', { path: join(elsewhere, 'report.md'), content: 'x' }).catch(error => error);
  assert.match(refused.message, /outside the workspace/);
  assert.match(refused.message, /Choose folder/);
  assert.match(refused.message, /do not use shell_run/);
  await assert.rejects(readFile(join(elsewhere, 'report.md')));
});

test('checkSyntax passes ELECTRON_RUN_AS_NODE=1 and reports timeouts instead of silent null', async () => {
  const { checkSyntax } = await import('./workspace-tools.mjs');
  let capturedEnv = null;
  const clean = await checkSyntax('sample.mjs', 'export const x = 1;', {
    exec: async (_bin, _args, opts) => { capturedEnv = opts.env; }
  });
  assert.equal(clean, null);
  assert.equal(capturedEnv?.ELECTRON_RUN_AS_NODE, '1');

  const timedOut = await checkSyntax('sample.mjs', 'export const x = ;', {
    exec: async () => { const err = new Error('killed'); err.killed = true; throw err; }
  });
  assert.match(timedOut, /timed out/i);
});
