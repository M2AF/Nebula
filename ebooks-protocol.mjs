// Serves Margin E-Books (native/margin-ebooks: our reader page plus the vendored foliate-js engine) on its own origin.
// The asset list is fixed at startup; nothing outside it is served. Books never come through here: main sends their
// bytes to the frame, which renders each section from a blob: URL.
import {lstat, readdir, readFile} from 'node:fs/promises';
import {extname, join, relative, sep} from 'node:path';

export const ebooksOrigin = 'nebula-ebooks://app';
export const ebooksFolder = 'native/margin-ebooks';
const types = {'.html': 'text/html;charset=utf-8', '.js': 'text/javascript;charset=utf-8', '.css': 'text/css;charset=utf-8', '.png': 'image/png',
  '.json': 'application/json', '.txt': 'text/plain;charset=utf-8', '': 'text/plain;charset=utf-8'};
// Books are untrusted: e-book scripts never run. Sections render in sandboxed blob: frames, which inherit this policy,
// and script-src 'self' does not match blob: or inline code. Book styles, fonts and pictures come from blob:/data:.
// Read Aloud plays audio from blob: URLs. No network, forms or plugins.
export const ebooksCsp = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline' blob:; img-src 'self' data: blob:; " +
  "font-src 'self' data: blob:; connect-src 'self' blob: data:; media-src 'self' blob: data:; frame-src 'self' blob:; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
const headers = type => ({'Content-Type': type, 'Content-Security-Policy': ebooksCsp, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Cross-Origin-Resource-Policy': 'same-origin'});

export async function ebooksAssets(root) {
  const base = join(root, ebooksFolder), assets = new Map();
  async function walk(dir) {
    for (const entry of (await readdir(dir, {withFileTypes: true})).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(dir, entry.name), info = await lstat(path);
      if (info.isSymbolicLink()) continue;
      if (info.isDirectory()) { await walk(path); continue; }
      const type = types[extname(entry.name).toLowerCase()];
      if (info.isFile() && type) assets.set(ebooksOrigin + '/' + relative(base, path).split(sep).join('/'), {path, type});
    }
  }
  await walk(base);
  for (const required of ['index.html', 'margin-ebooks.js', 'foliate/view.js'])
    if (!assets.has(ebooksOrigin + '/' + required)) throw Error('Margin E-Books is incomplete. Install it again from Settings → Add-ons.');
  return assets;
}

export async function installEbooksProtocol(protocol, {root}) {
  const assets = await ebooksAssets(root);
  protocol.handle('nebula-ebooks', async request => {
    const url = request.url.split(/[?#]/)[0];
    const asset = request.method === 'GET' ? assets.get(url === ebooksOrigin || url === ebooksOrigin + '/' ? ebooksOrigin + '/index.html' : url) : null;
    if (!asset) return new Response('Not found', {status: 404, headers: headers('text/plain')});
    try { return new Response(await readFile(asset.path), {status: 200, headers: headers(asset.type)}); }
    catch { return new Response('Not found', {status: 404, headers: headers('text/plain')}); }
  });
}
