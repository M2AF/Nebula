// Chrome / Chromium extension manager for Nebula's embedded browser (persist:gemma-browser).
// Supports unpacked folders, .crx (CRX2/CRX3) and .zip archives, 1-click import from installed
// Chrome/Brave/Edge profiles, live enable/disable/remove, and action popup windows.
import { cp, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { unzipSync } from 'fflate';

const REGISTRY_VERSION = 1;
const MAX_ARCHIVE_BYTES = 80 * 1024 * 1024;

const exists = p => stat(p).then(() => true, () => false);

/** Extract the raw ZIP bytes from a .zip, CRX2, or CRX3 buffer. */
export function extractZipFromCrxOrZip(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (bytes.length < 16) throw new Error('File is too small to be a valid Chrome extension archive.');
  // Raw ZIP starts with PK\x03\x04
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    return bytes;
  }
  // Chrome CRX magic: "Cr24"
  if (bytes[0] === 0x43 && bytes[1] === 0x72 && bytes[2] === 0x32 && bytes[3] === 0x34) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const version = view.getUint32(4, true);
    let offset = 0;
    if (version === 2) {
      const pubKeyLen = view.getUint32(8, true);
      const sigLen = view.getUint32(12, true);
      offset = 16 + pubKeyLen + sigLen;
    } else if (version === 3) {
      const headerSize = view.getUint32(8, true);
      offset = 12 + headerSize;
    } else {
      throw new Error(`Unsupported CRX version (${version}).`);
    }
    if (offset >= bytes.length || bytes[offset] !== 0x50 || bytes[offset + 1] !== 0x4b) {
      throw new Error('Could not locate ZIP payload inside CRX archive.');
    }
    return bytes.subarray(offset);
  }
  throw new Error('Choose an unpacked extension folder, a .crx file, or a .zip archive.');
}

async function resolveLocaleString(dir, manifest, value) {
  const raw = String(value || '').trim();
  const m = /^__MSG_([A-Za-z0-9_@]+)__$/.exec(raw);
  if (!m) return raw;
  const key = m[1];
  const locales = [...new Set([manifest.default_locale, 'en', 'en_US', 'en_GB'].filter(Boolean))];
  for (const loc of locales) {
    try {
      const file = join(dir, '_locales', loc, 'messages.json');
      const messages = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
      const hit = messages[key] || Object.entries(messages).find(([k]) => k.toLowerCase() === key.toLowerCase())?.[1];
      if (hit?.message) return String(hit.message).trim();
    } catch { /* try next locale */ }
  }
  return raw;
}

async function readIconDataUrl(dir, manifest) {
  const iconMap = manifest.action?.default_icon || manifest.browser_action?.default_icon || manifest.icons;
  let rel = '';
  if (typeof iconMap === 'string') rel = iconMap;
  else if (iconMap && typeof iconMap === 'object') {
    for (const pref of ['48', '32', '64', '128', '24', '16']) {
      if (iconMap[pref]) { rel = iconMap[pref]; break; }
    }
    if (!rel) rel = Object.values(iconMap).find(v => typeof v === 'string') || '';
  }
  if (!rel) return '';
  const abs = resolve(dir, rel.replace(/^[/\\]+/, ''));
  if (!abs.startsWith(resolve(dir))) return '';
  try {
    const ext = extname(abs).toLowerCase();
    const mime = ext === '.svg' ? 'image/svg+xml' : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/png';
    const data = await readFile(abs);
    if (data.length > 256 * 1024) return '';
    return `data:${mime};base64,${data.toString('base64')}`;
  } catch {
    return '';
  }
}

/** Read and validate manifest.json inside an unpacked Chrome extension directory. */
export async function readExtensionMeta(dir) {
  const abs = resolve(dir);
  const manifestPath = join(abs, 'manifest.json');
  let manifest;
  try {
    manifest = JSON.parse((await readFile(manifestPath, 'utf8')).replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('That folder does not contain a valid manifest.json.');
  }
  if (!manifest || typeof manifest !== 'object' || ![2, 3].includes(Number(manifest.manifest_version))) {
    throw new Error('Only Manifest V2 and Manifest V3 Chrome extensions are supported.');
  }
  const name = (await resolveLocaleString(abs, manifest, manifest.name)) || 'Unnamed extension';
  const description = (await resolveLocaleString(abs, manifest, manifest.description || '')).slice(0, 220);
  const version = String(manifest.version || '0.0.0').slice(0, 40);
  const popupPath = String(manifest.action?.default_popup || manifest.browser_action?.default_popup || '').replace(/^[/\\]+/, '');
  const iconDataUrl = await readIconDataUrl(abs, manifest);
  return {
    dir: abs,
    name: name.slice(0, 90),
    description,
    version,
    manifestVersion: Number(manifest.manifest_version),
    popupPath,
    iconDataUrl
  };
}

/** Discover installed extensions from Chrome, Brave, and Edge default profiles on Windows (read-only). */
export async function discoverBrowserExtensions({ env = process.env, home = homedir() } = {}) {
  const localApp = env.LOCALAPPDATA || join(home, 'AppData', 'Local');
  const sources = [
    ['Chrome', join(localApp, 'Google', 'Chrome', 'User Data', 'Default', 'Extensions')],
    ['Brave', join(localApp, 'BraveSoftware', 'Brave-Browser', 'User Data', 'Default', 'Extensions')],
    ['Edge', join(localApp, 'Microsoft', 'Edge', 'User Data', 'Default', 'Extensions')]
  ];
  const found = [];
  const seen = new Set();

  for (const [browserName, root] of sources) {
    if (!(await exists(root))) continue;
    let ids;
    try { ids = await readdir(root, { withFileTypes: true }); } catch { continue; }
    for (const ent of ids) {
      if (!ent.isDirectory() || ent.name === 'Temp') continue;
      const extDir = join(root, ent.name);
      let versions;
      try {
        versions = (await readdir(extDir, { withFileTypes: true }))
          .filter(v => v.isDirectory())
          .map(v => v.name)
          .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      } catch { continue; }
      if (!versions.length) continue;
      const newestDir = join(extDir, versions[0]);
      try {
        const meta = await readExtensionMeta(newestDir);
        const dedupeKey = `${meta.name.toLowerCase()}@${meta.version}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        found.push({
          chromeId: ent.name,
          browser: browserName,
          ...meta
        });
      } catch { /* skip incomplete/internal extensions */ }
    }
  }
  return found.sort((a, b) => a.name.localeCompare(b.name));
}

function getExtensionsApi(scope) {
  if (!scope) return null;
  if (scope.extensions && typeof scope.extensions.loadExtension === 'function') {
    return {
      load: dir => scope.extensions.loadExtension(dir, { allowFileAccess: true }),
      remove: id => scope.extensions.removeExtension(id),
      all: () => scope.extensions.getAllExtensions()
    };
  }
  if (typeof scope.loadExtension === 'function') {
    return {
      load: dir => scope.loadExtension(dir, { allowFileAccess: true }),
      remove: id => scope.removeExtension(id),
      all: () => scope.getAllExtensions()
    };
  }
  return null;
}

export class BrowserExtensionManager {
  constructor({ registryFile, storeDir }) {
    this.registryFile = registryFile;
    this.storeDir = storeDir;
    this.entries = [];
    this.loaded = new Map(); // entry.id -> { runtimeId, error }
    this.popupWindow = null;
  }

  async loadRegistry() {
    try {
      const raw = JSON.parse(await readFile(this.registryFile, 'utf8'));
      if (raw && raw.version === REGISTRY_VERSION && Array.isArray(raw.entries)) {
        this.entries = raw.entries.filter(e => e && typeof e.id === 'string' && typeof e.dir === 'string');
      }
    } catch (error) {
      if (error.code !== 'ENOENT') console.error('Browser extensions registry unreadable:', error.message);
    }
    return this;
  }

  async saveRegistry() {
    await mkdir(this.storeDir, { recursive: true });
    const tmp = this.registryFile + '.tmp';
    await writeFile(tmp, JSON.stringify({ version: REGISTRY_VERSION, entries: this.entries }, null, 2));
    await rename(tmp, this.registryFile);
  }

  async loadIntoSession(scope) {
    const api = getExtensionsApi(scope);
    if (!api) return this.list();
    for (const entry of this.entries) {
      if (!entry.enabled) {
        this.loaded.delete(entry.id);
        continue;
      }
      if (this.loaded.get(entry.id)?.runtimeId) continue;
      try {
        const ext = await api.load(entry.dir);
        this.loaded.set(entry.id, { runtimeId: ext.id, error: '' });
      } catch (error) {
        this.loaded.set(entry.id, { runtimeId: '', error: String(error?.message || error) });
      }
    }
    return this.list();
  }

  list() {
    return this.entries.map(e => {
      const live = this.loaded.get(e.id);
      return {
        id: e.id,
        runtimeId: live?.runtimeId || '',
        name: e.name,
        version: e.version,
        description: e.description,
        manifestVersion: e.manifestVersion,
        popupPath: e.popupPath || '',
        iconDataUrl: e.iconDataUrl || '',
        dir: e.dir,
        managed: e.managed === true,
        source: e.source || 'unpacked',
        enabled: e.enabled !== false,
        loaded: Boolean(live?.runtimeId),
        error: live?.error || ''
      };
    });
  }

  async installFromFolder(folderPath, scope, { copy = false, source = 'unpacked' } = {}) {
    const meta = await readExtensionMeta(folderPath);
    let targetDir = meta.dir;
    const id = randomUUID().slice(0, 12);
    if (copy) {
      await mkdir(this.storeDir, { recursive: true });
      const slug = meta.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'ext';
      targetDir = join(this.storeDir, `${slug}-${id}`);
      await cp(meta.dir, targetDir, { recursive: true });
    }
    const existing = this.entries.find(e => e.dir.toLowerCase() === targetDir.toLowerCase());
    if (existing) {
      Object.assign(existing, { ...meta, dir: targetDir, enabled: true });
      await this.saveRegistry();
      await this.loadIntoSession(scope);
      return this.list();
    }
    const entry = {
      id,
      ...meta,
      dir: targetDir,
      managed: copy === true,
      source,
      enabled: true
    };
    this.entries.push(entry);
    await this.saveRegistry();
    await this.loadIntoSession(scope);
    return this.list();
  }

  async installFromArchive(filePath, scope) {
    const info = await stat(filePath);
    if (!info.isFile() || info.size > MAX_ARCHIVE_BYTES) {
      throw new Error('Extension archive is too large (max 80 MB).');
    }
    const raw = await readFile(filePath);
    const zipBytes = extractZipFromCrxOrZip(raw);
    const files = unzipSync(zipBytes);
    const names = Object.keys(files);
    if (!names.length) throw new Error('Archive is empty.');

    // Detect optional single top-level folder wrapping manifest.json
    let prefix = '';
    if (!files['manifest.json']) {
      const hit = names.find(n => /(?:^|\/)manifest\.json$/i.test(n) && n.split('/').length === 2);
      if (!hit) throw new Error('No manifest.json found inside the archive.');
      prefix = hit.slice(0, hit.indexOf('/') + 1);
    }

    const id = randomUUID().slice(0, 12);
    const dest = join(this.storeDir, `crx-${id}`);
    await mkdir(dest, { recursive: true });
    try {
      for (const [name, data] of Object.entries(files)) {
        if (!name || name.endsWith('/')) continue;
        if (prefix && !name.startsWith(prefix)) continue;
        const rel = name.slice(prefix.length);
        const safeRel = normalize(rel).replace(/^[/\\]+/, '');
        if (!safeRel || safeRel.startsWith('..') || safeRel.includes('..\\') || safeRel.includes('../')) continue;
        const outPath = resolve(dest, safeRel);
        if (!outPath.startsWith(resolve(dest))) continue;
        await mkdir(resolve(outPath, '..'), { recursive: true });
        await writeFile(outPath, data);
      }
      const meta = await readExtensionMeta(dest);
      const entry = {
        id,
        ...meta,
        dir: dest,
        managed: true,
        source: extname(filePath).toLowerCase() === '.crx' ? 'crx' : 'zip',
        enabled: true
      };
      this.entries.push(entry);
      await this.saveRegistry();
      await this.loadIntoSession(scope);
      return this.list();
    } catch (error) {
      await rm(dest, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
  }

  async setEnabled(id, enabled, scope) {
    const entry = this.entries.find(e => e.id === id);
    if (!entry) throw new Error('Extension not found.');
    entry.enabled = Boolean(enabled);
    const api = getExtensionsApi(scope);
    const live = this.loaded.get(id);
    if (!entry.enabled && live?.runtimeId && api) {
      try { api.remove(live.runtimeId); } catch {}
      this.loaded.delete(id);
    } else if (entry.enabled && api) {
      try {
        const ext = await api.load(entry.dir);
        this.loaded.set(id, { runtimeId: ext.id, error: '' });
      } catch (error) {
        this.loaded.set(id, { runtimeId: '', error: String(error?.message || error) });
      }
    }
    await this.saveRegistry();
    return this.list();
  }

  async remove(id, scope) {
    const idx = this.entries.findIndex(e => e.id === id);
    if (idx < 0) return this.list();
    const [entry] = this.entries.splice(idx, 1);
    const api = getExtensionsApi(scope);
    const live = this.loaded.get(id);
    if (live?.runtimeId && api) {
      try { api.remove(live.runtimeId); } catch {}
    }
    this.loaded.delete(id);
    if (entry.managed && entry.dir.startsWith(resolve(this.storeDir))) {
      await rm(entry.dir, { recursive: true, force: true }).catch(() => {});
    }
    await this.saveRegistry();
    return this.list();
  }

  openPopup(id, { parentWindow, scope, BrowserWindow: BW, anchor } = {}) {
    const ext = this.list().find(e => e.id === id);
    if (!ext || !ext.loaded || !ext.runtimeId) throw new Error('Extension is not currently loaded.');
    if (!ext.popupPath) throw new Error(`${ext.name} does not have a toolbar popup.`);
    if (this.popupWindow && !this.popupWindow.isDestroyed()) {
      this.popupWindow.close();
      this.popupWindow = null;
    }
    const parentBounds = parentWindow?.getBounds?.() || { x: 100, y: 100, width: 1200, height: 800 };
    const width = 400, height = 560;
    const x = anchor && Number.isFinite(anchor.x)
      ? Math.max(parentBounds.x + 20, Math.min(parentBounds.x + parentBounds.width - width - 16, Math.round(parentBounds.x + anchor.x - width + 32)))
      : parentBounds.x + parentBounds.width - width - 24;
    const y = anchor && Number.isFinite(anchor.y)
      ? Math.max(parentBounds.y + 40, Math.round(parentBounds.y + anchor.y + 8))
      : parentBounds.y + 110;

    const popup = new BW({
      parent: parentWindow,
      title: ext.name,
      width,
      height,
      x,
      y,
      resizable: true,
      minimizable: false,
      maximizable: false,
      autoHideMenuBar: true,
      backgroundColor: '#111318',
      webPreferences: {
        session: scope,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true
      }
    });
    popup.on('blur', () => { if (!popup.isDestroyed()) popup.close(); });
    popup.on('closed', () => { if (this.popupWindow === popup) this.popupWindow = null; });
    this.popupWindow = popup;
    void popup.loadURL(`chrome-extension://${ext.runtimeId}/${ext.popupPath}`).catch(() => {});
    return true;
  }
}
