// End-to-end check of Margin Photoshoot in a real Nebula window on an isolated profile (never the user's).
// Source by default; set NEBULA_PC_EXECUTABLE to a packaged Nebula.exe for the shipped build.
import {_electron as electron} from 'playwright';
import {createServer} from 'node:http';
import {cp, mkdtemp, mkdir, writeFile, readFile, stat, rm} from 'node:fs/promises';
import {basename, join, resolve, sep} from 'node:path';
import {tmpdir} from 'node:os';
import {deflateSync, crc32} from 'node:zlib';
import assert from 'node:assert/strict';
import {migrateWorkspace} from './workspace-state.mjs';
import {normalizeSettings} from './ollama.mjs';
import {openLayerSet} from './image-layers.mjs';
import { checkDir } from './check-output.mjs';

function png(width, height, pixel) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) { raw[y * (width * 4 + 1)] = 0; for (let x = 0; x < width; x++) raw.set(pixel(x, y), y * (width * 4 + 1) + 1 + x * 4); }
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body)); return Buffer.concat([len, body, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const pngFile = (...args) => png(...args);
const pngSize = bytes => ({width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20)});

const variant = process.env.NEBULA_PC_EXECUTABLE ? 'packaged' : 'source';
const navigationOnly = !!process.env.NEBULA_PHOTOSHOOT_NAV_ONLY;
const out = checkDir('photoshoot'); await mkdir(out, {recursive: true});
const profile = await mkdtemp(join(tmpdir(), 'nebula-photoshoot-')), workspace = join(profile, 'workspace'); await mkdir(workspace);
const fixture = join(workspace, 'sunset.png');
await writeFile(fixture, png(640, 400, (x, y) => { const d = Math.hypot(x - 420, y - 180); return d < 90 ? [255, 214, 60, 255] : [Math.round(40 + x / 4), Math.round(30 + y / 3), Math.round(160 - y / 4), 255]; }));
const original = await readFile(fixture);
let inference = 0;
const server = createServer(async (req, res) => { for await (const _ of req) {} if (req.url === '/api/chat') inference++; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(req.url === '/api/version' ? {version: '0.40.21'} : req.url === '/api/tags' ? {models: [{name: 'gemma4:12b'}]} : req.url === '/api/ps' ? {models: []} : {done: true})); });
await new Promise(r => server.listen(0, '127.0.0.1', r)); const host = 'http://127.0.0.1:' + server.address().port;
const state = migrateWorkspace(); state.settings = normalizeSettings({pcAssistantEnabled: false, setupDone: true, ollamaAutoStart: false, ollamaUrl: host, comfyUrl: host, swarmWorkers: 0}); state.chats[0].folder = workspace;
await writeFile(join(profile, 'workspace-v2.json'), JSON.stringify(state));
// The packaged app runs Photoshoot as an installed add-on (source runs it from the tree): copy this PC's install into the throwaway profile.
if (process.env.NEBULA_PC_EXECUTABLE) await cp(join(process.env.APPDATA || '', 'Gemma Harness', 'addons', 'margin-photoshoot'), join(profile, 'addons', 'margin-photoshoot'), {recursive: true});
const launch = () => electron.launch({...(process.env.NEBULA_PC_EXECUTABLE ? {executablePath: process.env.NEBULA_PC_EXECUTABLE, args: []} : {args: [resolve('desktop.mjs')]}), env: {...process.env, GEMMA_HARNESS_USER_DATA: profile, GEMMA_HARNESS_OUTPUT_ROOT: join(profile, 'generated'), OLLAMA_HOST: host}});
const errors = [], results = {};
let app;
const settle = frame => frame.locator('body').evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
const ps = (frame, fn) => frame.locator('body').evaluate(fn);
// Wait for the renderer to finish starting: clicking the Apps button earlier hits a startup race in the host
// (layout() before its declarations), which is not Photoshoot's to fix here.
const ready = page => page.waitForFunction(() => !!window.workspace && document.getElementById('chat-list')?.children.length > 0, null, {timeout: 30000});
async function openPhotoshoot(page) {
  await page.locator('#toggle-apps').click(); await page.locator('#toggle-photoshoot').click();
  const frame = page.frameLocator('#photoshoot-frame'); await frame.locator('.ps-header').waitFor({timeout: 20000});
  await page.waitForFunction(() => document.getElementById('photoshoot-frame').contentWindow && true); return frame;
}
try {
  app = await launch(); let page = await app.firstWindow();
  page.on('pageerror', e => errors.push(e.message)); page.on('console', m => { // desktop.html already has two inline style attributes its own CSP reports (present before Photoshoot).
    if (m.type() === 'error' && !(m.location().url.endsWith('/desktop.html') && m.text().startsWith('Applying inline style'))) errors.push('console: ' + m.location().url + ' ' + m.text().slice(0, 90)); });
  await ready(page); await page.setViewportSize({width: 1440, height: 900});
  assert.equal(await page.locator('#toggle-photoshoot').evaluate(el => el.hidden), false, 'Photoshoot tile is offered');
  let frame = await openPhotoshoot(page);
  await frame.locator('#start').waitFor(); assert.equal(await page.locator('.work>.section-title').isVisible(), false, 'no duplicate host heading');
  assert.equal(await frame.locator('.ps-header').count(), 1);
  await page.screenshot({path: join(out, variant + '-start.png')});

  // Isolation: no Node, no Nebula bridge, no reach into the host page.
  assert.deepEqual(await ps(frame, () => ({node: typeof require, workspace: typeof window.workspace})), {node: 'undefined', workspace: 'undefined'});
  await assert.rejects(ps(frame, () => parent.document.title));

  // Exercise real resource loading inside the sandbox, including the frame CSP.
  results.library = await ps(frame, async () => {
    const {extensions} = await import('./js/paint/extensions.js');
    const categories = await extensions.elements.loadAllCategories();
    const font = await extensions.fonts.fontStackFor('Lobster');
    const missing = await extensions.fonts.prepareFonts({layers:[{type:'text',font,text:'Margin',weight:400}]});
    return {items:categories.reduce((n,c)=>n+c.items.length,0),font,missing};
  });
  assert.ok(results.library.items >= 318);
  assert.match(results.library.font,/Lobster/);
  assert.deepEqual(results.library.missing,[]);

  // Open through the native dialog (mocked to the fixture).
  const exported = join(profile, 'generated', 'Files', 'sunset-edit'); await mkdir(join(profile, 'generated', 'Files'), {recursive: true});
  await app.evaluate(({dialog}, paths) => { globalThis.photoDialogs = []; dialog.showOpenDialog = async (_w, options) => { globalThis.photoDialogs.push(options); return {filePaths: [paths.fixture]}; }; dialog.showSaveDialog = async (_w, options) => { globalThis.photoDialogs.push(options); return {filePath: globalThis.photoSaveTarget || paths.exported}; }; }, {fixture, exported});
  await frame.locator('#start-open').click();
  await frame.locator('#start').waitFor({state: 'hidden'});
  let s = await ps(frame, () => { const d = window.photoshoot.doc(); return {w: d.width, h: d.height, layers: d.layers.length, name: d.name}; });
  assert.deepEqual(s, {w: 640, h: 400, layers: 1, name: 'sunset'}); await settle(frame);
  await page.screenshot({path: join(out, variant + '-1440-open.png')});

  // Canvas navigation: pan far offscreen, recover with native scrollbars, and retain view/edit state.
  if (navigationOnly) {
    await frame.locator('#toggle-easy').click();
    const viewState = () => ps(frame, () => { const t = window.photoshoot.tabs[window.photoshoot.state().active]; return {...t.view, dirty: t.history.dirty}; });
    await settle(frame);
    await ps(frame, () => document.getElementById('view').dispatchEvent(new WheelEvent('wheel', {deltaX: 1600, deltaY: 1200, bubbles: true, cancelable: true})));
    await settle(frame); const offscreen = await viewState();
    assert.ok(offscreen.x < -1000 && offscreen.y < -700);
    const rails = await ps(frame, () => ['pan-x', 'pan-y'].map(id => { const e = document.getElementById(id), r = e.getBoundingClientRect(); return {width: r.width, height: r.height, range: id === 'pan-x' ? e.scrollWidth - e.clientWidth : e.scrollHeight - e.clientHeight}; }));
    assert.ok(rails.every(r => r.width >= 16 && r.height >= 16 && r.range > 500), 'visible two-axis scrollbars');
    // Native scroll offsets must update drawing coordinates, without moving layers or marking an edit.
    await ps(frame, () => { const d = window.photoshoot.doc(), v = window.photoshoot.tabs[window.photoshoot.state().active].view, vp = document.getElementById('viewport'); document.getElementById('pan-x').scrollLeft = (vp.clientWidth + d.width * v.zoom) / 2; document.getElementById('pan-y').scrollTop = (vp.clientHeight + d.height * v.zoom) / 2; });
    await settle(frame); await settle(frame); const recovered = await viewState();
    assert.ok(recovered.x > offscreen.x + 500 && recovered.y > offscreen.y + 500); assert.equal(recovered.dirty, offscreen.dirty);
    const centered = await ps(frame, () => { const d = window.photoshoot.doc(), v = window.photoshoot.tabs[window.photoshoot.state().active].view, e = document.getElementById('viewport'); return Math.abs(v.x + d.width * v.zoom / 2 - e.clientWidth / 2) < 1 && Math.abs(v.y + d.height * v.zoom / 2 - e.clientHeight / 2) < 1; });
    assert.ok(centered, 'scrollbar offsets recenter an offscreen image');
    await frame.locator('#zoom-level').click(); await settle(frame); const fitted = await viewState();
    assert.ok(fitted.fitted); await settle(frame); assert.ok((await viewState()).fitted, 'scroll sync must not clear fit mode');
    // Scrollbars respond to keyboard input and remain synced when zoom changes.
    await frame.locator('#pan-x').focus(); await frame.locator('#pan-x').press('ArrowRight');
    await frame.locator('body').evaluate(() => new Promise(r => setTimeout(r, 250)));
    assert.ok((await viewState()).x < fitted.x - 1, 'keyboard horizontal pan');
    const beforeClick = await viewState(), railBox = await frame.locator('#pan-y').boundingBox();
    await page.mouse.click(railBox.x + railBox.width / 2, railBox.y + railBox.height - 25);
    await frame.locator('body').evaluate(() => new Promise(r => setTimeout(r, 250)));
    assert.ok((await viewState()).y < beforeClick.y - 1, 'native vertical scrollbar track pans canvas');
    await frame.locator('#zoom-in').click(); await settle(frame); assert.ok((await viewState()).zoom > fitted.zoom);
    await frame.locator('#zoom-level').click();
    await frame.locator('button[data-tool=move]').press('Escape');
    results.navigation = {offscreen, recovered, rails};
    results.options = [];
    for (const width of [1920, 1100, 860]) {
      await page.setViewportSize({width, height: 900});
      for (const tool of ['move', 'brush', 'crop']) {
        await frame.locator('button[data-tool=' + tool + ']').click(); await settle(frame);
        const options = await ps(frame, () => { const e = document.getElementById('options'), v = document.getElementById('viewport'); return {height: e.clientHeight, width: e.clientWidth, scrollHeight: e.scrollHeight, scrollWidth: e.scrollWidth, viewportHeight: v.clientHeight}; });
        assert.ok(options.scrollWidth <= options.width && options.scrollHeight <= options.height, 'tool options fit: ' + JSON.stringify({width, tool, ...options}));
        assert.ok(options.viewportHeight > 100); results.options.push({windowWidth: width, tool, ...options});
        if (tool === 'crop') await frame.getByRole('button', {name: 'Cancel', exact: true}).click();
      }
      await frame.locator('button[data-tool=move]').click(); await settle(frame);
      await frame.locator('#zoom-level').click(); await settle(frame);
      const center = await ps(frame, () => { const v = window.photoshoot.tabs[window.photoshoot.state().active].view, d = window.photoshoot.doc(), e = document.getElementById('viewport'); return {x: v.x + d.width * v.zoom / 2 - e.clientWidth / 2, y: v.y + d.height * v.zoom / 2 - e.clientHeight / 2}; });
      assert.ok(Math.abs(center.x) < 1 && Math.abs(center.y) < 1, 'fit remains centered after wrapping: ' + JSON.stringify(center));
      await page.screenshot({path: join(out, variant + '-navigation-' + width + '.png')});
    }
    assert.ok(results.options.find(o => o.windowWidth === 860 && o.tool === 'move').height > results.options.find(o => o.windowWidth === 1920 && o.tool === 'move').height, 'hint grows only when wrapping needs space');
    console.log('Navigation and adaptive options:', JSON.stringify(results));
    if (process.env.NEBULA_PHOTOSHOOT_REVIEW) { console.log('Screenshots ready for review:', out); await new Promise(r => setTimeout(r, 45000)); }
  }
  if (!navigationOnly) {
  // Easy panel: Adjust slider is one undo step; filter tiles apply a full look.
  await frame.locator('[data-easy=adjust]').click(); await frame.locator('input[data-bind="adjust.brightness"]').fill('40');
  s = await ps(frame, () => { const t = window.photoshoot.tabs[0]; return {b: window.photoshoot.doc().layers[0].adjust.brightness, steps: t.history.past.length, dirty: t.history.dirty}; });
  assert.deepEqual(s, {b: 40, steps: 1, dirty: true});
  await frame.locator('[data-easy=filters]').click(); await frame.locator('[data-filter=mono]').click();
  s = await ps(frame, () => window.photoshoot.doc().layers[0]); assert.equal(s.filter, 'mono'); assert.equal(s.adjust.grayscale, 100); assert.equal(s.adjust.brightness, 0);
  await settle(frame); await page.screenshot({path: join(out, variant + '-filters.png')});

  // Text: add, type, finish; undo removes the edit, then the layer.
  await frame.locator('[data-easy=text]').click(); await frame.getByRole('button', {name: 'Add a heading'}).click();
  await frame.locator('#text-edit').waitFor(); await frame.locator('#text-edit').fill('Golden hour'); await frame.locator('#text-edit').press('Escape');
  s = await ps(frame, () => window.photoshoot.doc().layers.map(l => l.type + ':' + (l.text || ''))); assert.deepEqual(s, ['image:', 'text:Golden hour']);
  assert.equal(await frame.locator('textarea[data-bind=text]').inputValue(), 'Golden hour');
  await frame.locator('#undo').click(); s = await ps(frame, () => window.photoshoot.doc().layers.at(-1).text); assert.equal(s, 'Add a heading');
  await frame.locator('#redo').click(); s = await ps(frame, () => window.photoshoot.doc().layers.at(-1).text); assert.equal(s, 'Golden hour');
  await settle(frame); await page.screenshot({path: join(out, variant + '-text.png')});

  // Layers panel: collapsed by default in a side-panel-width frame; open it like a user, then hide/show and reorder.
  assert.equal(await frame.locator('#pro').isVisible(), false); assert.equal(await frame.locator('#easy').isVisible(), true, 'easy panel stays docked');
  await frame.locator('#toggle-pro').click(); await frame.locator('#pro').waitFor();
  await settle(frame); await page.screenshot({path: join(out, variant + '-layers.png')});
  await frame.locator('.ps-layer').first().getByRole('button', {name: 'Hide layer'}).click();
  assert.equal(await ps(frame, () => window.photoshoot.doc().layers.at(-1).visible), false);
  await frame.locator('#undo').click(); assert.equal(await ps(frame, () => window.photoshoot.doc().layers.at(-1).visible), true);
  await frame.locator('#layer-down').click(); assert.equal(await ps(frame, () => window.photoshoot.doc().layers[0].type), 'text');
  await frame.locator('#undo').click();

  // Crop tool: 1:1 then Apply.
  await frame.locator('button[data-tool=crop]').click(); await frame.locator('.ps-options').getByRole('button', {name: '1:1'}).click();
  await settle(frame); await page.screenshot({path: join(out, variant + '-crop.png')});
  await frame.getByRole('button', {name: 'Apply crop'}).click();
  s = await ps(frame, () => { const d = window.photoshoot.doc(); return {w: d.width, h: d.height, tool: window.photoshoot.state().tool}; }); assert.deepEqual(s, {w: 400, h: 400, tool: 'move'});

  // Brush on the text layer's canvas creates a new drawing layer; one stroke is one undo step.
  await frame.locator('button[data-tool=brush]').click();
  const box = await frame.locator('#view').boundingBox();
  await page.mouse.move(box.x + box.width / 2 - 60, box.y + box.height / 2); await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(box.x + box.width / 2 - 60 + i * 15, box.y + box.height / 2 + (i % 2) * 10);
  await page.mouse.up();
  s = await ps(frame, () => ({types: window.photoshoot.doc().layers.map(l => l.type)})); assert.deepEqual(s.types, ['image', 'text', 'paint']);
  const painted = await ps(frame, () => { const d = window.photoshoot.doc(), l = d.layers.at(-1), src = window.photoshoot.assets.get(l.asset).source, c = document.createElement('canvas'); c.width = src.width; c.height = src.height; const x = c.getContext('2d'); x.drawImage(src, 0, 0); const data = x.getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < data.length; i += 4) if (data[i]) n++; return n; });
  assert.ok(painted > 500, 'brush painted pixels: ' + painted);
  await frame.locator('button[data-tool=move]').click(); await settle(frame); await page.screenshot({path: join(out, variant + '-brush.png')});

  // Export PNG through the save dialog (mocked path); the file decodes at canvas size and the dirty mark clears.
  await frame.locator('#export').click(); await frame.locator('#export-dialog').waitFor();
  await frame.locator('#export-go').click();
  await page.waitForFunction(async () => true); await new Promise(r => setTimeout(r, 300));
  for (let i = 0; i < 50 && !(await stat(exported + '.png').catch(() => null)); i++) await new Promise(r => setTimeout(r, 100));
  if (!(await stat(exported + '.png').catch(() => null))) throw Error('Export did not write a file. Editor says: ' + await frame.locator('#toast').textContent() + ' | busy: ' + await frame.locator('#busy').isVisible() + ' ' + await frame.locator('#busy-text').textContent() + ' | dialog open: ' + await frame.locator('#export-dialog').evaluate(d => d.open + ' ' + d.returnValue) + ' | errors: ' + JSON.stringify(errors));
  const bytes = await readFile(exported + '.png'); assert.deepEqual(pngSize(bytes), {width: 400, height: 400});
  assert.equal(await ps(frame, () => window.photoshoot.tabs[0].history.dirty), false);
  const dialogs = await app.evaluate(() => globalThis.photoDialogs); assert.match(dialogs.at(-1).defaultPath, /sunset\.png$/); assert.ok(dialogs.at(-1).properties.includes('showOverwriteConfirmation'));
  assert.ok((await readFile(fixture)).equals(original), 'original photo untouched');

  // More formats through Nebula's converter (Convert Anything): each must write a real file of that type.
  const signatures = {TIFF: [/^(II\*\0|MM\0\*)/, 'tiff'], BMP: [/^BM/, 'bmp'], PDF: [/^%PDF-/, 'pdf']};
  results.converted = {};
  for (const [label, [signature, ext]] of Object.entries(signatures)) {
    const target = join(profile, 'generated', 'Files', 'sunset-' + ext);
    await app.evaluate((_electron, path) => { globalThis.photoSaveTarget = path; }, target);
    await frame.locator('#export').click(); await frame.locator('#export-dialog').waitFor();
    await frame.locator('#export-more').getByText(label, {exact: true}).click();
    await frame.locator('#export-go').click();
    let file = null; for (let i = 0; i < 300 && !file; i++) { file = await readFile(target + '.' + ext).catch(() => null); if (!file) await new Promise(r => setTimeout(r, 200)); }
    const ok = !!file && signature.test(file.subarray(0, 8).toString('latin1'));
    results.converted[label] = ok ? {bytes: file.length} : {error: await frame.locator('#toast').textContent()};
    await frame.locator('#busy').waitFor({state: 'hidden', timeout: 60000});
  }
  await app.evaluate(() => { globalThis.photoSaveTarget = null; });
  console.log('converted exports:', JSON.stringify(results.converted));
  for (const [label, value] of Object.entries(results.converted)) assert.ok(value.bytes, label + ' export: ' + value.error);

  // Theme follows Nebula's appearance.
  await page.evaluate(p => window.workspace.saveAppearance(p), {style: 'modern', palette: 'graphite', custom: {modern: {background: '#17263a', surface: '#26384e', accent: '#edb95d'}}});
  await new Promise(r => setTimeout(r, 300)); assert.equal(await ps(frame, () => getComputedStyle(document.body).backgroundColor), 'rgb(23, 38, 58)');
  assert.equal(await ps(frame, () => getComputedStyle(document.querySelector('.brand .mark')).backgroundColor), 'rgb(94, 24, 234)', 'brand M stays Photoshoot purple');

  // Narrow side panel: one header row, nothing overflows.
  for (const width of [1100, 860]) {
    await page.setViewportSize({width, height: 760}); await new Promise(r => setTimeout(r, 250)); await settle(frame);
    const bar = await ps(frame, () => { const header = document.querySelector('.ps-header'), b = header.getBoundingClientRect(), buttons = [...header.querySelectorAll('button:not([hidden])')].map(x => x.getBoundingClientRect()); return {oneRow: buttons.every(x => x.top >= b.top && x.bottom <= b.bottom), right: Math.max(...buttons.map(x => x.right)), width: innerWidth, scroll: document.documentElement.scrollWidth}; });
    assert.ok(bar.oneRow && bar.right <= bar.width && bar.scroll <= bar.width, 'header fits at ' + width + ': ' + JSON.stringify(bar));
    await page.screenshot({path: join(out, `${variant}-${width}.png`)});
  }
  await page.setViewportSize({width: 1440, height: 900});

  // Expand / restore and Close use the shared panel controls.
  await frame.locator('#ps-expand').click(); await page.waitForFunction(() => document.querySelector('main').classList.contains('panel-expanded'));
  await settle(frame); await page.screenshot({path: join(out, variant + '-expanded.png')});
  await frame.locator('#ps-expand').click(); await page.waitForFunction(() => !document.querySelector('main').classList.contains('panel-expanded'));

  // Recovery: an unexported change survives closing Nebula.
  // Select the photo in the Layers panel first (the brush stroke left its drawing layer selected).
  await frame.locator('.ps-layer').last().click(); assert.equal(await ps(frame, () => window.photoshoot.doc().selected === window.photoshoot.doc().layers[0].id), true);
  await frame.locator('[data-easy=adjust]').click(); await frame.locator('input[data-bind="adjust.contrast"]').fill('25');
  await frame.locator('#ps-close').click(); await new Promise(r => setTimeout(r, 1500));
  await app.close(); app = null;
  app = await launch(); page = await app.firstWindow(); page.on('pageerror', e => errors.push(e.message)); await ready(page); await page.setViewportSize({width: 1440, height: 900});
  frame = await openPhotoshoot(page); await frame.locator('#start').waitFor({state: 'hidden', timeout: 15000});
  s = await ps(frame, () => { const d = window.photoshoot.doc(); return {w: d.width, types: d.layers.map(l => l.type), contrast: d.layers[0].adjust.contrast, dirty: window.photoshoot.tabs[0].history.dirty}; });
  assert.deepEqual(s, {w: 400, types: ['image', 'text', 'paint'], contrast: 25, dirty: true});
  await settle(frame); await page.screenshot({path: join(out, variant + '-recovered.png')});

  // Agent commands (what the photo_* tools send) run in the live editor with a real canvas.
  const agent = (op, args = {}) => page.evaluate(([op, args]) => new Promise((resolve, reject) => {
    const frame = document.getElementById('photoshoot-frame'), requestId = 'check-' + Math.random();
    const listen = event => {
      if (event.source !== frame.contentWindow || event.data?.type !== 'agent-reply' || event.data.requestId !== requestId) return;
      removeEventListener('message', listen);
      if (event.data.error) reject(Error(event.data.error)); else { const v = event.data.value; resolve(v?.bytes ? {...v, bytes: [...v.bytes.slice(0, 4)], size: v.bytes.length} : v); }
    };
    addEventListener('message', listen);
    frame.contentWindow.postMessage({nebulaPhotoshoot: true, type: 'agent', requestId, op, args}, 'nebula-photoshoot://app');
  }), [op, args]);
  let a = await agent('state', {catalog: true});
  assert.equal(a.current.layerCount, 3); assert.equal(a.catalog.filters.length, 12);
  a = await agent('addText', {text: 'Agent was here', preset: 'heading', props: {color: '#ff0000', shadow: false}});
  const agentText = a.added, byId = (r, id) => r.layers.find(l => l.id === id); assert.equal(byId(a, agentText).text, 'Agent was here');
  a = await agent('layerAction', {layer: agentText, action: 'align', value: 'top'}); assert.equal(byId(a, agentText).y, 0);
  a = await agent('paint', {strokes: [[[20, 380], [120, 380]]], size: 16, color: '#00ff00'});
  assert.equal(a.layerCount, 5); assert.equal(byId(a, a.selected).type, 'paint');
  assert.equal((await agent('pickColor', {x: 70, y: 380})).color, '#00ff00', 'agent brush stroke is on the canvas');
  a = await agent('editLayer', {props: {opacity: 0.5}}); assert.equal(byId(a, a.selected).opacity, 0.5);
  a = await agent('history', {action: 'undo', steps: 2}); assert.equal(a.layerCount, 4, 'undo removes the opacity change and the stroke');
  a = await agent('canvas', {action: 'crop', ratio: '16:9'}); assert.deepEqual([a.width, a.height], [400, 225]);
  const png = await agent('render', {format: 'image/png'}); assert.deepEqual(png.bytes, [137, 80, 78, 71]); assert.ok(png.size > 1000);
  const view = await agent('render', {preview: true, maxSide: 256}); assert.deepEqual(view.bytes.slice(0, 2), [255, 216], 'preview is a JPEG');
  await assert.rejects(agent('editLayer', {layer: agentText, props: {fill: '#000000'}}), /cannot be set on a text layer/);
  await settle(frame); await page.screenshot({path: join(out, variant + '-agent.png')});

  // Floating bar and smart colour: select the photo, open Colour from the bar, recolour its main colour.
  await agent('layerAction', {layer: (await agent('state')).current.layers.at(-1).id, action: 'select'}); await settle(frame);
  await frame.locator('#float-bar .bar').waitFor({timeout: 5000});
  const barBox = await frame.locator('#float-bar').boundingBox(), viewBox = await frame.locator('#viewport').boundingBox();
  assert.ok(barBox.y >= viewBox.y && barBox.x >= viewBox.x && barBox.x + barBox.width <= viewBox.x + viewBox.width + 1, 'floating bar stays inside the canvas area');
  await frame.locator('#float-bar [aria-label=Transparency]').click(); await frame.locator('#float-bar .pop input[data-bind=opacity]').waitFor({timeout: 5000});
  await frame.locator('#float-bar [aria-label=Transparency]').click();
  await frame.locator('#float-bar [aria-label=Colour]').click(); await frame.locator('.color-row').first().waitFor({timeout: 5000});
  const rows = await frame.locator('.color-rows').first().locator('.color-row').count(); assert.ok(rows >= 2, 'photo colours detected: ' + rows);
  await agent('layerAction', {action: 'reset'}); await settle(frame); // clear the earlier mono filter so colour changes show
  const beforeColor = (await agent('pickColor', {x: 330, y: 50})).color;
  await frame.locator('.color-rows').first().locator('.ink-solid').first().click();
  const picker = frame.locator('.ink-dialog');
  await picker.getByLabel('HEX',{exact:true}).fill('#00ff00');
  await picker.getByRole('button',{name:'Apply',exact:true}).click();
  await frame.locator('#busy').waitFor({state: 'hidden'}); await settle(frame);
  const photoState = (await agent('state')).current.layers.at(-1);
  assert.equal(photoState.colorChanges.length, 1, 'one colour family recoloured');
  const afterColor = (await agent('pickColor', {x: 330, y: 50})).color; assert.notEqual(afterColor, beforeColor, 'the sun is recoloured');
  results.smartColor = {rows, beforeColor, afterColor}; console.log('smart colour:', JSON.stringify(results.smartColor));
  await page.screenshot({path: join(out, variant + '-smart-color.png')});
  await frame.locator('.color-rows').first().waitFor();
  await agent('recolor', {layer: photoState.id, reset: true});
  assert.deepEqual((await agent('state')).current.layers.at(-1).colorChanges, []);
  // Image layer sets open as one design through the real main -> relay -> editor path (the same code desktop uses).
  await app.evaluate(({ipcMain}) => { globalThis.psReplies = new Map(); ipcMain.removeHandler('workspace:photoshoot-agent-reply');
    ipcMain.handle('workspace:photoshoot-agent-reply', (_event, reply) => { globalThis.psReplies.set(reply.requestId, reply); }); });
  const viaMain = async (op, args = {}) => {
    const requestId = 'layers-' + Math.random(), wire = {...args, ...(args.files ? {files: args.files.map(f => ({name: f.name, type: f.type, base64: Buffer.from(f.bytes).toString('base64')}))} : {})};
    await app.evaluate(({BrowserWindow}, [requestId, op, args]) => {
      if (args.files) args.files = args.files.map(f => ({name: f.name, type: f.type, bytes: new Uint8Array(Buffer.from(f.base64, 'base64'))}));
      BrowserWindow.getAllWindows()[0].webContents.send('workspace:event', {type: 'photoshoot-agent', requestId, op, args});
    }, [requestId, op, wire]);
    for (let i = 0; i < 200; i++) {
      const reply = await app.evaluate((_e, id) => globalThis.psReplies.get(id), requestId);
      if (reply) { if (reply.error) throw Error(op + ': ' + reply.error); return reply.value; }
      await new Promise(r => setTimeout(r, 100));
    }
    throw Error('No reply to ' + op);
  };
  const setDir = join(profile, 'layers-check');
  await mkdir(setDir, {recursive: true});
  await writeFile(join(setDir, 'background.png'), pngFile(400, 300, () => [20, 60, 200, 255]));
  await writeFile(join(setDir, 'layer-01-box.png'), pngFile(60, 40, () => [230, 20, 20, 255]));
  await writeFile(join(setDir, 'layer-02-dot.png'), pngFile(20, 20, (x, y) => (x - 10) ** 2 + (y - 10) ** 2 < 64 ? [20, 200, 40, 255] : [0, 0, 0, 0]));
  const layerManifest = {set: 'layers-check', width: 400, height: 300, background: {file: 'background.png'},
    layers: [{label: 'dot', file: 'layer-02-dot.png', x: 255, y: 185, width: 20, height: 20, z: 2}, {label: 'box', file: 'layer-01-box.png', x: 250, y: 180, width: 60, height: 40, z: 1}]};
  await openLayerSet({agent: viaMain, readImage: async path => ({name: basename(path), type: 'image/png', bytes: new Uint8Array(await readFile(path))})}, setDir, layerManifest);
  const opened = (await agent('state')).current;
  assert.equal(opened.name, 'layers-check');
  assert.deepEqual(opened.layers.map(l => l.name), ['dot', 'box', 'background'], 'layers top-first, back to front order kept');
  const boxLayer = opened.layers.find(l => l.name === 'box');
  assert.deepEqual([boxLayer.x, boxLayer.y, boxLayer.width, boxLayer.height], [250, 180, 60, 40]);
  assert.equal((await agent('pickColor', {x: 255, y: 215})).color, '#e61414', 'box sits at its position');
  assert.equal((await agent('pickColor', {x: 265, y: 195})).color, '#14c828', 'dot is on top of the box');
  assert.equal((await agent('pickColor', {x: 100, y: 100})).color, '#143cc8', 'background fills the canvas');
  results.layerSet = {layers: opened.layers.length}; await settle(frame); await page.screenshot({path: join(out, variant + '-layer-set.png')});
  // Warmth must preserve individual pixels beyond the old 8192px intermediate-buffer ceiling.
  const detail = await ps(frame, async () => {
    const M = await import('./js/model.js'), R = await import('./js/render.js');
    const source = document.createElement('canvas'); source.width = 20000; source.height = 2;
    const c = source.getContext('2d'); c.fillStyle = '#ffffff'; c.fillRect(0, 0, 20000, 2);
    c.fillStyle = '#000000'; for (let x = 1; x < 20000; x += 2) c.fillRect(x, 0, 1, 2);
    const d = M.documentFromImage({name: 'wide', asset: 'wide', width: 20000, height: 2});
    d.layers[0].adjust.warmth = 35;
    const output = R.renderDocument(d, new Map([['wide', source]]));
    const pixels = output.getContext('2d').getImageData(19000, 0, 2, 1).data;
    return {width: output.width, contrast: pixels[0] - pixels[4]};
  });
  assert.equal(detail.width, 20000); assert.ok(detail.contrast > 200, 'wide warmth retains one-pixel detail');
  console.log('20K warm-filter pixel detail:', JSON.stringify(detail));
  // Regression: 8K uncompressed original exceeds the former native AND frame byte limits.
  const big = join(workspace, '8k-original.bmp'), W = 8192, H = 8192;
  const bitmap = Buffer.alloc(54 + W * H * 3, 0), header = bitmap.subarray(0, 54);
  header.write('BM'); header.writeUInt32LE(bitmap.length, 2); header.writeUInt32LE(54, 10); header.writeUInt32LE(40, 14);
  header.writeInt32LE(W, 18); header.writeInt32LE(H, 22); header.writeUInt16LE(1, 26); header.writeUInt16LE(24, 28);
  bitmap.fill(90, 54); await writeFile(big, bitmap);
  await app.evaluate(({dialog}, path) => { dialog.showOpenDialog = async () => ({filePaths: [path]}); }, big);
  await frame.locator('#open').click();
  await frame.locator('body').evaluate(() => new Promise((resolve, reject) => {
    const deadline = Date.now() + 60000;
    const poll = () => { const d = window.photoshoot.doc(); if (d?.width === 8192 && d?.height === 8192) resolve(); else if (Date.now() > deadline) reject(Error('8K import: ' + document.getElementById('toast').textContent)); else setTimeout(poll, 100); }; poll();
  }));
  await frame.locator('[data-easy=filters]').click(); await frame.locator('[data-filter=warm]').click();
  const bigExport = join(profile, '8k-edited.png');
  await app.evaluate(({dialog}, path) => { dialog.showSaveDialog = async () => ({filePath: path}); }, bigExport);
  await frame.locator('#export').click(); await frame.locator('input[name=format][value="image/png"]').check(); await frame.locator('#export-scale').selectOption('1'); await frame.locator('#export-go').click();
  for (let i = 0; i < 900 && !(await stat(bigExport).catch(() => null)); i++) await new Promise(r => setTimeout(r, 100));
  assert.ok(await stat(bigExport).catch(() => null), '8K export: ' + await frame.locator('#toast').textContent());
  await frame.locator('#busy').waitFor({state: 'hidden', timeout: 90000});
  assert.deepEqual(pngSize(await readFile(bigExport)), {width: W, height: H});
  assert.equal(await ps(frame, () => window.photoshoot.tabs.at(-1).history.dirty), false);
  results.largeImage = {inputBytes: bitmap.length, width: W, height: H, warmFilter: true, fullSizeExport: true};
  console.log('8K large-image open/edit/export:', JSON.stringify(results.largeImage));
  assert.deepEqual(errors, []); assert.equal(inference, 0);
  }
  assert.deepEqual(errors, []); assert.equal(inference, 0);
  Object.assign(results, {ok: true, variant, profile, exported: exported + '.png', errors, inference});
  await writeFile(join(out, variant + '.json'), JSON.stringify(results, null, 2));
  console.log(variant + ' photoshoot check passed');
} finally {
  await app?.close().catch(() => {}); server.close();
  for (const path of [profile, out]) {
    if (!resolve(path).startsWith(resolve(tmpdir()) + sep)) throw Error('Check cleanup escaped temp folder.');
    await rm(path, {recursive: true, force: true});
  }
}
