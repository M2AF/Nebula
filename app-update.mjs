// In-app updates from Nebula's public GitHub releases: finding a newer version, downloading its installer, checking it
// against the SHA-256 GitHub publishes, and handing over to it once Nebula has closed. The card and the Settings page
// are app-update-ui.mjs; desktop.mjs owns quitting.
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { newerVersion } from './addons.mjs';
import { download } from './program-installs.mjs';

export const updateRepo = 'M2AF/Nebula';
export const releasesPage = 'https://github.com/' + updateRepo + '/releases';
const latestRelease = 'https://api.github.com/repos/' + updateRepo + '/releases/latest';
const maxInstaller = 1024 ** 3;
const versionPattern = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;

export const installerName = version => 'Nebula-Setup-' + version + '.exe';
export const releasePage = version => releasesPage + (versionPattern.test(version ?? '') ? '/tag/v' + version : '/latest');

/** Where to ask, and what download addresses must start with. Tests may point it at this PC and nowhere else. */
export function updateSource(server = process.env.NEBULA_UPDATE_SERVER) {
  if (server && /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(server)) return { latest: server + '/latest', downloads: server + '/' };
  return { latest: latestRelease, downloads: releasesPage + '/download/' };
}

/** The release in GitHub's reply if it is newer than `current`, or null. Throws when it is newer but unusable. */
export function newerRelease(reply, current, downloads) {
  const version = typeof reply?.tag_name === 'string' ? reply.tag_name.replace(/^v/, '') : '';
  if (reply?.draft || reply?.prerelease || !versionPattern.test(version) || !newerVersion(version, current)) return null;
  const asset = (Array.isArray(reply.assets) ? reply.assets : []).find(item => item?.name === installerName(version));
  const sha256 = /^sha256:([0-9a-f]{64})$/i.exec(asset?.digest ?? '')?.[1].toLowerCase();
  if (!sha256 || typeof asset.browser_download_url !== 'string' || !asset.browser_download_url.startsWith(downloads) ||
      !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > maxInstaller) {
    throw new Error('Nebula ' + version + ' is out, but has to be downloaded by hand from ' + releasesPage + '.');
  }
  return { version, url: asset.browser_download_url, sha256, size: asset.size };
}

export async function fileSha256(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

/**
 * How to run the installer. A copy that was installed is replaced in place without questions and reopened; any other
 * copy (a build folder) has nothing to replace, so the normal installer window opens instead.
 */
export function installerLaunch(file, execPath, { exists = existsSync } = {}) {
  const installed = exists(join(dirname(execPath), 'Uninstall Nebula.exe'));
  return { file, args: installed ? ['--updated', '/S', '--force-run'] : [], installed };
}

const plain = error => {
  if (error?.name === 'TimeoutError' || error?.cause?.code) return 'GitHub could not be reached. Check your connection and try again.';
  return String(error?.message ?? error).replace(/^Error:\s*/, '');
};

/**
 * Stages: idle, checking, latest, available, downloading, ready, updated and failed.
 * `failed` keeps the version when a download can be tried again; `updated` follows the first start of a new version.
 */
export class AppUpdater {
  constructor({ version, dir, onChange = () => {}, fetchImpl = fetch, source = updateSource(), fetchFile = download }) {
    Object.assign(this, { version, dir, onChange, fetchImpl, source, fetchFile });
    this.stage = 'idle';
    this.release = null;
    this.percent = 0;
    this.note = '';
    this.controller = null;
  }

  snapshot() {
    return { stage: this.stage, current: this.version, version: this.release?.version ?? null, size: this.release?.size ?? 0,
      percent: this.percent, note: this.note };
  }

  #set(stage, { note = '', percent = 0, release = this.release } = {}) {
    Object.assign(this, { stage, note, percent, release });
    this.onChange(this.snapshot());
    return this.snapshot();
  }

  get #handover() { return join(this.dir, 'handover.json'); }
  #file(release) { return join(this.dir, installerName(release.version)); }

  /** Report how the last update went and delete installers that are no longer needed. */
  async init() {
    const target = await readFile(this.#handover, 'utf8').then(text => JSON.parse(text)?.version, () => null);
    await rm(this.#handover, { force: true }).catch(() => {});
    const old = (await readdir(this.dir).catch(() => [])).filter(name => {
      const version = /^Nebula-Setup-(\d+\.\d+\.\d+)\.exe(?:\.part)?$/.exec(name)?.[1];
      return version && !newerVersion(version, this.version);
    });
    // Not awaited: the installer that just opened this version may need some seconds to close before its file can go.
    this.cleaned = Promise.all(old.map(name => rm(join(this.dir, name), { force: true, maxRetries: 6, retryDelay: 1000 }).catch(() => {})));
    if (typeof target === 'string' && versionPattern.test(target)) {
      if (newerVersion(target, this.version)) {
        this.#set('failed', { note: 'The update to Nebula ' + target + ' did not finish, so this is still ' + this.version + '. Check for updates to try again.' });
      } else this.#set('updated', { note: 'Nebula was updated to ' + this.version + '.' });
    }
    return this;
  }

  /** `asked`: the user wants to see the answer, even "nothing new" or a failure. */
  async check(asked = false) {
    if (['checking', 'downloading', 'ready'].includes(this.stage)) return this.snapshot();
    const before = { stage: this.stage, note: this.note, release: this.release };
    this.#set('checking');
    try {
      const response = await this.fetchImpl(this.source.latest, { signal: AbortSignal.timeout(20000),
        headers: { accept: 'application/vnd.github+json', 'user-agent': 'nebula-updater' } });
      // 404: nothing has been released yet.
      if (!response.ok && response.status !== 404) throw new Error('GitHub did not answer as expected (HTTP ' + response.status + '). Try again later.');
      const release = response.status === 404 ? null : newerRelease(await response.json(), this.version, this.source.downloads);
      if (!release) return this.#set(asked ? 'latest' : 'idle', { release: null });
      const ready = await this.#verified(release);
      return this.#set(ready ? 'ready' : 'available', { release });
    } catch (error) {
      if (asked) return this.#set('failed', { note: plain(error), release: null });
      console.error('Update check:', plain(error));
      return this.#set(before.stage, before);
    }
  }

  async #verified(release) {
    const file = this.#file(release);
    if ((await stat(file).catch(() => null))?.size !== release.size) return false;
    return await fileSha256(file) === release.sha256;
  }

  async download() {
    const release = this.release;
    if (!release || !['available', 'failed'].includes(this.stage)) return this.snapshot();
    const controller = this.controller = new AbortController();
    this.#set('downloading');
    const file = this.#file(release);
    try {
      await mkdir(this.dir, { recursive: true });
      await rm(file, { force: true });
      // A stopped download leaves a .part file, which the next try continues.
      await this.fetchFile(release.url, file, { signal: controller.signal, fetchImpl: this.fetchImpl, size: release.size,
        onProgress: ({ completed }) => {
          const percent = Math.min(100, Math.floor(completed * 100 / release.size));
          if (percent !== this.percent && !controller.signal.aborted) this.#set('downloading', { percent });
        } });
      if (!(await this.#verified(release))) {
        await rm(file, { force: true });
        throw new Error('The download did not match the published checksum, so it was deleted and nothing was changed. Try again.');
      }
      return this.#set('ready');
    } catch (error) {
      return controller.signal.aborted ? this.#set('available') : this.#set('failed', { note: plain(error) });
    } finally { this.controller = null; }
  }

  cancel() { this.controller?.abort(); return this.snapshot(); }

  /** Check the installer once more and note the handover; resolves with how to launch it after Nebula has closed. */
  async prepare(execPath = process.execPath) {
    if (this.stage !== 'ready') throw new Error('Download the update first.');
    if (!(await this.#verified(this.release))) {
      await rm(this.#file(this.release), { force: true }).catch(() => {});
      this.#set('failed', { note: 'The downloaded update changed on disk, so it was not used. Download it again.' });
      throw new Error(this.note);
    }
    return installerLaunch(this.#file(this.release), execPath);
  }

  /** Remembered across the restart, so an update that did not finish is reported. */
  async noteHandover() { await writeFile(this.#handover, JSON.stringify({ version: this.release.version })); }
}
