// Serves Margin Videoshoot (native/margin-video: our page plus the pinned FilmCraft web build) on its own origin, and the
// media files main has issued a token for. The asset list is fixed at startup; nothing outside it is served. Files are
// read when requested (the FilmCraft module is about 70 MB), not held in memory.
import {lstat, readdir, readFile} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {Readable} from 'node:stream';
import {extname, join, relative, sep} from 'node:path';

export const videoOrigin = 'nebula-video://app';
export const videoFolder = 'native/margin-video';
const types = {'.html': 'text/html;charset=utf-8', '.js': 'text/javascript;charset=utf-8', '.css': 'text/css;charset=utf-8', '.png': 'image/png',
  '.wasm': 'application/wasm', '.txt': 'text/plain;charset=utf-8'};
// FilmCraft compiles WebAssembly ('wasm-unsafe-eval'), loads its audio worklet from this origin, and reads media through
// fetch() and Blob URLs. No network, frames, forms or plugins.
export const videoCsp = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; " +
  "font-src 'self' data:; connect-src 'self' blob: data:; media-src 'self' blob:; worker-src 'self' blob:; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";
const headers = type => ({'Content-Type': type, 'Content-Security-Policy': videoCsp, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Cross-Origin-Resource-Policy': 'same-origin'});

export async function videoAssets(root) {
  const base = join(root, videoFolder), assets = new Map();
  async function walk(dir) {
    for (const entry of (await readdir(dir, {withFileTypes: true})).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(dir, entry.name), info = await lstat(path);
      if (info.isSymbolicLink()) continue;
      if (info.isDirectory()) { await walk(path); continue; }
      const type = types[extname(entry.name).toLowerCase()];
      if (info.isFile() && type) assets.set(videoOrigin + '/' + relative(base, path).split(sep).join('/'), {path, type});
    }
  }
  await walk(base);
  for (const required of ['index.html', 'margin-video.js', 'filmcraft_web.js', 'filmcraft_web_bg.wasm', 'audio-worklet.js'])
    if (!assets.has(videoOrigin + '/' + required)) throw Error('Margin Videoshoot is incomplete. Install it again from Settings → Add-ons.');
  return assets;
}

/** `media(token)` returns {path, size, type} for a file main issued to the editor, or null. */
export async function installVideoProtocol(protocol, {root, media}) {
  const assets = await videoAssets(root);
  protocol.handle('nebula-video', async request => {
    const url = request.url.split(/[?#]/)[0];
    const token = /^nebula-video:\/\/app\/media\/([0-9a-f-]{36})(?:\/[^/]*)?$/.exec(url)?.[1];
    if (token) {
      const file = media(token);
      if (!file || request.method !== 'GET') return new Response('Not found', {status: 404, headers: headers('text/plain')});
      try {
        const info = await lstat(file.path);
        if (!info.isFile() || info.size !== file.size) return new Response('This file changed or moved. Import it again.', {status: 409, headers: headers('text/plain')});
        return new Response(Readable.toWeb(createReadStream(file.path)), {status: 200, headers: {...headers(file.type || 'application/octet-stream'), 'Content-Length': String(info.size)}});
      } catch { return new Response('Not found', {status: 404, headers: headers('text/plain')}); }
    }
    const asset = assets.get(url === videoOrigin || url === videoOrigin + '/' ? videoOrigin + '/index.html' : url);
    if (!asset) return new Response('Not found', {status: 404, headers: headers('text/plain')});
    try { return new Response(await readFile(asset.path), {status: 200, headers: headers(asset.type)}); }
    catch { return new Response('Not found', {status: 404, headers: headers('text/plain')}); }
  });
}
