// Serves Margin Word (native/margin-word: our page plus the pinned WordCraft web build) on its own origin. The asset
// list is fixed at startup; nothing outside it is served. Files are read when requested (the WordCraft module is about
// 127 MB), not held in memory. Documents never come through here: main sends their bytes to the frame.
import {lstat, readdir, readFile} from 'node:fs/promises';
import {extname, join, relative, sep} from 'node:path';

export const wordOrigin = 'nebula-word://app';
export const wordFolder = 'native/margin-word';
const types = {'.html': 'text/html;charset=utf-8', '.js': 'text/javascript;charset=utf-8', '.css': 'text/css;charset=utf-8', '.png': 'image/png',
  '.wasm': 'application/wasm', '.txt': 'text/plain;charset=utf-8'};
// WordCraft compiles WebAssembly ('wasm-unsafe-eval') and makes pictures from Blob URLs. No network, frames, forms or plugins.
export const wordCsp = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; " +
  "font-src 'self' data:; connect-src 'self' blob: data:; media-src 'self' blob:; worker-src 'self' blob:; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";
const headers = type => ({'Content-Type': type, 'Content-Security-Policy': wordCsp, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Cross-Origin-Resource-Policy': 'same-origin'});

export async function wordAssets(root) {
  const base = join(root, wordFolder), assets = new Map();
  async function walk(dir) {
    for (const entry of (await readdir(dir, {withFileTypes: true})).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(dir, entry.name), info = await lstat(path);
      if (info.isSymbolicLink()) continue;
      if (info.isDirectory()) { await walk(path); continue; }
      const type = types[extname(entry.name).toLowerCase()];
      if (info.isFile() && type) assets.set(wordOrigin + '/' + relative(base, path).split(sep).join('/'), {path, type});
    }
  }
  await walk(base);
  for (const required of ['index.html', 'margin-word.js', 'wordcraft_web.js', 'wordcraft_web_bg.wasm'])
    if (!assets.has(wordOrigin + '/' + required)) throw Error('Margin Word is incomplete. Install it again from Settings → Add-ons.');
  return assets;
}

export async function installWordProtocol(protocol, {root}) {
  const assets = await wordAssets(root);
  protocol.handle('nebula-word', async request => {
    const url = request.url.split(/[?#]/)[0];
    const asset = request.method === 'GET' ? assets.get(url === wordOrigin || url === wordOrigin + '/' ? wordOrigin + '/index.html' : url) : null;
    if (!asset) return new Response('Not found', {status: 404, headers: headers('text/plain')});
    try { return new Response(await readFile(asset.path), {status: 200, headers: headers(asset.type)}); }
    catch { return new Response('Not found', {status: 404, headers: headers('text/plain')}); }
  });
}
