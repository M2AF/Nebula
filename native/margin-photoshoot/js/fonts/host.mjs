// Main-process side of the font library. The editor frame has no network or file access, so it asks for four things:
//   font-download  {pkg, v, file, size, sha256}  -> Uint8Array   one pinned WOFF2 file, checked against its hash
//   font-library   {}                            -> [{id, name, category, ...}]   the open-font index for searching
//   font-family    {id}                          -> catalogue record with pinned version and hashes
//   font-installed {}                            -> [{name, weights, italic}]   names only, never paths or files
//   font-describe  {bytes, name}                 -> names and weight of an uploaded WOFF2 file
// Requests never carry a URL: addresses are built here from checked parts and only ever point at jsDelivr or Fontsource.
import {createHash} from 'node:crypto';
import {readFile, readdir, stat} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {brotliDecompress} from 'node:zlib';
import {allowedLicenses, cdnUrl, fontVersion, lookupFamily, toRecord} from './fontsource.mjs';
import {MAX_FONT_BYTES, describeFont, describeInstalled} from './parse.js';

export const fontActions = Object.freeze(['font-download', 'font-library', 'font-family', 'font-installed', 'font-describe']);
const maxDownload = 8 * 1024 * 1024, packageName = /^@fontsource(?:-variable)?\/([a-z0-9]+(?:-[a-z0-9]+)*)$/, fileKey = /^(?:latin|latin-ext|cyrillic|cyrillic-ext|greek|vietnamese)-(?:\d{3}|wght)-(?:normal|italic)$/;
const unbrotli = promisify(brotliDecompress);
const brotli = async (data, size) => new Uint8Array(await unbrotli(data, {maxOutputLength: Math.max(1, size)}));

export function installedFontFolders(env = process.env, platform = process.platform) {
  if (platform === 'win32') return [join(env.SystemRoot || 'C:\\Windows', 'Fonts'), env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Microsoft', 'Windows', 'Fonts')].filter(Boolean);
  if (platform === 'darwin') return ['/System/Library/Fonts', '/Library/Fonts', join(homedir(), 'Library', 'Fonts')];
  return ['/usr/share/fonts', '/usr/local/share/fonts', join(homedir(), '.fonts'), join(homedir(), '.local', 'share', 'fonts')];
}

export function createFontHost({fetch = globalThis.fetch, folders = installedFontFolders(), timeout = 20000} = {}) {
  let library, installed;
  async function read(url, limit, missingOk) {
    let response;
    try { response = await fetch(url, {redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(timeout)}); }
    catch { throw Error('Fonts could not be downloaded. Check your internet connection.'); }
    if (response.status === 404 && missingOk) { await response.body?.cancel(); return null; }
    if (!response.ok) throw Error(`The font service answered with an error (${response.status}). Try again later.`);
    const chunks = []; let size = 0;
    try { for await (const chunk of response.body) { size += chunk.length; if (size > limit) throw Error('too large'); chunks.push(chunk); } }
    catch (error) { throw Error(error.message === 'too large' ? 'This font download is too large.' : 'The font download was interrupted.'); }
    return Buffer.concat(chunks);
  }
  const get = async (url, type) => { const bytes = await read(url, maxDownload, true); return bytes && (type === 'json' ? JSON.parse(bytes.toString('utf8')) : bytes.toString('utf8')); };

  const actions = {
    async 'font-download'({pkg, v, file, size, sha256} = {}) {
      const id = packageName.exec(pkg)?.[1];
      if (!id || !fontVersion.test(v) || !fileKey.test(file) || !(Number.isInteger(size) && size > 0 && size <= maxDownload) || !/^[A-Za-z0-9+/]{43}=$/.test(sha256)) throw Error('Unknown font.');
      const bytes = await read(cdnUrl(pkg, v, `files/${id}-${file}.woff2`), size);
      if (createHash('sha256').update(bytes).digest('base64') !== sha256) throw Error('The downloaded font did not match its published checksum, so it was not used.');
      return new Uint8Array(bytes);
    },
    async 'font-library'() {
      library ??= get('https://api.fontsource.org/v1/fonts', 'json').then(list => {
        if (!Array.isArray(list)) throw Error('The font list could not be read. Try again later.');
        return list.filter(f => allowedLicenses.includes(f.license) && f.category !== 'icons' && f.subsets?.includes('latin')).map(f => ({id: String(f.id), name: String(f.family), category: String(f.category), from: f.type === 'google' ? 'Google Fonts' : 'Fontsource'}));
      });
      try { return await library; } catch (error) { library = null; throw error; }
    },
    async 'font-family'({id} = {}) { return toRecord((await lookupFamily(id, {get})).entry); },
    async 'font-installed'() {
      installed ??= (async () => {
        const files = [], found = new Map();
        const walk = async (dir, depth) => { for (const entry of await readdir(dir, {withFileTypes: true}).catch(() => [])) { const path = join(dir, entry.name); if (entry.isDirectory() && depth < 4) await walk(path, depth + 1); else if (entry.isFile() && /\.(ttf|otf|ttc)$/i.test(entry.name)) files.push(path); } };
        for (const folder of folders) await walk(folder, 0);
        await Promise.all(Array.from({length: 8}, async () => {
          for (let path; (path = files.pop());) try {
            if ((await stat(path)).size > 4 * MAX_FONT_BYTES) continue;
            for (const font of describeInstalled(await readFile(path))) {
              if (font.family.startsWith('.')) continue;
              const item = found.get(font.family) || {name: font.family, weights: new Set(), variable: null, italic: false};
              if (font.weightMax > font.weight) item.variable = [font.weight, font.weightMax]; else item.weights.add(font.weight);
              item.italic ||= font.italic; found.set(font.family, item);
            }
          } catch { /* an unreadable installed font is simply not listed */ }
        }));
        return [...found.values()].map(f => ({name: f.name, vf: Boolean(f.variable), weights: f.variable || [...f.weights].sort((a, b) => a - b), italic: f.italic})).sort((a, b) => a.name.localeCompare(b.name));
      })();
      try { return await installed; } finally { setTimeout(() => { installed = null; }, 60000).unref?.(); }
    },
    async 'font-describe'({bytes, name} = {}) {
      if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > MAX_FONT_BYTES) throw Error('This font file is too large.');
      return describeFont(bytes, String(name || '').slice(0, 260), {brotli});
    },
  };
  /** One entry point for the IPC route: handle(action, data). Unknown actions are refused. */
  return {handle: (action, data) => (Object.hasOwn(actions, action) ? actions[action](data || {}) : Promise.reject(Error('Unknown font action.')))};
}
