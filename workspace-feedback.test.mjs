import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink, link } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runWorkspace, planWorkspaceEdit } from './workspace-tools.mjs';

test('missing-path feedback gives exact current names without guessing a write target', async t => {
  const root = await mkdtemp(join(tmpdir(), 'nebula-path-feedback-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'report.txt'), 'keep');
  await writeFile(join(root, '.env'), 'API_KEY=fixture');
  await writeFile(join(root, '.gitignore'), 'hidden.txt\n');
  await writeFile(join(root, 'hidden.txt'), 'ignored');
  for (const name of ['workspace_read', 'workspace_delete']) {
    await assert.rejects(runWorkspace(root, name, { path: '.report.txt', line: 1 }), error => {
      assert.match(error.message, /Do not repeat this path unchanged/);
      assert.match(error.message, /"report.txt"/);
      assert.doesNotMatch(error.message, /hidden.txt|API_KEY|\.env"/);
      return true;
    });
  }
  assert.equal(await readFile(join(root, 'report.txt'), 'utf8'), 'keep');
});

test('missing-path hints cannot enumerate through a junction outside the workspace', async t => {
  const root = await mkdtemp(join(tmpdir(), 'nebula-path-boundary-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = join(root, 'workspace'), outside = join(root, 'outside');
  await Promise.all([mkdir(workspace), mkdir(outside)]);
  await writeFile(join(outside, 'private-name.txt'), 'control');
  try { await symlink(outside, join(workspace, 'link'), process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (error) { if (error.code === 'EPERM') return t.skip('symlink permission unavailable'); throw error; }
  await assert.rejects(runWorkspace(workspace, 'workspace_read', { path: 'link/missing.txt', line: 1 }),
    error => !error.message.includes('private-name.txt'));
});

test('host workspace writes and the pre-approval edit check refuse outside hard links',async t=>{
  const root=await mkdtemp(join(tmpdir(),'nebula-host-hardlink-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const workspace=join(root,'workspace'), outside=join(root,'outside.txt');
  await mkdir(workspace);await writeFile(outside,'keep');
  await link(outside,join(workspace,'alias.txt'));
  await assert.rejects(planWorkspaceEdit(workspace,'workspace_edit',
    {path:'alias.txt',old_text:'keep',new_text:'changed'}),/multiple hard links/);
  await assert.rejects(runWorkspace(workspace,'workspace_write',
    {path:'alias.txt',content:'changed'}),/multiple hard links/);
  assert.equal(await readFile(outside,'utf8'),'keep');
});
