import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { formatAnnotationsForAgent, resolveAnnotationColor } from './browser-annotations.mjs';
import { BrowserExtensionManager, extractZipFromCrxOrZip, readExtensionMeta } from './browser-extensions.mjs';
import { validateCall } from './tools.mjs';

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'nebula-browser-pro-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('nebula-icon.ico and nebula-icon.png exist with valid multi-size ICO structure', async () => {
  const ico = await readFile('nebula-icon.ico');
  const png = await readFile('nebula-icon.png');
  assert.equal(ico.readUInt16LE(0), 0);
  assert.equal(ico.readUInt16LE(2), 1, 'Valid ICO type');
  assert.equal(ico.readUInt16LE(4), 7, 'Contains 7 multi-resolution frames (16..256)');
  assert.deepEqual([...png.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47], 'Valid PNG signature');
});

test('browser-annotations formats highlights, selections, pins, and drawings cleanly for AI', () => {
  assert.equal(resolveAnnotationColor('cyan'), '#38bdf8');
  assert.equal(resolveAnnotationColor('#123456'), '#123456');
  assert.equal(resolveAnnotationColor('invalid', '#fde047'), '#fde047');

  const summary = formatAnnotationsForAgent({
    selection: 'Important pricing clause',
    items: [
      { type: 'highlight', author: 'user', text: 'Free under Apache 2.0', note: 'Verify license' },
      { type: 'highlight', author: 'ai', text: 'Zero VRAM usage' },
      { type: 'pin', number: 1, x: 240, y: 180, note: 'Broken button here', target: 'button "Checkout"' },
      { type: 'arrow', x: 300, y: 220, target: 'heading "Pricing"' }
    ]
  });
  assert.match(summary, /Current selected text: "Important pricing clause"/);
  assert.match(summary, /\[Highlight\] "Free under Apache 2\.0" — Note: Verify license/);
  assert.match(summary, /\[AI highlight\] "Zero VRAM usage"/);
  assert.match(summary, /\[Pin #1 at \(240, 180\)\] Broken button here \(on: button "Checkout"\)/);
  assert.match(summary, /\[Arrow pointing at at \(300, 220\)\]: heading "Pricing"/);
});

test('tools.mjs validates all new multi-tab and annotation browser tools', () => {
  validateCall('browser_tabs', {});
  validateCall('browser_new_tab', { url: 'https://example.com', active: false });
  validateCall('browser_switch_tab', { tabId: 'tab-2' });
  validateCall('browser_close_tab', { tabId: 'tab-2' });
  validateCall('browser_annotations', { tabId: 'tab-1' });
  validateCall('browser_highlight', { text: 'hello world', color: 'cyan', note: 'Key point' });
  validateCall('browser_observe', { visual: true, tabId: 'tab-1' });
  validateCall('browser_read', { offset: 0, tabId: 'tab-2' });
  assert.throws(() => validateCall('browser_highlight', { text: 'a' }), /Invalid tool arguments/);
  assert.throws(() => validateCall('browser_switch_tab', {}), /Invalid tool arguments/);
});

test('browser-extensions unpacks CRX3/ZIP, resolves _locales, and manages lifecycle cleanly', async t => {
  const dir = await tempDir(t);
  const extSrc = join(dir, 'sample-ext');
  await mkdir(join(extSrc, '_locales', 'en'), { recursive: true });
  await writeFile(join(extSrc, 'manifest.json'), JSON.stringify({
    manifest_version: 3,
    name: '__MSG_appName__',
    version: '1.2.3',
    default_locale: 'en',
    description: 'Sample test extension',
    action: { default_popup: 'popup.html' }
  }));
  await writeFile(join(extSrc, '_locales', 'en', 'messages.json'), JSON.stringify({
    appName: { message: 'Nebula Helper' }
  }));
  await writeFile(join(extSrc, 'popup.html'), '<!doctype html><h1>Popup</h1>');

  const meta = await readExtensionMeta(extSrc);
  assert.equal(meta.name, 'Nebula Helper');
  assert.equal(meta.version, '1.2.3');
  assert.equal(meta.popupPath, 'popup.html');

  // Wrap as CRX3 and verify extractZipFromCrxOrZip + installFromArchive
  const zip = zipSync({
    'manifest.json': strToU8(JSON.stringify({ manifest_version: 3, name: 'CRX Demo', version: '2.0.0', action: { default_popup: 'p.html' } })),
    'p.html': strToU8('<!doctype html><p>Hi</p>')
  });
  const header = new Uint8Array(12 + 8);
  header.set([0x43, 0x72, 0x32, 0x34]); // "Cr24"
  new DataView(header.buffer).setUint32(4, 3, true);
  new DataView(header.buffer).setUint32(8, 8, true);
  const crx = new Uint8Array(header.length + zip.length);
  crx.set(header, 0);
  crx.set(zip, header.length);
  const extracted = extractZipFromCrxOrZip(crx);
  assert.equal(extracted[0], 0x50);
  assert.equal(extracted[1], 0x4b);

  const crxFile = join(dir, 'demo.crx');
  await writeFile(crxFile, crx);

  const loaded = new Map();
  let seq = 0;
  const fakeScope = {
    extensions: {
      loadExtension: async d => { const id = 'rt-' + (++seq); loaded.set(id, d); return { id }; },
      removeExtension: id => { loaded.delete(id); },
      getAllExtensions: () => [...loaded.keys()].map(id => ({ id }))
    }
  };

  const mgr = await new BrowserExtensionManager({
    registryFile: join(dir, 'ext-reg.json'),
    storeDir: join(dir, 'managed-exts')
  }).loadRegistry();

  let list = await mgr.installFromFolder(extSrc, fakeScope, { copy: false, source: 'unpacked' });
  assert.equal(list.length, 1);
  assert.equal(list[0].loaded, true);
  assert.equal(list[0].name, 'Nebula Helper');

  list = await mgr.installFromArchive(crxFile, fakeScope);
  assert.equal(list.length, 2);
  assert.equal(list[1].name, 'CRX Demo');
  assert.equal(list[1].managed, true);

  // Toggle disable & re-enable
  list = await mgr.setEnabled(list[0].id, false, fakeScope);
  assert.equal(list[0].enabled, false);
  assert.equal(list[0].loaded, false);

  // Remove unmanaged extension leaves user source folder intact; managed CRX folder is deleted
  const managedDir = list[1].dir;
  await mgr.remove(list[0].id, fakeScope);
  assert.ok(await stat(extSrc), 'Unpacked external folder preserved on remove');
  await mgr.remove(list[1].id, fakeScope);
  await assert.rejects(stat(managedDir), /ENOENT/);
});
