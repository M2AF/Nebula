import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {installVideoProtocol, videoAssets, videoCsp} from './video-protocol.mjs';

async function root() {
  const dir = await mkdtemp(join(tmpdir(), 'video-protocol-')), base = join(dir, 'native', 'margin-video');
  await mkdir(join(base, 'snippets', 'x'), {recursive: true});
  for (const name of ['index.html', 'margin-video.js', 'filmcraft_web.js', 'filmcraft_web_bg.wasm', 'audio-worklet.js', 'snippets/x/inline0.js', 'secret.exe']) await writeFile(join(base, name), name);
  return dir;
}
async function handler(dir, media = () => null) {
  let handle; await installVideoProtocol({handle: (scheme, fn) => { assert.equal(scheme, 'nebula-video'); handle = fn; }}, {root: dir, media});
  return url => handle(new Request(url));
}

test('serves only the editor files, with the right types and policy', async () => {
  const dir = await root(), get = await handler(dir);
  const page = await get('nebula-video://app/');
  assert.equal(page.status, 200); assert.equal(await page.text(), 'index.html');
  assert.equal(page.headers.get('Content-Security-Policy'), videoCsp);
  assert.match(videoCsp, /'wasm-unsafe-eval'/); assert.doesNotMatch(videoCsp, /'unsafe-eval'/);
  assert.equal((await get('nebula-video://app/filmcraft_web_bg.wasm?v=1')).headers.get('Content-Type'), 'application/wasm');
  assert.equal((await get('nebula-video://app/snippets/x/inline0.js')).status, 200);
  assert.equal((await get('nebula-video://app/secret.exe')).status, 404);
  assert.equal((await get('nebula-video://app/../package.json')).status, 404);
});

test('refuses to start without the FilmCraft build', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'video-protocol-')); await mkdir(join(dir, 'native', 'margin-video'), {recursive: true});
  await writeFile(join(dir, 'native', 'margin-video', 'index.html'), 'x');
  await assert.rejects(videoAssets(dir), /incomplete/);
});

test('media is served only for issued tokens and unchanged files', async () => {
  const dir = await root(), clip = join(dir, 'clip.mp4'); await writeFile(clip, 'frames');
  const token = '11111111-2222-3333-4444-555555555555';
  const files = {[token]: {path: clip, size: 6, type: 'video/mp4'}};
  const get = await handler(dir, t => files[t] || null);
  const ok = await get('nebula-video://app/media/' + token + '/clip.mp4');
  assert.equal(ok.status, 200); assert.equal(await ok.text(), 'frames'); assert.equal(ok.headers.get('Content-Type'), 'video/mp4');
  assert.equal((await get('nebula-video://app/media/99999999-2222-3333-4444-555555555555')).status, 404);
  await writeFile(clip, 'changed!');
  assert.equal((await get('nebula-video://app/media/' + token)).status, 409);
});
