// Source (or NEBULA_UI_EXECUTABLE packaged) check of the top-bar Apps drawer: bar contents, tiles, search, filters,
// keyboard, close rules, SDK tiles (incl. an official-app logo), add-on changes shown live, Manage Apps, widths and themes.
import {_electron as electron} from 'playwright';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {createServer} from 'node:http';
import {copyFile, mkdtemp, mkdir, writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createApp} from './sdk/nebula-app-sdk/cli.mjs';
import {buildApp} from './sdk/nebula-app-sdk/index.mjs';
import {migrateWorkspace} from './workspace-state.mjs';
import {normalizeSettings} from './ollama.mjs';
import { checkDir } from './check-output.mjs';

const out = checkDir('app-drawer'); await mkdir(out, {recursive: true});
const variant = process.env.NEBULA_UI_EXECUTABLE ? 'packaged' : 'source';
const root = await mkdtemp(join(tmpdir(), 'nebula-app-drawer-')), profile = join(root, 'profile');
await mkdir(profile);
const key = generateKeyPairSync('ed25519').privateKey;
// A developer app. The SDK now reserves nebula-blender for the officially signed native adapter, so a test-signed
// stand-in can no longer install; app-drawer.test.mjs covers the official logo (package file or bundled fallback).
const logo = null;
const fixtures = [{id: 'acme-notes', name: 'Acme Notes'}, ...(logo ? [{id: 'nebula-blender', name: 'Blender Studio', logo}] : [])];
for (const app of fixtures) {
  const dir = join(root, app.id);
  await createApp(dir, {id: app.id, name: app.name, template: 'app'});
  if (app.logo) { await mkdir(join(dir, 'web'), {recursive: true}); await copyFile(app.logo, join(dir, 'web', 'blender-logo.png')); }
  await writeFile(join(root, app.id + '.nbaddon'), (await buildApp(dir, {privateKey: key})).text);
}
const server = createServer((req, res) => { res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(req.url === '/api/version' ? {version: '0.40.21'} : req.url === '/api/tags' ? {models: [{name: 'gemma4:12b'}]} : req.url === '/api/ps' ? {models: []} : {done: true})); });
await new Promise(r => server.listen(0, '127.0.0.1', r));
const host = 'http://127.0.0.1:' + server.address().port;
const state = migrateWorkspace();
state.chats[0].messages = [{role: 'assistant', content: 'App drawer check ready', at: Date.now()}];
state.settings = normalizeSettings({pcAssistantEnabled: false, setupDone: true, ollamaAutoStart: false, comfyAutoStart: false, ollamaUrl: host, comfyUrl: host, swarmWorkers: 0, cpuAdvisor: false});
await writeFile(join(profile, 'workspace-v2.json'), JSON.stringify(state));

const errors = [], results = {};
let app;
async function launch() {
  app = await electron.launch({...(process.env.NEBULA_UI_EXECUTABLE ? {executablePath: process.env.NEBULA_UI_EXECUTABLE, args: []} : {args: [resolve('desktop.mjs')]}),
    env: {...process.env, GEMMA_HARNESS_USER_DATA: profile, GEMMA_HARNESS_OUTPUT_ROOT: join(root, 'outputs'), OLLAMA_HOST: host}});
  const page = await app.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  await page.getByText('App drawer check ready', {exact: true}).waitFor({timeout: 60000});
  await app.evaluate(({dialog}) => { dialog.showMessageBoxSync = () => 1; dialog.showMessageBox = async () => ({response: 1}); });
  return page;
}
const drawer = page => page.locator('#app-drawer');
const settled = page => page.locator('#app-drawer').evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
const shownTiles = page => page.locator('#app-grid .app-tile:visible');
const labels = async page => shownTiles(page).locator('.app-tile-label').allTextContents();

try {
  let page = await launch();
  await page.setViewportSize({width: 1440, height: 900});
  // Bar: exactly Files, Browser, Terminal, Apps, Settings are visible in the masthead.
  const barIds = await page.locator('.mast-tools > button:visible').evaluateAll(list => list.map(el => el.id));
  assert.deepEqual(barIds, ['choose-folder', 'toggle-browser', 'toggle-terminal', 'toggle-code', 'toggle-apps', 'open-settings']);
  assert.equal(await page.locator('#toggle-apps').innerText(), 'Apps');
  assert.equal(await drawer(page).isVisible(), false);

  // Install the fixtures: they apply after restart, and the drawer shows that right away.
  for (const fixture of fixtures) {
    await app.evaluate(({dialog}, file) => { dialog.showOpenDialog = async () => ({canceled: false, filePaths: [file]}); }, join(root, fixture.id + '.nbaddon'));
    const status = await page.evaluate(() => window.workspace.appsInstall());
    assert.equal(status.find(item => item.id === fixture.id)?.pending, 'install', fixture.id);
  }
  await page.locator('#toggle-apps').click();
  const placeholder = page.locator('#app-grid .app-tile[data-pending-placeholder="acme-notes"]');
  await placeholder.waitFor();
  assert.match(await placeholder.innerText(), /Acme Notes\s+Restart to add/);
  results.pendingInstallLive = true;
  await page.keyboard.press('Escape');
  await app.close(); app = null;

  page = await launch();
  await page.setViewportSize({width: 1440, height: 900});
  const button = page.locator('#toggle-apps');
  await button.click();
  await drawer(page).waitFor();
  assert.equal(await button.getAttribute('aria-expanded'), 'true');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'app-search', 'search is focused on open');
  const all = await labels(page);
  for (const name of ['PC Assistant', 'Margin', 'Margin PDF', 'Agent Office', 'Acme Notes']) assert.ok(all.includes(name), name + ' in ' + all);
  for (const name of ['Memory', 'ComfyUI']) assert.ok(!all.includes(name), name + ' is not a drawer app');
  if (logo) {
    assert.ok(all.includes('Blender Studio'));
    const img = await page.locator('#app-grid .sdk-app-icon[data-app-id="nebula-blender"] img').evaluate(el => ({complete: el.complete, natural: el.naturalWidth, width: el.getBoundingClientRect().width}));
    assert.ok(img.complete && img.natural > 0 && img.width === 34, JSON.stringify(img));
    results.blenderLogoTile = img;
  }
  for (const id of ['toggle-margin', 'toggle-pdf']) {
    const logo = await page.locator('#' + id + ' .app-tile-icon').evaluate(el => ({bg: getComputedStyle(el).backgroundColor, natural: el.querySelector('img')?.naturalWidth, width: Math.round(el.querySelector('img')?.getBoundingClientRect().width)}));
    assert.deepEqual(logo, {bg: 'rgb(255, 255, 255)', natural: 128, width: 44}, id);
  }
  assert.equal(await page.locator("#app-grid .app-tile[data-pending-placeholder]").count(), 0, 'installed app replaces its placeholder');
  // Geometry: four columns, tiles the same size, drawer under the Apps button and inside the window.
  const geometry = await page.evaluate(() => {
    const box = el => el.getBoundingClientRect(), d = box(document.getElementById('app-drawer')), b = box(document.getElementById('toggle-apps'));
    const tiles = [...document.querySelectorAll('#app-grid .app-tile')].filter(t => t.offsetParent).map(t => box(t.querySelector('.app-tile-icon')));
    return {drawer: {left: d.left, right: d.right, top: d.top, bottom: d.bottom, width: d.width}, button: {bottom: b.bottom, left: b.left, right: b.right},
      columns: new Set(tiles.map(t => Math.round(t.left))).size, iconSizes: [...new Set(tiles.map(t => Math.round(t.width) + 'x' + Math.round(t.height)))], innerWidth, innerHeight};
  });
  assert.equal(geometry.columns, 4, JSON.stringify(geometry));
  assert.deepEqual(geometry.iconSizes, ['54x54']);
  assert.ok(geometry.drawer.top > geometry.button.bottom && geometry.drawer.right <= geometry.innerWidth && geometry.drawer.left >= 0 && geometry.drawer.bottom <= geometry.innerHeight, JSON.stringify(geometry));
  results.geometry1440 = geometry;
  await settled(page);
  await page.screenshot({path: join(out, variant + '-1440.png')});
  await page.locator('.masthead').screenshot({path: join(out, variant + '-1440-bar.png')});
  await drawer(page).screenshot({path: join(out, variant + '-1440-drawer.png')});

  // Search filters as you type; Enter opens the first match.
  await page.locator('#app-search').fill('pdf');
  assert.deepEqual(await labels(page), ['Margin PDF']);
  await page.locator('#app-search').fill('zzz');
  assert.deepEqual(await labels(page), []);
  assert.equal(await page.locator('#app-empty').isVisible(), true);
  await page.locator('#app-search').fill('markdown');
  assert.deepEqual(await labels(page), ['Margin']);
  await page.keyboard.press('Enter');
  assert.equal(await drawer(page).isVisible(), false, 'opening an app closes the drawer');
  await page.locator('#margin').waitFor();
  assert.equal(await page.locator('#toggle-margin').getAttribute('aria-pressed'), 'true');
  results.searchEnterOpens = true;

  // Filters.
  await button.click();
  await page.locator('[data-app-filter="ai"]').click();
  const ai = await shownTiles(page).evaluateAll(list => list.map(el => el.dataset.category));
  assert.ok(ai.length >= 2 && ai.every(category => category === 'ai'), ai.join());
  await page.locator('[data-app-filter="tools"]').click();
  const tools = await shownTiles(page).evaluateAll(list => list.map(el => el.dataset.category));
  assert.ok(tools.length >= 3 && tools.every(category => category === 'tools'), tools.join());
  await page.keyboard.press('ArrowLeft');
  assert.equal(await page.locator('[data-app-filter="all"]').getAttribute('aria-selected'), 'true', 'arrow keys move between filter tabs');

  // Keyboard: ArrowDown into the grid, arrows between tiles, Escape returns focus to Apps.
  await page.locator('#app-search').focus();
  await page.keyboard.press('ArrowDown');
  const first = await page.evaluate(() => document.activeElement.id);
  assert.equal(first, 'open-assistant');
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'toggle-margin');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowDown');
  const below = await page.evaluate(() => document.activeElement.querySelector('.app-tile-label')?.textContent);
  assert.ok(below && below !== 'PC Assistant', 'ArrowDown moves a row');
  await page.keyboard.press('ArrowUp');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'open-assistant');
  await page.keyboard.press('Escape');
  assert.equal(await drawer(page).isVisible(), false);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'toggle-apps');
  results.keyboard = true;
  // Enter on a focused tile opens it (Margin PDF via keyboard).
  await page.keyboard.press('Enter');
  await drawer(page).waitFor();
  await page.locator('#toggle-pdf').focus();
  await page.keyboard.press('Enter');
  assert.equal(await drawer(page).isVisible(), false);
  await page.locator('#pdf').waitFor();
  assert.equal(await page.locator('#toggle-pdf').getAttribute('aria-pressed'), 'true');
  const pdfMark = await page.locator('#pdf .pdf-brand .margin-logo').evaluate(el => { const r = el.getBoundingClientRect(), st = getComputedStyle(el); return {w: Math.round(r.width), h: Math.round(r.height), bg: st.backgroundColor}; });
  assert.deepEqual(pdfMark, {w: 38, h: 30, bg: 'rgb(242, 57, 63)'});
  await page.locator('#pdf .pdf-header').screenshot({path: join(out, variant + '-pdf-header.png')});
  results.pdfMark = pdfMark;
  // Clicking the same tile again toggles the panel closed, as the old bar button did.
  await button.click(); await page.locator('#toggle-pdf').click();
  assert.equal(await page.locator('#toggle-pdf').getAttribute('aria-pressed'), 'false');

  // Outside click closes.
  await button.click();
  await page.locator('#messages').click({position: {x: 40, y: 200}});
  assert.equal(await drawer(page).isVisible(), false, 'outside click closes');
  // Clicking Apps again toggles it.
  await button.click(); await button.click();
  assert.equal(await drawer(page).isVisible(), false);

  // SDK app tile opens the app.
  await button.click();
  await page.locator('#app-grid .sdk-app-icon[data-app-id="acme-notes"]').click();
  await page.frameLocator('iframe[title="Acme Notes"]').locator('#note').waitFor();
  assert.equal(await page.locator('#app-grid .sdk-app-icon[data-app-id="acme-notes"]').getAttribute('aria-pressed'), 'true');
  results.sdkTileOpens = true;

  // Live: the Agent Wallet tile appears/disappears with the add-on's state; Agent Office's badge shows on Apps.
  await button.click();
  const before = await shownTiles(page).count();
  await page.evaluate(() => { document.getElementById('toggle-wallet').hidden = false; });
  assert.equal(await shownTiles(page).count(), before + 1);
  await page.evaluate(() => { document.getElementById('toggle-wallet').hidden = true; });
  assert.equal(await shownTiles(page).count(), before);
  await page.evaluate(() => { const b = document.getElementById('office-badge'); b.textContent = '2'; b.hidden = false; });
  assert.equal(await page.locator('#apps-badge').isVisible(), true);
  await page.evaluate(() => { document.getElementById('office-badge').hidden = true; });
  assert.equal(await page.locator('#apps-badge').isVisible(), false);
  // Pending removal is shown on the tile the next time the drawer opens.
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.workspace.appsRemove('acme-notes'));
  await button.click();
  await page.locator('#app-grid .sdk-app-icon[data-app-id="acme-notes"][data-pending="remove"]').waitFor();
  results.pendingRemoveLive = true;

  // Manage Apps opens Settings > Add-ons.
  await page.locator('#manage-apps').click();
  assert.equal(await drawer(page).isVisible(), false);
  await page.locator('#settings-dialog[open]').waitFor();
  await page.locator('#nebula-apps').waitFor();
  assert.equal(await page.locator('#nebula-apps').isVisible(), true);
  results.manageApps = true;
  await page.keyboard.press('Escape');

  // Narrow window: the bar still fits and the drawer stays on screen.
  for (const width of [930, 1440]) {
    await page.setViewportSize({width, height: 760});
    await button.click();
    await drawer(page).waitFor();
    const fit = await page.evaluate(() => { const d = document.getElementById('app-drawer').getBoundingClientRect(), m = document.querySelector('.masthead');
      const tools = [...document.querySelectorAll('.mast-tools > button')].filter(el => el.offsetParent).map(el => el.getBoundingClientRect());
      return {left: d.left, right: d.right, bottom: d.bottom, innerWidth, innerHeight, overflow: m.scrollWidth > m.clientWidth + 1, toolsRight: Math.max(...tools.map(r => r.right)), toolsTop: new Set(tools.map(r => Math.round(r.top))).size}; });
    assert.ok(fit.left >= 0 && fit.right <= fit.innerWidth && fit.bottom <= fit.innerHeight && !fit.overflow && fit.toolsRight <= fit.innerWidth && fit.toolsTop === 1, width + ' ' + JSON.stringify(fit));
    results['fit' + width] = fit;
    await settled(page);
    await page.screenshot({path: join(out, variant + '-' + width + '-open.png')});
    await page.keyboard.press('Escape');
  }

  // Panel collapse controls (they replace Office's Saved chats / Expand Office buttons).
  await page.setViewportSize({width: 1440, height: 900});
  assert.equal(await page.locator('#office-chats, #office-focus').count(), 0);
  // Memory lives in the Details panel now.
  await page.locator('#toggle-dock').click(); if (!(await page.locator('#inspector-tabs').isVisible())) await page.locator('#toggle-dock').click();
  await page.locator('#inspector-tabs [data-tab="memory"]').click(); await page.locator('#memory').waitFor();
  assert.equal(await page.locator('#work-title').innerText(), 'Details');
  assert.equal(await page.locator('#minimize-dock').isVisible(), false, 'Details has no Minimize button');
  const width = sel => page.locator(sel).evaluate(el => Math.round(el.getBoundingClientRect().width));
  const box = sel => page.locator(sel).evaluate(el => { const r = el.getBoundingClientRect(); return {left: Math.round(r.left), right: Math.round(r.right), mid: Math.round(r.top + r.height / 2)}; });
  const mainMid = async () => (await box('main')).mid;
  for (const id of ['collapse-chats', 'expand-chats', 'collapse-chat', 'show-chat']) assert.equal(await page.locator('#' + id).count(), 0, id + ' is gone');
  // Expand: the same header button for every side-panel app.
  const workBefore = await width('.work');
  await page.locator('#expand-panel').click();
  assert.equal(await page.locator('main > .chat').isVisible(), false);
  assert.ok(await width('.work') > workBefore + 300, 'side panel takes the chat width');
  assert.equal(await page.locator('#expand-panel').getAttribute('aria-pressed'), 'true');
  await page.screenshot({path: join(out, variant + '-panel-expanded.png')});
  await page.locator('#expand-panel').click();
  assert.equal(await page.locator('main > .chat').isVisible(), true);
  // Every app shows Minimize, Expand and Close in the same header; Browser and add-ons also get Refresh.
  for (const tab of ['browser', 'wallet']) {
    await page.evaluate(name => document.querySelector(name === 'browser' ? '#toggle-browser' : '#toggle-wallet')?.click(), tab);
    if (tab === 'wallet' && !(await page.locator('#wallet').isVisible())) continue;
    assert.equal(await page.locator('#minimize-dock').isVisible(), true, tab + ' has Minimize');
    assert.equal(await page.locator('#expand-panel').isVisible(), true, tab + ' has Expand');
    assert.equal(await page.locator('#close-dock').isVisible(), true, tab + ' has Close');
    if (tab === 'browser') assert.equal(await page.locator('#panel-refresh').isVisible(), true, 'browser has Refresh');
    await page.locator('.work > .section-title').screenshot({path: join(out, variant + '-' + tab + '-header.png')});
  }
  // Add-on apps (Blender Studio, Acme Notes here) use the same header with Refresh, Minimize, Expand and Close.
  await page.locator('#toggle-apps').click(); await page.locator('#app-grid [data-app-id="acme-notes"]').click(); await page.locator('#sdk-app').waitFor();
  for (const id of ['panel-refresh', 'minimize-dock', 'expand-panel', 'close-dock']) assert.equal(await page.locator('#' + id).isVisible(), true, 'add-on has ' + id);
  assert.equal(await page.locator('#panel-refresh').getAttribute('aria-label'), 'Reload app');
  await page.locator('.work > .section-title').screenshot({path: join(out, variant + '-addon-header.png')});
  // Minimize keeps the SDK app running in the background; Close unloads its iframe and clears the running dot.
  await page.locator('#minimize-dock').click();
  await page.locator('.work').waitFor({state: 'hidden'});
  assert.equal(await page.locator('#sdk-app-frames iframe').count(), 1, 'Minimize keeps add-on iframe loaded');
  assert.equal(await page.locator('#app-grid [data-app-id="acme-notes"]').evaluate(el => el.hasAttribute('data-running')), true, 'Minimized add-on shows running indicator');
  await page.locator('#toggle-apps').click(); await page.locator('#app-grid [data-app-id="acme-notes"]').click(); await page.locator('#sdk-app').waitFor();
  await page.locator('#close-dock').click();
  await page.locator('.work').waitFor({state: 'hidden'});
  assert.equal(await page.locator('#sdk-app-frames iframe').count(), 0, 'Close unloads add-on iframe');
  assert.equal(await page.locator('#app-grid [data-app-id="acme-notes"]').evaluate(el => el.hasAttribute('data-running')), false, 'Closed add-on clears running indicator');
  // Margin's own Expand drives the same state, and the chat comes back with its Restore.
  await page.locator('#toggle-apps').click(); await page.locator('#toggle-margin').click(); await page.locator('#margin').waitFor();
  const marginExpand = page.frameLocator('#margin-frame').locator('#margin-expand');
  await marginExpand.click();
  assert.equal(await page.locator('main').evaluate(el => el.classList.contains('panel-expanded')), true);
  assert.equal(await marginExpand.getAttribute('aria-pressed'), 'true');
  // The Chats tab still works while Margin is expanded (the bug: its button disappeared with the chat heading).
  await page.locator('#toggle-chats').click();
  assert.equal(await page.locator('main > .sidebar').isVisible(), false);
  assert.equal(await page.locator('#toggle-chats').isVisible(), true, 'tab stays visible with Margin expanded');
  assert.ok((await box('#toggle-chats')).left <= 1, 'folded tab sits at the window edge');
  await page.screenshot({path: join(out, variant + '-margin-expanded-chats-folded.png')});
  await page.locator('#toggle-chats').click();
  assert.equal(await page.locator('main > .sidebar').isVisible(), true);
  const tab = await box('#toggle-chats'), sidebar = await box('main > .sidebar');
  assert.ok(Math.abs(tab.right - sidebar.right) <= 1, 'open tab is attached to the sidebar edge');
  assert.ok(Math.abs(tab.mid - await mainMid()) <= 2, 'tab is vertically centred');
  await marginExpand.click();
  assert.equal(await page.locator('main > .chat').isVisible(), true);
  assert.equal(await marginExpand.getAttribute('aria-pressed'), 'false');
  // Folded Chats with the side panel closed: the chat fills the window and the choice is remembered.
  await page.locator('#toggle-chats').click();
  await page.frameLocator('#margin-frame').locator('#margin-close').click();
  assert.equal(await page.locator('main').evaluate(el => el.classList.contains('dock-closed')), true);
  assert.equal(await page.locator('main > .sidebar').isVisible(), false);
  assert.ok(await width('main > .chat') > 1400, 'chat fills the window');
  await page.screenshot({path: join(out, variant + '-chats-collapsed.png')});
  await page.reload(); await page.getByText('App drawer check ready', {exact: true}).waitFor();
  assert.equal(await page.locator('main > .sidebar').isVisible(), false, 'collapse is remembered');
  await page.locator('#toggle-chats').click();
  assert.equal(await page.locator('#chat-list').isVisible(), true);
  await page.screenshot({path: join(out, variant + '-chats-open.png')});
  results.panelCollapse = true;

  // A light custom theme (what appearance.js sets for a light palette).
  await page.evaluate(() => { const r = document.documentElement; r.setAttribute('data-light-theme', '');
    for (const [k, v] of Object.entries({'--chosen-background': '#f3f1ec', '--chosen-surface': '#ffffff', '--safe-surface': '#ffffff', '--chosen-accent': '#2f6fde', '--accent-ink': '#fff'})) r.style.setProperty(k, v); });
  await button.click();
  await settled(page);
  await drawer(page).screenshot({path: join(out, variant + '-light-theme-drawer.png')});
  const contrast = await page.evaluate(() => { const d = getComputedStyle(document.getElementById('app-drawer')), l = getComputedStyle(document.querySelector('#app-grid .app-tile-label')); return {bg: d.backgroundColor, ink: l.color}; });
  results.lightTheme = contrast;
  assert.deepEqual(errors, []);
  await writeFile(join(out, variant + '-check.json'), JSON.stringify({ok: true, ...results, errors}, null, 2));
  console.log(variant + ' app drawer check passed');
} catch (error) {
  if (app) { const page = await app.firstWindow(); await page.screenshot({path: join(out, variant + '-failure.png')}).catch(() => {}); }
  await writeFile(join(out, variant + '-failure.json'), JSON.stringify({error: error.message, stack: error.stack, results, errors}, null, 2));
  throw error;
} finally {
  await app?.close().catch(() => {});
  server.close();
}
