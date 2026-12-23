import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { agentWalletConnector, installAgentWallet, installedAgentWallet, redactWalletPage, releasePayload, removeAgentWallet, themedWalletUrl,
  uninstallDecision, verifyAgentWalletRelease, walletPageUrl, walletPaths, withAgentWalletConnector, agentWalletPublicKey, walletRefreshPlan,
  addonFolderPlan, addonsDropFolder, unpackAddonPackage, newerVersion } from './addons.mjs';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const pub = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url').toString('base64');
const sha = data => createHash('sha256').update(data).digest('hex');

async function releaseFolder(bundleText = '// agent wallet\n', overrides = {}, key = privateKey, keyBase64 = pub) {
  const dir = await mkdtemp(join(tmpdir(), 'nebula-addon-src-'));
  const bundle = Buffer.from(bundleText);
  const fields = { format: 1, name: 'agent-wallet', version: '0.2.0', bundle: 'agent-wallet.mjs', bundleSha256: sha(bundle), bundleBytes: bundle.length, minNode: 20,
    keyId: sha(Buffer.from(keyBase64, 'base64')).slice(0, 16) };
  const release = { ...fields, signature: sign(null, Buffer.from(releasePayload(fields)), key).toString('base64'), ...overrides };
  await writeFile(join(dir, 'agent-wallet.mjs'), bundle);
  await writeFile(join(dir, 'agent-wallet.release.json'), JSON.stringify(release));
  return dir;
}

test('the pinned owner key is a valid Ed25519 key and refuses releases signed by any other key', async () => {
  assert.equal(Buffer.from(agentWalletPublicKey, 'base64').length, 32);
  assert.equal(sha(Buffer.from(agentWalletPublicKey, 'base64')).slice(0, 16), 'ef8786f2a72d445e');
  const source = await releaseFolder(); // signed with this test's own key
  await assert.rejects(verifyAgentWalletRelease(source), /different key/);
  await assert.rejects(verifyAgentWalletRelease(source, ''), /no Agent Wallet signing key/);
  await rm(source, { recursive: true, force: true });
});

test('verifies a correctly signed release and rejects tampering, other keys and bad files', async () => {
  const good = await releaseFolder();
  const { release } = await verifyAgentWalletRelease(good, pub);
  assert.equal(release.version, '0.2.0');
  await writeFile(join(good, 'agent-wallet.mjs'), '// agent walleT\n'); // same size, different bytes
  await assert.rejects(verifyAgentWalletRelease(good, pub), /does not match its signature/);
  const other = generateKeyPairSync('ed25519');
  const otherPub = Buffer.from(other.publicKey.export({ format: 'jwk' }).x, 'base64url').toString('base64');
  const foreign = await releaseFolder('// agent wallet\n', {}, other.privateKey, otherPub);
  await assert.rejects(verifyAgentWalletRelease(foreign, pub), /different key/);
  const forged = await releaseFolder('// agent wallet\n', { version: '9.9.9' });
  await assert.rejects(verifyAgentWalletRelease(forged, pub), /signature is invalid/);
  const renamed = await releaseFolder('// agent wallet\n', { bundle: '../evil.mjs' });
  await assert.rejects(verifyAgentWalletRelease(renamed, pub), /not a valid/);
  const empty = await mkdtemp(join(tmpdir(), 'nebula-addon-src-'));
  await assert.rejects(verifyAgentWalletRelease(empty, pub), /not an Agent Wallet release/);
  await assert.rejects(verifyAgentWalletRelease(good, 'AAAA'), /invalid/);
  for (const dir of [good, foreign, forged, renamed, empty]) await rm(dir, { recursive: true, force: true });
});

test('installs, updates in place keeping wallet data, detects a changed file, and uninstalls', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nebula-addons-'));
  const v1 = await releaseFolder('// v1\n');
  const installed = await installAgentWallet({ source: v1, addonsRoot: root, publicKey: pub, now: () => 5 });
  assert.equal(installed.version, '0.2.0');
  assert.equal(await readFile(installed.bundle, 'utf8'), '// v1\n');
  assert.deepEqual(await installedAgentWallet(root), { version: '0.2.0', bundleSha256: sha(Buffer.from('// v1\n')), keyId: installed.keyId, installedAt: 5, bundle: installed.bundle, data: installed.data, source: resolve(v1) });
  await writeFile(join(installed.data, 'key.dpapi'), 'sealed');
  const v2 = await releaseFolder('// v2 longer\n');
  await installAgentWallet({ source: v2, addonsRoot: root, publicKey: pub });
  assert.equal(await readFile(installed.bundle, 'utf8'), '// v2 longer\n');
  assert.equal(await readFile(join(installed.data, 'key.dpapi'), 'utf8'), 'sealed'); // update keeps the wallet
  await writeFile(installed.bundle, '// changed\n');
  assert.match((await installedAgentWallet(root)).error, /changed since it was installed/);
  const bad = await releaseFolder('// v3\n', { version: '9.9.9' });
  await assert.rejects(installAgentWallet({ source: bad, addonsRoot: root, publicKey: pub }), /signature/);
  assert.equal(await readFile(installed.bundle, 'utf8'), '// changed\n'); // a failed install changes nothing
  assert.deepEqual(await removeAgentWallet(root, { deleteData: false }), { removed: true, dataKept: true });
  assert.equal(await installedAgentWallet(root), null);
  assert.ok(existsSync(join(installed.data, 'key.dpapi')));
  await removeAgentWallet(root, { deleteData: true });
  assert.ok(!existsSync(walletPaths(root).data));
  for (const dir of [root, v1, v2, bad]) await rm(dir, { recursive: true, force: true });
});

test('the tab refresh installs only a newer build whose signature verifies, else just restarts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nebula-addons-'));
  const src = await releaseFolder('// v1\n');
  await installAgentWallet({ source: src, addonsRoot: root, publicKey: pub });
  const installed = await installedAgentWallet(root);
  assert.equal(installed.source, resolve(src));
  assert.match((await walletRefreshPlan(installed, pub)).note, /already the newest signed build/);
  // A rebuilt but unsigned bundle in the same folder is never installed.
  await writeFile(join(src, 'agent-wallet.mjs'), '// v2 unsigned\n');
  const unsigned = await walletRefreshPlan(installed, pub);
  assert.equal(unsigned.action, 'restart');
  assert.match(unsigned.note, /was not installed: .*Sign it, then refresh again/);
  // A newly signed build in that folder is installed.
  const signed = await releaseFolder('// v2 signed\n');
  for (const f of ['agent-wallet.mjs', 'agent-wallet.release.json']) await writeFile(join(src, f), await readFile(join(signed, f)));
  assert.deepEqual(await walletRefreshPlan(installed, pub), { action: 'update', version: '0.2.0' });
  // Signed by another key, or no remembered folder: restart only.
  assert.equal((await walletRefreshPlan(installed, agentWalletPublicKey)).action, 'restart');
  assert.equal((await walletRefreshPlan({ ...installed, source: null }, pub)).action, 'restart');
  for (const dir of [root, src, signed]) await rm(dir, { recursive: true, force: true });
});

async function packageFile(dir, name, bundleText, version, key = privateKey, keyBase64 = pub) {
  const bundle = Buffer.from(bundleText);
  const fields = { format: 1, name: 'agent-wallet', version, bundle: 'agent-wallet.mjs', bundleSha256: sha(bundle), bundleBytes: bundle.length, minNode: 20,
    keyId: sha(Buffer.from(keyBase64, 'base64')).slice(0, 16) };
  const release = { ...fields, signature: sign(null, Buffer.from(releasePayload(fields)), key).toString('base64') };
  await writeFile(join(dir, name), JSON.stringify({ nebulaAddon: 1, name: 'agent-wallet', release, bundle: bundle.toString('base64') }));
  return join(dir, name);
}

test('add-on files: the newest signed .nbaddon in the Add-ons folder is installed; nothing unsigned or older', async () => {
  const user = await mkdtemp(join(tmpdir(), 'nebula-user-'));
  const drop = addonsDropFolder(user), root = join(user, 'addons'), work = join(root, 'staging');
  assert.equal(drop, join(user, 'Add-ons'));
  await mkdir(drop, { recursive: true });
  assert.deepEqual(await addonFolderPlan(drop, null, pub, work), { action: 'none', notes: [] });
  await packageFile(drop, 'agent-wallet-0.5.0.nbaddon', '// 0.5\n', '0.5.0');
  await packageFile(drop, 'agent-wallet-0.6.0.nbaddon', '// 0.6\n', '0.6.0');
  await writeFile(join(drop, 'readme.txt'), 'ignored');
  await writeFile(join(drop, 'junk.nbaddon'), 'not json');
  const { privateKey: otherKey } = generateKeyPairSync('ed25519');
  const foreign = await packageFile(drop, 'agent-wallet-9.9.9.nbaddon', '// evil\n', '9.9.9', otherKey);
  const plan = await addonFolderPlan(drop, null, pub, work);
  assert.equal(plan.action, 'update');
  assert.equal(plan.version, '0.6.0');
  assert.match(plan.notes.join(' '), /junk\.nbaddon was not installed: That is not an add-on file/);
  assert.match(plan.notes.join(' '), /agent-wallet-9\.9\.9\.nbaddon was not installed: .*(different key|signature is invalid)/);
  const installed = await installAgentWallet({ source: plan.dir, origin: plan.file, addonsRoot: root, publicKey: pub });
  await rm(plan.dir, { recursive: true, force: true });
  assert.equal(await readFile(installed.bundle, 'utf8'), '// 0.6\n');
  const record = await installedAgentWallet(root);
  assert.equal(record.source, resolve(join(drop, 'agent-wallet-0.6.0.nbaddon')));
  assert.equal((await walletRefreshPlan(record, pub)).action, 'restart');
  // Same build again: nothing to do. An older one only: refused with a note.
  await rm(foreign); await rm(join(drop, 'junk.nbaddon'));
  assert.equal((await addonFolderPlan(drop, record, pub, work)).action, 'none');
  await rm(join(drop, 'agent-wallet-0.6.0.nbaddon'));
  const older = await addonFolderPlan(drop, record, pub, work);
  assert.equal(older.action, 'none');
  assert.match(older.notes.join(' '), /0\.5\.0 is older than the installed 0\.6\.0/);
  // A tampered bundle inside a correctly shaped file is refused by the signature check.
  const tamperedPath = await packageFile(drop, 'agent-wallet-0.7.0.nbaddon', '// 0.7\n', '0.7.0');
  const pkg = JSON.parse(await readFile(tamperedPath, 'utf8'));
  await writeFile(tamperedPath, JSON.stringify({ ...pkg, bundle: Buffer.from('// 0.7 evil\n').toString('base64') }));
  const tampered = await addonFolderPlan(drop, record, pub, work);
  assert.equal(tampered.action, 'none');
  assert.match(tampered.notes.join(' '), /agent-wallet-0\.7\.0\.nbaddon was not installed: The add-on file does not match/);
  // Same version, new build (development rebuilds): installed.
  await packageFile(drop, 'agent-wallet-0.6.0.nbaddon', '// 0.6 rebuilt\n', '0.6.0');
  assert.deepEqual((({ action, version }) => ({ action, version }))(await addonFolderPlan(drop, record, pub, work)), { action: 'update', version: '0.6.0' });
  await assert.rejects(unpackAddonPackage(join(drop, 'readme.txt'), work), /not an add-on file/);
  assert.equal(newerVersion('0.10.0', '0.9.9'), true);
  assert.equal(newerVersion('0.6.0', '0.6.0'), false);
  await rm(user, { recursive: true, force: true });
});

test('uninstall keeps a wallet that may hold funds unless the user confirmed a payout or backup', () => {
  assert.deepEqual(uninstallDecision({ exists: false }), { deleteData: true, needsConfirmation: false });
  assert.deepEqual(uninstallDecision({ exists: true, balanceRaw: '0' }), { deleteData: true, needsConfirmation: false });
  assert.equal(uninstallDecision({ exists: true, balanceRaw: '1' }).deleteData, false);
  assert.match(uninstallDecision({ exists: true, balanceRaw: '1' }).reason, /still holds funds/);
  assert.match(uninstallDecision({ exists: true, balanceRaw: null }).reason, /could not be checked/);
  assert.equal(uninstallDecision({ exists: true, balanceRaw: 'garbage' }).deleteData, false);
  assert.deepEqual(uninstallDecision({ exists: true, balanceRaw: '5', confirmedBackup: true }), { deleteData: true, needsConfirmation: false });
});

test('connector entry runs the bundle over stdio with its own data folder, keeping other connectors', () => {
  const entry = agentWalletConnector({ bundle: 'C:\\A\\agent-wallet.mjs', data: 'C:\\A\\data' }, { command: 'C:\\node\\node.exe', env: { X: '1' } });
  assert.deepEqual(entry, { command: 'C:/node/node.exe', args: ['C:/A/agent-wallet.mjs', '--data-dir', 'C:/A/data'], env: { X: '1' }, timeoutSeconds: 180 });
  const text = withAgentWalletConnector(JSON.stringify({ mcpServers: { github: { url: 'https://x' } } }), entry);
  assert.deepEqual(Object.keys(JSON.parse(text).mcpServers), ['github', 'agent-wallet']);
  assert.throws(() => withAgentWalletConnector('[]', entry), /not a JSON object/);
});

test('finds the page address on stderr, hides it in error text, and themes it', () => {
  const token = 'a'.repeat(48);
  const line = `{"agentWallet":"page","url":"http://127.0.0.1:51234/${token}/"}`;
  assert.equal(walletPageUrl('noise\n' + line + '\n'), `http://127.0.0.1:51234/${token}/`);
  assert.equal(walletPageUrl('{"agentWallet":"page","url":"http://evil.example/x/"}'), '');
  assert.ok(!redactWalletPage('boom\n' + line).includes(token));
  const dark = new URL(themedWalletUrl(`http://127.0.0.1:51234/${token}/`, { background: '#101014', accent: '#7C7CF8' }));
  assert.equal(dark.searchParams.get('bg'), '#101014');
  assert.equal(dark.searchParams.get('fg'), '#eef1f5');
  assert.equal(dark.searchParams.get('accent'), '#7c7cf8');
  assert.equal(new URL(themedWalletUrl(`http://127.0.0.1:51234/${token}/`, { background: '#fafafa' })).searchParams.get('fg'), '#15171c');
  assert.equal(themedWalletUrl(`http://127.0.0.1:51234/${token}/`, { background: 'red' }), `http://127.0.0.1:51234/${token}/`);
});
