import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { access, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppUpdater, installerLaunch, installerName, newerRelease, releasePage, updateSource } from './app-update.mjs';
import { updateView } from './app-update-ui.mjs';

const downloads = 'https://github.com/M2AF/Nebula/releases/download/';
const reply = (version, asset = {}, extra = {}) => ({ tag_name: 'v' + version, assets: [{ name: 'LICENSE', digest: null },
  { name: installerName(version), browser_download_url: downloads + 'v' + version + '/' + installerName(version), digest: 'sha256:' + 'AB'.repeat(32), size: 9, ...asset }], ...extra });

test('only newer, published releases from the project are offered', () => {
  assert.deepEqual(newerRelease(reply('1.10.0'), '1.9.9', downloads), { version: '1.10.0', sha256: 'ab'.repeat(32), size: 9,
    url: downloads + 'v1.10.0/Nebula-Setup-1.10.0.exe' });
  for (const [value, current] of [[reply('1.0.0'), '1.0.0'], [reply('0.9.9'), '1.0.0'], [reply('2.0.0-beta'), '1.0.0'], [reply('1.2.3.4'), '1.0.0'],
    [reply('2.0.0', {}, { draft: true }), '1.0.0'], [reply('2.0.0', {}, { prerelease: true }), '1.0.0'], [{ tag_name: 'nightly' }, '1.0.0'], [null, '1.0.0']]) {
    assert.equal(newerRelease(value, current, downloads), null);
  }
  for (const asset of [{ digest: null }, { digest: 'md5:ab' }, { name: 'Other.exe' }, { size: 0 }, { size: 2 ** 40 },
    { browser_download_url: 'https://github.com/Evil/Nebula/releases/download/v2.0.0/Nebula-Setup-2.0.0.exe' }]) {
    assert.throws(() => newerRelease(reply('2.0.0', asset), '1.0.0', downloads), /by hand/);
  }
});

test('a test server is only accepted on this PC', () => {
  assert.equal(updateSource('http://127.0.0.1:8123').latest, 'http://127.0.0.1:8123/latest');
  for (const server of ['', 'http://evil.example', 'http://127.0.0.1.evil.example:80', 'http://127.0.0.1:80/x', 'https://127.0.0.1:80']) {
    assert.equal(updateSource(server).downloads, downloads);
  }
  assert.equal(releasePage('1.2.3'), 'https://github.com/M2AF/Nebula/releases/tag/v1.2.3');
  assert.equal(releasePage('../../evil'), 'https://github.com/M2AF/Nebula/releases/latest');
});

test('an installed copy updates silently, any other copy opens the installer', () => {
  assert.deepEqual(installerLaunch('s.exe', 'C:/Apps/Nebula/Nebula.exe', { exists: () => true }).args, ['--updated', '/S', '--force-run']);
  assert.deepEqual(installerLaunch('s.exe', 'C:/build/Nebula.exe', { exists: () => false }).args, []);
});

async function fixture(t, { version = '1.1.0', body = Buffer.from('installer bytes'.repeat(5000)), digest, status = 200 } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'nebula-update-'));
  const served = { body, status, slow: false };
  const server = createServer((request, response) => {
    if (request.url === '/latest') {
      response.statusCode = served.status;
      return response.end(JSON.stringify(reply(version, { size: body.length, browser_download_url: base + '/' + installerName(version),
        digest: 'sha256:' + (digest ?? createHash('sha256').update(body).digest('hex')) })));
    }
    const from = Number(/bytes=(\d+)-/.exec(request.headers.range ?? '')?.[1] ?? 0);
    const rest = served.body.subarray(from);
    response.writeHead(from ? 206 : 200, { 'content-length': rest.length });
    if (!served.slow) return response.end(rest);
    response.write(rest.subarray(0, 1000));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  t.after(async () => { server.closeAllConnections(); server.close(); await rm(dir, { recursive: true, force: true }); });
  const stages = [];
  const make = current => new AppUpdater({ version: current, dir, source: updateSource(base), onChange: state => stages.push(state.stage) });
  return { dir, served, stages, make, file: join(dir, installerName(version)) };
}

test('check, download, verify and hand over; the new version reports success and cleans up', async t => {
  const { dir, make, file, stages } = await fixture(t);
  const updater = await make('1.0.0').init();
  assert.equal((await updater.check()).stage, 'available');
  assert.equal((await updater.download()).stage, 'ready');
  assert.ok(stages.includes('downloading'));
  assert.equal((await updater.prepare('C:/none/Nebula.exe')).file, file);
  await updater.noteHandover();
  // The next start is the new version.
  const next = await make('1.1.0').init();
  await next.cleaned;
  assert.equal(next.stage, 'updated');
  assert.deepEqual(await readdir(dir), []);
  assert.equal((await next.check(true)).stage, 'latest');
});

test('an update that did not finish is reported, and the finished download is reused', async t => {
  const { make } = await fixture(t);
  const updater = await make('1.0.0').init();
  await updater.check(); await updater.download(); await updater.noteHandover();
  const again = await make('1.0.0').init();
  assert.equal(again.stage, 'failed');
  assert.match(again.note, /did not finish/);
  assert.equal((await again.check(true)).stage, 'ready');
});

test('a download with the wrong checksum is deleted and never launched', async t => {
  const { make, file } = await fixture(t, { digest: '0'.repeat(64) });
  const updater = await make('1.0.0').init();
  await updater.check();
  assert.equal((await updater.download()).stage, 'failed');
  await assert.rejects(access(file));
  await assert.rejects(updater.prepare(), /Download the update first/);
});

test('an installer changed after the download is refused', async t => {
  const { make, file } = await fixture(t);
  const updater = await make('1.0.0').init();
  await updater.check(); await updater.download();
  const bytes = await readFile(file); bytes[0] ^= 1; await writeFile(file, bytes);
  await assert.rejects(updater.prepare(), /changed on disk/);
  await assert.rejects(access(file));
  assert.equal(updater.stage, 'failed');
});

test('a cancelled download can be continued', async t => {
  const { make, served, dir } = await fixture(t);
  const updater = await make('1.0.0').init();
  await updater.check();
  served.slow = true;
  const running = updater.download();
  for (let i = 0; i < 100 && !(await readdir(dir)).length; i++) await new Promise(resolve => setTimeout(resolve, 20));
  updater.cancel();
  assert.equal((await running).stage, 'available');
  served.slow = false;
  assert.equal((await updater.download()).stage, 'ready');
});

test('background checks stay quiet about failures; asked ones explain', async t => {
  const { make, served } = await fixture(t);
  const updater = await make('1.0.0').init();
  served.status = 500;
  const log = t.mock.method(console, 'error', () => {});
  assert.equal((await updater.check()).stage, 'idle');
  assert.equal(log.mock.callCount(), 1);
  assert.match((await updater.check(true)).note, /HTTP 500/);
  served.status = 404;
  assert.equal((await updater.check(true)).stage, 'latest');
});

test('the card appears only when there is something to do', () => {
  const view = (stage, extra) => updateView({ stage, version: '1.1.0', percent: 40, size: 236e6, note: 'n', installed: true, ...extra });
  assert.deepEqual(['idle', 'checking', 'latest', 'available', 'downloading', 'ready', 'updated', 'failed'].filter(stage => view(stage).card),
    ['available', 'downloading', 'ready', 'updated', 'failed']);
  assert.match(view('available').text, /225 MB/);
  assert.equal(view('ready').label, 'Restart to update');
  assert.match(view('ready', { installed: false }).text, /installer opens/);
  assert.equal(view('failed', { version: null }).action, 'check');
});
