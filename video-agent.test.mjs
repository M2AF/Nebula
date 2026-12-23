import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {videoAgentTools} from './video-agent-tools.mjs';
import {VideoHost} from './video-host.mjs';

async function setup({approve = async () => true, planOnly = false} = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'video-agent-')), chat = join(dir, 'chat'), files = join(dir, 'Files');
  await mkdir(chat, {recursive: true}); await mkdir(files, {recursive: true});
  await writeFile(join(chat, 'a.mp4'), 'video'); await writeFile(join(files, 'cut.fcproj'), '{}'); await writeFile(join(chat, 'readme.txt'), 'x');
  const calls = [], approvals = [];
  const editor = async (op, args) => {
    calls.push([op, args]);
    if (op === 'render') return {name: 'Sequence 01', bytes: new Uint8Array(Buffer.from('0123456789abcdef-render'))};
    if (op === 'save-project') return {name: 'Demo.fcproj', bytes: new Uint8Array(Buffer.from('{}'))};
    if (op === 'view') return {width: 10, height: 5, bytes: new Uint8Array([1, 2, 3])};
    return {ok: op};
  };
  const host = new VideoHost({dialogs: {}, folder: () => files, data: join(dir, 'data'), ffmpeg: 'nebula-no-such-ffmpeg-binary',
    convert: async () => [{name: 'render.mp4', base64: Buffer.from('mp4').toString('base64')}]});
  const tools = videoAgentTools({editor, host, folder: chat, filesRoot: files, planOnly, approve: async request => { approvals.push(request.title); return approve(request); }});
  const run = (name, args) => tools.find(t => t.definition.function.name === name).run(args);
  return {dir, chat, files, calls, approvals, tools, run};
}

test('plan mode offers only the looking tools', async () => {
  const {tools} = await setup({planOnly: true});
  assert.deepEqual(tools.map(t => t.definition.function.name), ['video_state', 'video_commands', 'video_view', 'video_files']);
});

test('files list media and projects; import and open only allowed files', async () => {
  const {run, calls} = await setup();
  const {data} = await run('video_files', {});
  assert.deepEqual(data.files.map(f => f.file + ':' + f.kind).sort(), ['a.mp4:media', 'cut.fcproj:project']);
  await run('video_import', {paths: ['a.mp4']});
  assert.equal(calls.at(-1)[0], 'import');
  assert.match(calls.at(-1)[1].files[0].url, /^nebula-video:\/\/app\/media\//);
  await assert.rejects(run('video_import', {paths: ['readme.txt']}), /Choose a video/);
  await assert.rejects(run('video_import', {paths: ['../../outside.mp4']}), /not found|outside/);
  await run('video_open', {path: 'cut.fcproj'});
  assert.equal(calls.at(-1)[0], 'open-project'); assert.ok(calls.at(-1)[1].token);
});

test('commands run as given; file commands point at their tools; discarding work asks', async () => {
  const {run, calls, approvals} = await setup();
  await run('video_command', {command: 'timeline.razor', params: {}});
  assert.deepEqual(calls.at(-1), ['run', {command: 'timeline.razor', params: {}}]);
  await assert.rejects(run('video_command', {command: 'file.exportMedia'}), /Use video_export/);
  await assert.rejects(run('video_command', {command: 'ui.click'}), /UI commands/);
  await run('video_command', {command: 'file.closeProject'});
  await run('video_command', {command: 'prefs.set', params: {}});
  assert.equal(approvals.length, 2);
  const declined = await setup({approve: async () => false});
  await assert.rejects(declined.run('video_command', {command: 'history.clear'}), /declined/);
  assert.equal(declined.calls.length, 0);
});

test('save and export make new files in the Files or chat folder', async () => {
  const {run, files, chat} = await setup();
  assert.equal((await run('video_save', {})).data.saved, 'Demo.fcproj');
  assert.equal((await run('video_save', {})).data.saved, 'Demo (2).fcproj');
  const out = await run('video_export', {folder: 'chat'});
  assert.equal(out.data.saved, 'Sequence 01.mp4'); assert.equal(out.data.encoder, 'converter');
  assert.ok((await readdir(chat)).includes('Sequence 01.mp4'));
  assert.ok((await readdir(files)).includes('Demo.fcproj'));
  const view = await run('video_view', {});
  assert.deepEqual([...view.image], [1, 2, 3]);
});
