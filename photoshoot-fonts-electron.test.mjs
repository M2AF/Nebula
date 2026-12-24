// The font panel in a real Electron window: Photoshoot's own protocol and CSP, a sandboxed frame, real font files, IndexedDB and a
// restart. The editor around it is a small stand-in; the network is replaced by local files, so this runs offline.
// Needs electron and playwright. In a worktree without node_modules, point NEBULA_DEPS at a checkout that has them.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {cp, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {deflateSync} from 'node:zlib';

const here = fileURLToPath(new URL('.', import.meta.url)), shots = process.env.NEBULA_FONT_SHOTS;
let deps = null;
for (const base of [here, process.env.NEBULA_DEPS && join(process.env.NEBULA_DEPS, '/')].filter(Boolean)) try { const require = createRequire(join(base, 'x.js')); deps ??= {electronPath: require('electron'), electron: require('playwright')._electron}; } catch { /* try the next place */ }

const mainSource = `
import {app, BrowserWindow, ipcMain, protocol} from 'electron';
import {readFile} from 'node:fs/promises';
const {installPhotoshootProtocol} = await import(process.env.FONT_REPO + 'photoshoot-protocol.mjs'), {createFontHost} = await import(process.env.FONT_REPO + 'native/margin-photoshoot/js/fonts/host.mjs');
app.setPath('userData', process.env.FONT_PROFILE); globalThis.fontTest = {online: true, requests: [], installed: true, delay: 0};
protocol.registerSchemesAsPrivileged([{scheme: 'nebula-photoshoot', privileges: {standard: true, secure: true, supportFetchAPI: true}}]);
const host = createFontHost({fetch: async url => {
  fontTest.requests.push(url); if (fontTest.delay) await new Promise(r => setTimeout(r, fontTest.delay)); if (!fontTest.online) throw TypeError('offline');
  const file = /\\/files\\/([a-z0-9-]+\\.woff2)$/.exec(url)?.[1]; try { return new Response(await readFile(process.env.FONT_FILES + file)); } catch { return new Response('', {status: 404}); }
}});
ipcMain.handle('fonts', (_event, action, data) => action === 'font-installed' && !fontTest.installed ? Promise.reject(Error('Unknown Photoshoot action.')) : host.handle(action, data));
app.whenReady().then(async () => {
  await installPhotoshootProtocol(protocol, {root: process.env.FONT_ROOT});
  const win = new BrowserWindow({width: 760, height: 900, x: -3000, y: 0, show: false, webPreferences: {preload: process.env.FONT_PRELOAD, sandbox: true, contextIsolation: true, backgroundThrottling: false}}); win.showInactive();
  await win.loadFile(process.env.FONT_PAGE);
});
app.on('window-all-closed', () => app.quit());`;
const preload = `const {contextBridge, ipcRenderer} = require('electron'); contextBridge.exposeInMainWorld('host', (action, data) => ipcRenderer.invoke('fonts', action, data));`;
const outer = `<!doctype html><style>html,body,iframe{margin:0;width:100%;height:100%;border:0;display:block;overflow:hidden}</style><iframe id="frame" src="nebula-photoshoot://app/fonts-harness.html" sandbox="allow-scripts allow-same-origin allow-modals"></iframe><script>
addEventListener('message', async event => { const frame = document.getElementById('frame'), data = event.data; if (event.source !== frame.contentWindow || !data?.photoshoot || data.type !== 'request') return;
  const reply = extra => frame.contentWindow.postMessage({nebulaPhotoshoot: true, type: 'reply', id: data.id, ...extra}, 'nebula-photoshoot://app');
  try { reply({value: await host(data.action, data)}); } catch (error) { reply({error: String(error.message).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}); } });</script>`;
const page = `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="photoshoot.css"><link rel="stylesheet" href="js/fonts/styles.css"><script type="module" src="fonts-harness.js"></script><body style="display:flex;flex-direction:row"><aside class="ps-easy" style="width:270px"><div class="ps-easy-body" id="panel"></div></aside><canvas id="c" width="460" height="300"></canvas>`;
// Stand-in for the editor: one text layer, undo steps, and a panel that is rebuilt after each commit, as app.js does.
const harness = `import {prepareFonts, mountFonts, fontNames, fontStackFor, library} from './js/fonts/index.js';
const c = document.getElementById('c').getContext('2d'), log = [], undo = []; let cleanup = null, base = null;
let layer = {id: 't', type: 'text', text: 'Summer Nights', font: 'Inter, system-ui, sans-serif', weight: 700, italic: false, size: 60};
const draw = () => { c.fillStyle = '#17141f'; c.fillRect(0, 0, 460, 300); c.fillStyle = '#fff'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.font = (layer.italic ? 'italic ' : '') + layer.weight + ' ' + layer.size + 'px ' + layer.font; c.fillText(layer.text, 230, 150); };
function mount() { cleanup?.(); cleanup = mountFonts(document.getElementById('panel'), {layer, preview: patch => { log.push(['preview', patch]); base ??= layer; layer = {...layer, ...patch}; draw(); }, cancel: () => { log.push(['cancel']); if (base) { layer = base; base = null; } draw(); },
  commit: patch => { log.push(['commit', patch]); undo.push(base || layer); layer = {...(base || layer), ...patch}; base = null; draw(); mount(); }}); }
window.t = {prepareFonts, fontNames, fontStackFor, library, log, undo, get layer() { return layer; }, set(patch) { layer = {...layer, ...patch}; base = null; draw(); mount(); }, unmount() { cleanup(); cleanup = null; },
  width: (font, weight = 400) => { c.save(); c.font = weight + ' 60px ' + font; const w = c.measureText('Summer Nights').width; c.restore(); return Math.round(w); }, faces: () => [...document.fonts].map(f => f.family.replace(/"/g, '') + ' ' + f.weight)};
window.missing = await prepareFonts({layers: [layer]}); draw(); mount(); window.ready = true;`;
function toWoff(ttf) { // repackage a TrueType file as WOFF
  const count = ttf.readUInt16BE(4), head = Buffer.alloc(44 + count * 20), parts = []; let offset = head.length, plain = 12 + count * 16; head.write('wOFF'); ttf.copy(head, 4, 0, 4); head.writeUInt16BE(count, 12);
  for (let i = 0; i < count; i++) { const at = 12 + i * 16, start = ttf.readUInt32BE(at + 8), length = ttf.readUInt32BE(at + 12), data = ttf.subarray(start, start + length), packed = deflateSync(data), body = packed.length < length ? packed : data, pad = Buffer.alloc((4 - body.length % 4) % 4), o = 44 + i * 20;
    ttf.copy(head, o, at, at + 4); head.writeUInt32BE(offset, o + 4); head.writeUInt32BE(body.length, o + 8); head.writeUInt32BE(length, o + 12); ttf.copy(head, o + 16, at + 4, at + 8); parts.push(body, pad); offset += body.length + pad.length; plain += (length + 3) & ~3; }
  head.writeUInt32BE(offset, 8); head.writeUInt32BE(plain, 16); return Buffer.concat([head, ...parts]);
}

test('font panel in Electron', {skip: deps ? false : 'electron and playwright are not installed here (set NEBULA_DEPS)', timeout: 120000}, async root => {
  // Steps share one window, so after a failure the rest would only wait for things that never come.
  let failed = false; const t = {test: (name, run) => root.test(name, {timeout: 25000, skip: failed && 'an earlier step failed'}, async () => { try { await run(); } catch (error) { failed = true; throw error; } })};
  const dir = await mkdtemp(join(tmpdir(), 'nebula-font-panel-')), files = join(dir, 'root'), editor = join(files, 'native', 'margin-photoshoot'), errors = []; let app;
  const file = (name, text) => writeFile(join(dir, name), text).then(() => join(dir, name));
  const launch = async () => {
    const env = {...process.env, FONT_REPO: pathToFileURL(here).href, FONT_FILES: join(here, 'native/margin-photoshoot/assets/fonts/files/'), FONT_PROFILE: join(dir, 'profile'), FONT_ROOT: files, FONT_PRELOAD: join(dir, 'preload.cjs'), FONT_PAGE: join(dir, 'outer.html')}; delete env.ELECTRON_RUN_AS_NODE;
    app = await deps.electron.launch({executablePath: deps.electronPath, args: [join(dir, 'main.mjs')], env}); const win = await app.firstWindow(); win.context().setDefaultTimeout(5000);
    win.on('pageerror', e => errors.push(e.message)); win.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await win.waitForSelector('#frame'); let frame; for (let i = 0; !frame && i < 100; i++) { frame = win.frames().find(f => f.url().includes('fonts-harness')); if (!frame) await win.waitForTimeout(50); }
    await frame.waitForFunction(() => window.ready, null, {timeout: 15000}); return {win, frame};
  };
  const shot = async (win, name) => { if (shots) { await mkdir(shots, {recursive: true}); await win.screenshot({path: join(shots, name + '.png')}); } };
  const host = patch => app.evaluate((_electron, p) => { Object.assign(globalThis.fontTest, p); if (p.requests) globalThis.fontTest.requests = []; return null; }, patch), requests = () => app.evaluate(() => globalThis.fontTest.requests);
  try {
    await mkdir(files, {recursive: true}); await cp(join(here, 'native/margin-photoshoot'), editor, {recursive: true});
    // Yellowtail and Cinzel play fonts that are not bundled: the "network" serves their real files.
    const catalog = join(editor, 'js/fonts/catalog.js'); await writeFile(catalog, (await readFile(catalog, 'utf8')).replace(/^(  \{"id":"(?:yellowtail|cinzel)".*?),"here":\[[^\]]*\]/gm, '$1'));
    await Promise.all([file('main.mjs', mainSource), file('preload.cjs', preload), file('outer.html', outer), writeFile(join(editor, 'fonts-harness.html'), page), writeFile(join(editor, 'fonts-harness.js'), harness)]);
    let {win, frame} = await launch(); const panel = frame.locator('.mf-fonts'), pick = name => frame.locator('.mf-pick', {has: frame.locator('.mf-name', {hasText: new RegExp('^' + name)})}).first();
    const search = async text => { await frame.locator('.mf-search input').fill(text); await frame.waitForTimeout(200); };

    await t.test('opens small, loads nothing it does not need, and fits 270 px', async () => {
      assert.deepEqual(await frame.evaluate(() => window.missing), []); assert.equal(await frame.locator('.mf-browser').count(), 0); assert.deepEqual(await requests(), []);
      await shot(win, '1-closed'); await frame.locator('.mf-current').click(); await frame.locator('.mf-row').first().waitFor(); await frame.locator('.mf-ready').nth(3).waitFor();
      assert.equal(await panel.evaluate(el => el.scrollWidth <= el.clientWidth && [...el.querySelectorAll('.mf-views button,.mf-cat-grid button')].every(b => b.scrollWidth <= b.clientWidth + 1)), true, 'nothing is cut off');
      assert.ok(await frame.evaluate(() => document.fonts.size) < 40, 'only visible fonts are loaded'); await shot(win, '2-browser');
    });
    await t.test('hovering previews on the canvas and leaving restores the original', async () => {
      await search('mr dafoe'); const before = await frame.evaluate(() => ({log: t.log.length, layer: t.layer})); await pick('Mr Dafoe').hover();
      await frame.waitForFunction(() => t.layer.font.includes('Mr Dafoe')); assert.equal(await frame.evaluate(() => t.layer.weight), 400, 'no fake bold for a one-weight script'); await shot(win, '3-hover');
      await win.mouse.move(700, 800); await frame.waitForFunction(font => t.layer.font === font, before.layer.font); assert.deepEqual(await frame.evaluate(n => t.log.slice(n).map(e => e[0]), before.log), ['preview', 'cancel']); assert.equal(await frame.evaluate(() => t.undo.length), 0);
    });
    await t.test('a preview that is still downloading never lands after the pointer has left', async () => {
      await host({delay: 500, requests: true}); await search('cinzel'); const n = await frame.evaluate(() => t.log.length); await pick('Cinzel').hover(); await frame.waitForTimeout(250); await win.mouse.move(700, 800); await frame.waitForTimeout(700);
      assert.deepEqual(await frame.evaluate(n => t.log.slice(n), n), []); await host({delay: 0});
    });
    await t.test('choosing a font waits for its file and makes one undo step', async () => {
      await search('yellowtail'); const fallback = await frame.evaluate(() => t.width('"Nope Nope", cursive')); await pick('Yellowtail').click(); await frame.waitForFunction(() => t.undo.length === 1);
      assert.equal(await frame.evaluate(() => t.layer.font), '"Yellowtail", cursive'); assert.notEqual(await frame.evaluate(() => t.width('"Yellowtail", cursive')), fallback); assert.equal(await frame.evaluate(() => t.log.filter(e => e[0] === 'commit').length), 1);
      assert.equal(await frame.locator('.mf-browser').count(), 1, 'the browser stays open after the panel is rebuilt'); assert.equal(await frame.locator('.mf-search input').inputValue(), 'yellowtail');
      assert.ok((await requests()).every(url => url.startsWith('https://cdn.jsdelivr.net/npm/@fontsource')));
    });
    await t.test('keyboard: arrows preview, Escape restores, Enter applies and keeps focus', async () => {
      await search('mo'); await frame.locator('.mf-search input').press('ArrowDown'); await frame.waitForFunction(() => t.layer.font.includes('Molle') && t.layer.italic); await win.keyboard.press('Escape'); await frame.waitForFunction(() => t.layer.font.includes('Yellowtail'));
      await win.keyboard.press('ArrowDown'); await frame.waitForFunction(() => t.layer.font.includes('Monoton') && !t.layer.italic); await win.keyboard.press('Enter'); await frame.waitForFunction(() => t.undo.length === 2);
      assert.equal(await frame.evaluate(() => document.activeElement?.dataset.key), 'lib:monoton');
    });
    await t.test('weight and italic controls', async () => {
      await search('montserrat'); await pick('Montserrat').click(); await frame.waitForFunction(() => t.undo.length === 3); const slider = frame.locator('.mf-weight input'); assert.equal(await slider.getAttribute('max'), '900');
      await slider.evaluate(el => { el.value = 850; el.dispatchEvent(new Event('input', {bubbles: true})); }); assert.equal(await frame.evaluate(() => t.layer.weight), 850); assert.equal(await frame.evaluate(() => t.undo.length), 3, 'dragging is a preview');
      await slider.evaluate(el => el.dispatchEvent(new Event('change', {bubbles: true}))); await frame.waitForFunction(() => t.undo.length === 4); assert.ok(await frame.evaluate(() => t.width('"Montserrat"', 850) > t.width('"Montserrat"', 200)));
      await frame.locator('.mf-italic').click(); await frame.waitForFunction(() => t.layer.italic === true && t.undo.length === 5); await frame.locator('.mf-italic').click(); await frame.waitForFunction(() => t.layer.italic === false);
    });
    await t.test('saved, recent, categories and pairings', async () => {
      await search('rye'); await frame.locator('.mf-star').first().click(); await frame.locator('[data-view=saved]').click(); await search(''); assert.deepEqual(await frame.locator('.mf-list .mf-name>span:first-child').allTextContents(), ['Rye']);
      await frame.locator('[data-view=recent]').click(); assert.deepEqual((await frame.locator('.mf-list .mf-name>span:first-child').allTextContents()).slice(0, 3), ['Montserrat', 'Monoton', 'Yellowtail']);
      await frame.locator('[data-view=all]').click(); await frame.locator('[data-cat=gothic]').click(); await frame.locator('.mf-ready').first().waitFor(); assert.ok(await frame.locator('.mf-row').count() >= 12); await frame.waitForTimeout(500); await shot(win, '4-gothic'); await frame.locator('.mf-cat-on').click();
      await frame.locator('.mf-details summary').first().click(); await frame.locator('.mf-pair button').first().waitFor(); assert.ok(await frame.locator('.mf-pair').count() >= 1); await frame.locator('.mf-pairs').scrollIntoViewIfNeeded(); await frame.waitForTimeout(300); await shot(win, '5-pairs'); await frame.locator('.mf-details summary').first().click();
    });
    await t.test('uploads: real font files are added, duplicates noticed, damaged files explained', async () => {
      await frame.locator('[data-view=mine]').click(); const input = frame.locator('.mf-file'), woff2 = await readFile(join(here, 'native/margin-photoshoot/assets/fonts/files/shrikhand-latin-400-normal.woff2')), files = [{name: 'whatever.woff2', mimeType: 'font/woff2', buffer: woff2}];
      const ttfPath = join(process.env.SystemRoot || '', 'Fonts', 'georgiab.ttf'), ttf = existsSync(ttfPath) ? await readFile(ttfPath) : null; if (ttf) files.push({name: 'g.ttf', mimeType: 'font/ttf', buffer: ttf}, {name: 'g.woff', mimeType: 'font/woff', buffer: toWoff(ttf)});
      await input.setInputFiles(files); await frame.waitForFunction(() => /Added/.test(document.querySelector('.mf-notice').textContent)); const names = await frame.locator('.mf-list .mf-name>span:first-child').allTextContents();
      assert.ok(names.includes('Shrikhand (yours)'), names.join()); if (ttf) assert.deepEqual(names.filter(n => n.startsWith('Georgia')).sort(), ['Georgia', 'Georgia (2)']); await frame.waitForTimeout(300); await shot(win, '6-uploads');
      await input.setInputFiles([files[0], {name: 'fake.ttf', mimeType: 'font/ttf', buffer: Buffer.from('this is not a font at all')}, {name: 'cut.woff2', mimeType: 'font/woff2', buffer: woff2.subarray(0, 9000)}]);
      await frame.waitForFunction(() => /already/.test(document.querySelector('.mf-notice').textContent)); const text = await frame.locator('.mf-notice').textContent(); assert.match(text, /fake\.ttf: This is not/); assert.match(text, /cut\.woff2: This font is damaged/); assert.equal(await frame.locator('.mf-list .mf-row').count(), names.length);
      await pick('Shrikhand').click(); await frame.waitForFunction(() => t.layer.font === '"Shrikhand (yours)", sans-serif');
    });
    await t.test('installed fonts come from the host, with a fallback when it cannot say', async () => {
      await frame.locator('[data-view=pc]').click(); await frame.locator('.mf-list .mf-row').first().waitFor({timeout: 20000}); assert.ok(await frame.evaluate(() => t.library.installed().complete)); await shot(win, '7-pc');
    });
    await t.test('nothing breaks the frame’s security policy, and cleanup leaves nothing behind', async () => {
      await frame.locator('[data-view=all]').click(); await search('bangers'); await pick('Bangers').hover(); await frame.waitForFunction(() => t.layer.font.includes('Bangers')); await frame.evaluate(() => t.unmount());
      assert.equal(await frame.evaluate(() => t.layer.font), '"Shrikhand (yours)", sans-serif', 'closing the panel cancels a preview'); assert.equal(await frame.locator('#panel').evaluate(el => el.childElementCount), 0); assert.deepEqual(errors, []);
    });

    if (failed) return;
    await app.close(); ({win, frame} = await launch()); await host({online: false, installed: false, requests: true});
    await t.test('after a restart without internet: saved and uploaded fonts still draw', async () => {
      const result = await frame.evaluate(() => t.prepareFonts({layers: ['"Yellowtail", cursive', '"Shrikhand (yours)", sans-serif', '"Lobster", cursive', '"American Years", cursive', '"Poppins", sans-serif'].map(font => ({type: 'text', font, weight: 400, text: 'Summer Nights'}))}));
      assert.deepEqual(result.sort(), ['American Years', 'Poppins']); const faces = await frame.evaluate(() => t.faces()); for (const name of ['Yellowtail 400', 'Shrikhand (yours) 400', 'Lobster 400']) assert.ok(faces.includes(name), faces.join());
      assert.ok((await requests()).every(url => url.includes('poppins'))); await frame.locator('.mf-current').click(); await frame.locator('[data-view=saved]').click(); assert.deepEqual(await frame.locator('.mf-list .mf-name>span:first-child').allTextContents(), ['Rye']);
    });
    await t.test('a missing font can be replaced or supplied', async () => {
      await frame.evaluate(() => t.set({font: '"American Years", cursive'})); await frame.locator('.mf-missing').waitFor(); assert.match(await frame.locator('.mf-missing').textContent(), /American Years isn’t on this computer/); await frame.waitForTimeout(300); await shot(win, '8-missing');
      await frame.locator('.mf-missing .mf-actions button').last().click(); await frame.waitForFunction(() => !t.layer.font.includes('American')); assert.equal(await frame.locator('.mf-missing').count(), 0);
      await frame.evaluate(() => t.set({font: '"Shrikhand (2)", serif'})); await frame.locator('.mf-missing').waitFor(); await frame.locator('.mf-missing button', {hasText: 'Add its file'}).evaluate(b => { HTMLInputElement.prototype.click = () => {}; b.click(); });
      const bytes = await readFile(join(here, 'native/margin-photoshoot/assets/fonts/files/shrikhand-latin-400-normal.woff2')); await frame.locator('.mf-file').setInputFiles([{name: 'Shrikhand.woff2', mimeType: 'font/woff2', buffer: bytes}]); await frame.waitForFunction(() => !document.querySelector('.mf-missing')); assert.equal(await frame.evaluate(() => t.layer.font), '"Shrikhand (2)", sans-serif');
    });
    await t.test('offline: a library font that was never downloaded explains itself', async () => {
      await frame.evaluate(() => t.set({font: '"Poppins", sans-serif'})); await frame.locator('.mf-missing', {hasText: 'has to be downloaded once'}).waitFor(); await frame.locator('[data-view=pc]').click(); await frame.locator('.mf-list .mf-row').first().waitFor(); assert.equal(await frame.evaluate(() => t.library.installed().complete), false); assert.deepEqual(errors, []);
      assert.equal(await frame.evaluate(() => t.fontStackFor('pacifico')), '"Pacifico", cursive'); assert.ok((await frame.evaluate(() => t.fontNames())).length >= 247);
    });
  } finally { await app?.close().catch(() => {}); await rm(dir, {recursive: true, force: true, maxRetries: 5}).catch(() => {}); }
});
