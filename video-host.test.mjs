import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, readFile, readdir, utimes} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {VideoHost, videoFileName, maxConverterBytes} from './video-host.mjs';

async function setup({save, open} = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'video-host-')), files = join(dir, 'Files'), data = join(dir, 'data');
  const dialogs = {open: open || (async () => ({canceled: true})), save: save || (async () => ({canceled: true}))};
  const converted = [];
  const host = new VideoHost({dialogs, folder: () => files, data, ffmpeg: 'nebula-no-such-ffmpeg-binary',
    convert: async (inputs, target) => { converted.push([inputs[0].name, target]); return [{name: 'render.mp4', base64: Buffer.from('mp4-bytes').toString('base64')}]; }});
  return {dir, files, data, host, converted};
}
const bytes = text => new Uint8Array(Buffer.from(text));

test('file names are safe and carry the right extension', () => {
  assert.equal(videoFileName('My: cut?.fcproj', 'fcproj'), 'My- cut-.fcproj');
  assert.equal(videoFileName('', 'mp4'), 'Untitled.mp4');
  assert.equal(videoFileName('a/b\\c', 'mov'), 'a-b-c.mov');
});

test('media gets a token URL only for supported files, and is remembered for reconnecting', async () => {
  const {dir, host} = await setup();
  const clip = join(dir, 'clip one.mp4'); await writeFile(clip, 'video');
  const issued = await host.issue(clip);
  assert.match(issued.url, /^nebula-video:\/\/app\/media\/[0-9a-f-]{36}\/clip%20one\.mp4$/);
  assert.equal(issued.type, 'video/mp4');
  const token = issued.url.split('/')[4];
  assert.equal(host.mediaFile(token).path, clip);
  assert.equal(host.mediaFile('00000000-0000-0000-0000-000000000000'), null);
  await writeFile(join(dir, 'notes.exe'), 'x');
  await assert.rejects(host.issue(join(dir, 'notes.exe')), /not a video, audio, image or caption file/);
  // A fresh host (a restart) finds the clip by name, and not once its size changed.
  const again = new VideoHost({dialogs: {}, folder: () => dir, data: host.data});
  assert.equal((await again.locateMedia([{name: 'clip one.mp4'}, {name: 'missing.mp4'}])).length, 1);
  await writeFile(clip, 'different video');
  assert.equal((await again.locateMedia([{name: 'clip one.mp4'}])).length, 0);
});

test('project saves go back to their file only while it is unchanged; otherwise the user picks', async () => {
  let dialogCalls = 0, target;
  const {dir, host} = await setup({save: async () => { dialogCalls++; return {filePath: target}; }});
  const path = join(dir, 'Trailer.fcproj'); await writeFile(path, '{"v":1}');
  const opened = await host.readProject(path);
  assert.equal(opened.name, 'Trailer.fcproj');
  const saved = await host.save({name: 'Trailer.fcproj', token: opened.token, project: true, bytes: bytes('{"v":2}')});
  assert.equal(saved.path, path); assert.equal(dialogCalls, 0);
  assert.equal(await readFile(path, 'utf8'), '{"v":2}');
  // Edited outside Nebula: never overwritten silently.
  await writeFile(path, '{"outside":true}'); await utimes(path, new Date(), new Date(Date.now() + 5000));
  target = join(dir, 'Trailer copy');
  const copy = await host.save({name: 'Trailer.fcproj', token: opened.token, project: true, bytes: bytes('{"v":3}')});
  assert.equal(dialogCalls, 1); assert.equal(copy.path, join(dir, 'Trailer copy.fcproj')); assert.ok(copy.token);
  assert.equal(await readFile(path, 'utf8'), '{"outside":true}');
  await assert.rejects(host.save({name: 'x.mp4', project: true, bytes: bytes('x')}), /Invalid save request/);
  await assert.rejects(host.save({name: 'x.fcproj', project: true, bytes: bytes('x'), extra: 1}), /Invalid save request/);
  await assert.rejects(host.readProject(join(dir, 'clip.mp4')), /\.fcproj/);
});

test('agent copies never replace a file', async () => {
  const {files, host} = await setup();
  const a = await host.saveProjectCopy({name: 'Cut', bytes: bytes('1'), folder: files});
  const b = await host.saveProjectCopy({name: 'Cut', bytes: bytes('2'), folder: files});
  assert.notEqual(a.path, b.path);
  assert.deepEqual((await readdir(files)).sort(), ['Cut (2).fcproj', 'Cut.fcproj']);
  const mov = await host.exportCopy({name: 'Cut', bytes: bytes('0123456789abcdefMOV'), folder: files, format: 'mov'});
  assert.match(mov.path, /Cut\.mov$/);
});

test('MP4 without FFmpeg uses the converter and refuses renders it cannot hold', async () => {
  const {files, host, converted} = await setup();
  const out = await host.exportCopy({name: 'Final', bytes: bytes('0123456789abcdef-mjpeg'), folder: files, format: 'mp4'});
  assert.deepEqual(converted, [['render.mov', 'mp4']]);
  assert.equal(await readFile(out.path, 'utf8'), 'mp4-bytes');
  assert.equal(out.encoder, 'converter');
  assert.deepEqual((await readdir(files)).filter(n => n.endsWith('.tmp')), []);
  await assert.rejects(host.transcode(new Uint8Array(maxConverterBytes + 1), join(files, 'big.mp4')), /Install FFmpeg/);
});

test('recovery keeps the last unsaved project and can be cleared', async () => {
  const {dir, host} = await setup();
  assert.equal(await host.recovery(), null);
  const path = join(dir, 'Edit.fcproj'); await writeFile(path, '{}');
  const {token} = await host.readProject(path);
  await host.saveRecovery({name: 'Edit', token, bytes: bytes('{"unsaved":true}')});
  const restored = await host.recovery();
  assert.equal(restored.name, 'Edit.fcproj'); assert.ok(restored.token);
  assert.equal(Buffer.from(restored.bytes).toString(), '{"unsaved":true}');
  await host.clearRecovery();
  assert.equal(await host.recovery(), null);
});
