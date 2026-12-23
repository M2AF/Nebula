// Serves the Margin Photoshoot editor (native/margin-photoshoot in the add-on or source tree) on its own origin.
// Files are read once at startup into an allowlist; nothing outside that folder or of another type is served.
import {readFile, readdir, lstat} from 'node:fs/promises';
import {join, extname, relative, sep} from 'node:path';

export const photoshootOrigin = 'nebula-photoshoot://app';
export const photoshootFolder = 'native/margin-photoshoot';
const types = {'.html': 'text/html;charset=utf-8', '.js': 'text/javascript;charset=utf-8', '.css': 'text/css;charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2'};
export const photoshootCsp = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; worker-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";

export async function photoshootAssets(root) {
  const base = join(root, photoshootFolder), assets = new Map();
  async function walk(dir) {
    for (const entry of (await readdir(dir, {withFileTypes: true})).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(dir, entry.name), info = await lstat(path);
      if (info.isSymbolicLink()) continue;
      if (info.isDirectory()) { await walk(path); continue; }
      const type = types[extname(entry.name).toLowerCase()];
      if (!info.isFile() || !type) continue;
      assets.set(photoshootOrigin + '/' + relative(base, path).split(sep).join('/'), [await readFile(path), type]);
    }
  }
  await walk(base);
  if (!assets.has(photoshootOrigin + '/index.html')) throw Error('Margin Photoshoot is incomplete. Install it again from Settings → Add-ons.');
  return assets;
}

export async function installPhotoshootProtocol(protocol, {root}) {
  const assets = await photoshootAssets(root);
  protocol.handle('nebula-photoshoot', request => {
    const url = request.url.split(/[?#]/)[0], asset = assets.get(url === photoshootOrigin || url === photoshootOrigin + '/' ? photoshootOrigin + '/index.html' : url);
    return new Response(asset?.[0] || 'Not found', {status: asset ? 200 : 404, headers: {'Content-Type': asset?.[1] || 'text/plain', 'Content-Security-Policy': photoshootCsp, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store'}});
  });
}
