// Add-ons: optional pieces Nebula does not ship with. The first is the Agent Wallet from Magic Money Wallet
// (docs/AGENT-WALLET.md in that repo): a separate Node service with its own key and data folder that Gemma uses
// through MCP, and a page the user watches in the Agent Wallet tab. Nothing about it appears until it is installed.
//
// Install takes a signed release folder (agent-wallet.mjs + agent-wallet.release.json), checks its Ed25519
// signature against the public key pinned below and the bundle's SHA-256, and copies it into the app's add-on
// folder. Uninstall removes the code, tab and connector, and never deletes a wallet that may still hold funds
// unless the user confirmed they paid out or backed up the seed.
import { createHash, createPublicKey, verify as edVerify } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { luminance } from './office-theme.mjs';
import {isAppPackageFilename} from './sdk/nebula-app-sdk/manifest.mjs';

export const walletServerName = 'agent-wallet';
export const walletReleaseFile = 'agent-wallet.release.json';
export const walletBundleFile = 'agent-wallet.mjs';
const payloadPrefix = 'magicmoney-addon-release/v1\n';
const maxBundleBytes = 16 * 1024 * 1024;

/**
 * Public key (raw Ed25519, base64) that signs Agent Wallet releases (decision D2, 2026-12-01). The private key is
 * the owner's, made with `node scripts/agent-wallet-release.mjs keygen` in the Magic Money Wallet repo and kept
 * off every repo. Key id ef8786f2a72d445e. Install refuses anything not signed by it.
 */
export const agentWalletPublicKey = 'sDm04UmvmZKe7DELJXVZWozQkfk1Seh9R9cbi1uBLtc=';

const sha256 = data => createHash('sha256').update(data).digest('hex');
const keyIdOf = base64 => sha256(Buffer.from(String(base64), 'base64')).slice(0, 16);

/** The exact bytes the release script signs (same field order). */
export function releasePayload(release) {
  return payloadPrefix + JSON.stringify({ format: 1, name: release.name, version: release.version, bundle: release.bundle,
    bundleSha256: release.bundleSha256, bundleBytes: release.bundleBytes, minNode: release.minNode, keyId: release.keyId });
}

/**
 * Check a release folder. Resolves { release, bundle } only when the signature, key and bundle hash all match.
 * @param {string} folder
 * @param {string} [publicKey] base64 raw Ed25519 public key
 */
export async function verifyAgentWalletRelease(folder, publicKey = agentWalletPublicKey) {
  if (!publicKey) throw new Error('This version of Nebula has no Agent Wallet signing key yet, so it cannot verify an add-on. Nothing was installed.');
  const raw = Buffer.from(publicKey, 'base64');
  if (raw.length !== 32) throw new Error('The pinned Agent Wallet key is invalid.');
  let release;
  try { release = JSON.parse(await readFile(join(folder, walletReleaseFile), 'utf8')); }
  catch { throw new Error('That folder is not an Agent Wallet release: ' + walletReleaseFile + ' is missing or unreadable.'); }
  if (!release || release.format !== 1 || release.name !== 'agent-wallet' || release.bundle !== walletBundleFile
    || !/^\d+\.\d+\.\d+$/.test(release.version ?? '') || !/^[0-9a-f]{64}$/.test(release.bundleSha256 ?? '')
    || !Number.isSafeInteger(release.bundleBytes) || release.bundleBytes < 1 || release.bundleBytes > maxBundleBytes
    || typeof release.signature !== 'string') throw new Error('That folder is not a valid Agent Wallet release.');
  if (release.keyId !== keyIdOf(publicKey)) throw new Error('This release is signed by a different key. Nothing was installed.');
  const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: raw.toString('base64url') }, format: 'jwk' });
  if (!edVerify(null, Buffer.from(releasePayload(release)), key, Buffer.from(release.signature, 'base64'))) {
    throw new Error('The release signature is invalid. Nothing was installed.');
  }
  const info = await stat(join(folder, walletBundleFile)).catch(() => null);
  if (!info?.isFile() || info.size !== release.bundleBytes) throw new Error('The add-on file does not match its signed size. Nothing was installed.');
  const bundle = await readFile(join(folder, walletBundleFile));
  if (sha256(bundle) !== release.bundleSha256) throw new Error('The add-on file does not match its signature. Nothing was installed.');
  return { release, bundle };
}

/** Where the add-on lives inside the app's data folder. Code and wallet data are kept apart, so an update keeps the wallet. */
export function walletPaths(addonsRoot) {
  const base = join(addonsRoot, 'agent-wallet');
  return { base, app: join(base, 'app'), bundle: join(base, 'app', walletBundleFile), record: join(base, 'installed.json'), data: join(addonsRoot, 'agent-wallet-data') };
}

/**
 * Verify and install (or update) the add-on from a release folder. The copy is checked again after it is written.
 * @param {{source: string, addonsRoot: string, publicKey?: string, now?: () => number}} options
 */
export async function installAgentWallet({ source, addonsRoot, publicKey = agentWalletPublicKey, now = Date.now, origin = null }) {
  const { release, bundle } = await verifyAgentWalletRelease(source, publicKey);
  const paths = walletPaths(addonsRoot);
  await mkdir(paths.base, { recursive: true });
  const staging = paths.app + '.new';
  await rm(staging, { recursive: true, force: true });
  await mkdir(staging, { recursive: true });
  await writeFile(join(staging, walletBundleFile), bundle);
  await writeFile(join(staging, walletReleaseFile), JSON.stringify(release, null, 2) + '\n');
  if (sha256(await readFile(join(staging, walletBundleFile))) !== release.bundleSha256) {
    await rm(staging, { recursive: true, force: true });
    throw new Error('The add-on could not be copied intact. Nothing was installed.');
  }
  const old = paths.app + '.old';
  await rm(old, { recursive: true, force: true });
  if (existsSync(paths.app)) await rename(paths.app, old);
  await rename(staging, paths.app);
  await rm(old, { recursive: true, force: true });
  await mkdir(paths.data, { recursive: true });
  // The folder is remembered so the tab's refresh button can pick up the next signed build from it.
  // origin: the .nbaddon file a package was unpacked from (source is then a temporary folder).
  const record = { version: release.version, bundleSha256: release.bundleSha256, keyId: release.keyId, installedAt: now(), source: resolve(origin ?? source) };
  await writeFile(paths.record, JSON.stringify(record, null, 2) + '\n');
  return { ...record, bundle: paths.bundle, data: paths.data };
}

/**
 * The installed add-on, or null. A bundle that no longer matches its record is reported as tampered and is not run.
 * @param {string} addonsRoot
 */
export async function installedAgentWallet(addonsRoot) {
  const paths = walletPaths(addonsRoot);
  let record;
  try { record = JSON.parse(await readFile(paths.record, 'utf8')); } catch { return null; }
  let bundle;
  try { bundle = await readFile(paths.bundle); } catch { return { ...record, broken: true, error: 'The add-on file is missing. Install it again.' }; }
  if (sha256(bundle) !== record.bundleSha256) return { ...record, broken: true, error: 'The add-on file changed since it was installed, so it will not run. Install a signed release again.' };
  return { version: record.version, bundleSha256: record.bundleSha256, keyId: record.keyId, installedAt: record.installedAt, bundle: paths.bundle, data: paths.data,
    source: typeof record.source === 'string' ? record.source : null };
}

/**
 * What the Agent Wallet tab's refresh button should do. Only a release whose Ed25519 signature
 * verifies against the pinned key is ever installed; anything else just restarts the service.
 * @param {{bundleSha256: string, source: string | null} | null} installed
 * @param {string} publicKey
 * @returns {Promise<{action: 'update', version: string} | {action: 'restart', note: string}>}
 */
export async function walletRefreshPlan(installed, publicKey = agentWalletPublicKey) {
  if (installed?.source?.toLowerCase().endsWith(addonPackageExt)) return { action: 'restart', note: 'Restarted the Agent Wallet.' };
  if (!installed?.source) return { action: 'restart', note: 'Restarted the Agent Wallet. Install once from a folder (Settings, Add-ons) so refresh can find new builds.' };
  let release;
  try { ({ release } = await verifyAgentWalletRelease(installed.source, publicKey)); }
  catch (error) {
    return { action: 'restart', note: `Restarted the Agent Wallet. The build in ${installed.source} was not installed: ${error.message} Sign it, then refresh again.` };
  }
  if (release.bundleSha256 === installed.bundleSha256) return { action: 'restart', note: `Restarted the Agent Wallet (${release.version}, already the newest signed build).` };
  return { action: 'update', version: release.version };
}

/**
 * The connector entry that starts the service over stdio. Tools without a read-only annotation (the payout) still
 * go through Nebula's approval card, but the wallet enforces its own limits either way.
 * @param {{bundle: string, data: string}} installed
 * @param {{command: string, env: Record<string, string>}} runtime
 */
export function agentWalletConnector(installed, runtime) {
  return { command: runtime.command.replace(/\\/g, '/'), args: [installed.bundle.replace(/\\/g, '/'), '--data-dir', installed.data.replace(/\\/g, '/')],
    env: { ...runtime.env }, timeoutSeconds: 180 };
}

/** The connector settings with the wallet entry added or replaced, every other entry kept. */
export function withAgentWalletConnector(configText, entry) {
  const parsed = JSON.parse(String(configText ?? '').trim() || '{}');
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('The connector settings are not a JSON object.');
  const servers = { ...(parsed.mcpServers && typeof parsed.mcpServers === 'object' ? parsed.mcpServers : parsed) };
  servers[walletServerName] = entry;
  return JSON.stringify({ mcpServers: servers }, null, 2);
}

/**
 * Whether uninstall may delete the wallet's data folder (its key). Funds, or a balance that could not be read, keep
 * the data unless the user confirmed they paid out or backed up the seed.
 * @param {{exists: boolean, balanceRaw?: string | null, confirmedBackup?: boolean}} wallet
 */
export function uninstallDecision({ exists, balanceRaw = null, confirmedBackup = false }) {
  if (!exists) return { deleteData: true, needsConfirmation: false };
  const known = typeof balanceRaw === 'string' && /^\d+$/.test(balanceRaw);
  if (known && BigInt(balanceRaw) === 0n) return { deleteData: true, needsConfirmation: false };
  if (confirmedBackup) return { deleteData: true, needsConfirmation: false };
  return { deleteData: false, needsConfirmation: true,
    reason: known ? 'The agent wallet still holds funds.' : 'The agent wallet balance could not be checked, so it may still hold funds.' };
}

/** Remove the add-on code (and, only when allowed, the wallet data). */
export async function removeAgentWallet(addonsRoot, { deleteData }) {
  const paths = walletPaths(addonsRoot);
  await rm(paths.base, { recursive: true, force: true });
  if (deleteData) await rm(paths.data, { recursive: true, force: true });
  return { removed: true, dataKept: !deleteData && existsSync(paths.data) };
}

const pageLine = /\{"agentWallet":"page","url":"(http:\/\/127\.0\.0\.1:\d{1,5}\/[a-f0-9]{32,128}\/)"\}/;

/** The page address the service prints on stderr, or ''. */
export function walletPageUrl(text) {
  return pageLine.exec(String(text ?? ''))?.[1] ?? '';
}

/** Stderr with the page address (a per-launch credential) removed, for error messages. */
export function redactWalletPage(text) {
  return String(text ?? '').replace(new RegExp(pageLine.source, 'g'), '{"agentWallet":"page","url":"[hidden]"}');
}

/** The page address with the harness colours, so the tab matches the app. */
export function themedWalletUrl(url, colors) {
  const address = new URL(url);
  const hex = value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
  if (!colors || !hex(colors.background)) return address.href;
  // Text colours follow the background's lightness, as in office-theme.mjs, so a light theme stays readable.
  const light = luminance(colors.background) > 0.179;
  address.searchParams.set('bg', colors.background.toLowerCase());
  address.searchParams.set('fg', light ? '#15171c' : '#eef1f5');
  address.searchParams.set('muted', light ? '#5a5f6b' : '#a1adbd');
  if (hex(colors.accent)) address.searchParams.set('accent', colors.accent.toLowerCase());
  return address.href;
}

// ── Single-file add-ons (.nbaddon) and the Add-ons drop folder ──────────────────────────────────────────────
// Magic Money's release script writes agent-wallet-<version>.nbaddon: the signed release record and the bundle in one
// JSON file. A user drops it into the Add-ons folder (or picks it in Settings); Nebula unpacks it into a temporary folder
// and installs it through the same signature check as a release folder. The package itself is not trusted: only the
// release signature, verified against the pinned key, is.
export const addonPackageExt = '.nbaddon';
/** The folder users drop add-on files into: in the app's per-user data, so it survives reinstalls and needs no admin rights. */
export const addonsDropFolder = userData => join(userData, 'Add-ons');

/** Unpack a .nbaddon into a fresh folder under workRoot (bundle + release file). The caller removes it. */
export async function unpackAddonPackage(file, workRoot) {
  const info = await stat(file).catch(() => null);
  if (!info?.isFile() || info.size > Math.ceil(maxBundleBytes * 1.4) + 65536) throw new Error('That is not an add-on file.');
  let pkg;
  try { pkg = JSON.parse(await readFile(file, 'utf8')); } catch { throw new Error('That is not an add-on file.'); }
  if (!pkg || pkg.nebulaAddon !== 1 || pkg.name !== 'agent-wallet' || !pkg.release || typeof pkg.release !== 'object'
    || typeof pkg.bundle !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(pkg.bundle)) throw new Error('That is not an Agent Wallet add-on file.');
  await mkdir(workRoot, { recursive: true });
  const dir = await mkdtemp(join(workRoot, 'package-'));
  await writeFile(join(dir, walletBundleFile), Buffer.from(pkg.bundle, 'base64'));
  await writeFile(join(dir, walletReleaseFile), JSON.stringify(pkg.release));
  return dir;
}

/** a > b for x.y.z versions. */
export function newerVersion(a, b) {
  const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
}

/**
 * The add-on file in the drop folder to install, if any. Every .nbaddon is verified (signature against the pinned key);
 * the newest verified one is chosen if it is newer than the installed add-on, or the same version with a different
 * build. Never an older version. Files that fail verification are reported in notes and never installed.
 * @returns {Promise<{action: 'update', file: string, dir: string, version: string, notes: string[]} | {action: 'none', notes: string[]}>}
 */
export async function addonFolderPlan(dropDir, installed, publicKey, workRoot) {
  const notes = [];
  let names = [];
  try { names = (await readdir(dropDir)).filter(name => name.toLowerCase().endsWith(addonPackageExt)); } catch { return { action: 'none', notes }; }
  const candidates = [];
  for (const name of names.sort()) {
    const file = join(dropDir, name);
    let dir = null;
    try {
      // Multi-file Nebula apps use their own signature check and restart lifecycle.
      if (isAppPackageFilename(name)) continue;
      dir = await unpackAddonPackage(file, workRoot);
      const { release } = await verifyAgentWalletRelease(dir, publicKey);
      candidates.push({ file, dir, release });
    } catch (error) {
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
      notes.push(`${name} was not installed: ${error.message}`);
    }
  }
  candidates.sort((x, y) => newerVersion(x.release.version, y.release.version) ? -1 : newerVersion(y.release.version, x.release.version) ? 1 : 0);
  const best = candidates[0];
  for (const other of candidates.slice(1)) await rm(other.dir, { recursive: true, force: true }).catch(() => {});
  if (!best) return { action: 'none', notes };
  const usable = !installed || installed.broken || newerVersion(best.release.version, installed.version)
    || (best.release.version === installed.version && best.release.bundleSha256 !== installed.bundleSha256);
  if (!usable) {
    await rm(best.dir, { recursive: true, force: true }).catch(() => {});
    if (newerVersion(installed.version, best.release.version)) notes.push(`${best.release.version} is older than the installed ${installed.version}; it was not installed.`);
    return { action: 'none', notes };
  }
  return { action: 'update', file: best.file, dir: best.dir, version: best.release.version, notes };
}
