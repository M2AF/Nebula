// End-to-end check of Margin PDF viewing: continuous scrolling, page/zoom strip, keyboard
// navigation, zoom shortcuts, single-page layout, rail stability, find and the paired phone view.
// Source: `node pdf-viewer-check.mjs`. Packaged: set NEBULA_PC_EXECUTABLE to the built Nebula.exe.
import {_electron as electron, chromium} from 'playwright';
import {expect} from 'playwright/test';
import mupdf from 'mupdf';
import {createServer} from 'node:http';
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {migrateWorkspace} from './workspace-state.mjs';
import {normalizeSettings} from './ollama.mjs';
import { checkDir, checkChromium } from './check-output.mjs';

const variant = process.env.NEBULA_PC_EXECUTABLE ? 'packaged' : 'source';
const out = checkDir('pdf-viewer');
await mkdir(out, {recursive: true});
const profile = await mkdtemp(join(tmpdir(), 'nebula-pdf-viewer-'));
const folder = join(profile, 'workspace');
await mkdir(folder);

// 12 pages, page 7 landscape, each with a unique searchable marker.
const input = join(folder, 'viewer.pdf');
{
  const doc = new mupdf.PDFDocument(), font = doc.addSimpleFont(new mupdf.Font('Helvetica'));
  for (let n = 1; n <= 12; n++) {
    const box = n === 7 ? [0, 0, 792, 612] : [0, 0, 612, 792];
    doc.insertPage(-1, doc.addPage(box, 0, {Font: {F1: font}}, 'BT /F1 28 Tf 60 ' + (box[3] - 90) + ' Td (Page ' + n + ' marker) Tj ET'));
  }
  await writeFile(input, doc.saveToBuffer('garbage=4').asUint8Array());
  doc.destroy();
}

let calls = 0, app, browser;
const errors = [], checks = [];
const server = createServer((req, res) => {
  if (req.url === '/api/chat') calls++;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(req.url === '/api/version' ? {version: '0.40.21'} : req.url === '/api/ps' || req.url === '/api/tags' ? {models: []} : {done: true}));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const host = 'http://127.0.0.1:' + server.address().port, state = migrateWorkspace();
state.chats[0].folder = folder;
state.settings = normalizeSettings({setupDone: true, pcAssistantEnabled: false, ollamaAutoStart: false, comfyAutoStart: false, ollamaUrl: host, comfyUrl: host, swarmWorkers: 0});
state.phone = {enabled: true, keepAwake: false};
await writeFile(join(profile, 'workspace-v2.json'), JSON.stringify(state));

const pass = name => { checks.push(name); console.log('  ok  ' + name); };
const pageNumber = p => p.locator('#pdf .pdf-page-strip input[type=number]').inputValue().then(Number);
const activeSlot = p => p.evaluate(() => Number(document.querySelector('#pdf .pdf-surface')?.closest('.pdf-slot')?.dataset.page));
const viewportInfo = p => p.evaluate(() => {
  const v = document.querySelector('#pdf .pdf-viewport'), slots = [...v.querySelectorAll('.pdf-slot')];
  const shown = slots.filter(s => s.offsetParent !== null);
  return {scrollTop: v.scrollTop, clientHeight: v.clientHeight, scrollHeight: v.scrollHeight, slots: slots.length, shown: shown.length,
    loaded: slots.filter(s => s.querySelector(':scope>img')?.getAttribute('src')).length, layout: v.querySelector('.pdf-stack')?.dataset.layout};
});
// Smooth wheel scrolling keeps animating after the last event; wait until the position is stable.
async function pdfTool(p,category,item){const all=p.locator('#pdf .pdf-all-tools');if(await all.getAttribute('aria-expanded')!=='true')await all.click();const panel=p.locator('#pdf .pdf-tools'),back=panel.getByRole('button',{name:'Back to all tools'});if(await back.count())await back.click();await panel.getByRole('button',{name:category,exact:true}).click();await panel.getByRole('button',{name:item,exact:true}).click();}
async function settle(p) {
  let last = -1;
  for (let i = 0; i < 40; i++) {
    const top = await p.evaluate(() => document.querySelector('#pdf .pdf-viewport').scrollTop);
    if (top === last) break;
    last = top; await p.waitForTimeout(250);
  }
  await p.waitForTimeout(300);
}
async function waitPage(p, n) {
  await expect.poll(() => pageNumber(p), {timeout: 15000}).toBe(n);
  await expect(p.locator('#pdf .pdf-text')).toContainText('Page ' + n + ' marker', {timeout: 15000});
  await expect.poll(() => activeSlot(p), {timeout: 15000}).toBe(n - 1);
}

try {
  app = await electron.launch({
    ...(process.env.NEBULA_PC_EXECUTABLE ? {executablePath: process.env.NEBULA_PC_EXECUTABLE, args: []} : {args: [resolve('desktop.mjs')]}),
    env: {...process.env, GEMMA_HARNESS_USER_DATA: profile, GEMMA_HARNESS_OUTPUT_ROOT: join(profile, 'output'), GEMMA_PHONE_HOST: '127.0.0.1', GEMMA_PHONE_PORT: '49695', OLLAMA_HOST: host},
  });
  const page = await app.firstWindow();
  page.on('pageerror', e => errors.push(e.message));
  await page.setViewportSize({width: 1440, height: 900}).catch(() => {});
  await page.waitForFunction(() => !!window.workspace);
  await app.evaluate(({dialog}, path) => { dialog.showOpenDialog = async () => ({canceled: false, filePaths: [path]}); dialog.showMessageBoxSync = () => 1; }, input);
  await page.locator('#toggle-apps').click().then(()=>page.locator('#toggle-pdf').click());
  await page.getByRole('button', {name: 'Open PDF', exact: true}).click();
  await waitPage(page, 1);
  await expect(page.locator('#pdf .pdf-status')).not.toContainText('Open a PDF or create a new document.');
  let info = await viewportInfo(page);
  assert.equal(info.slots, 12); assert.equal(info.layout, 'continuous');
  await expect(page.getByRole('button', {name: 'Continuous scrolling'})).toHaveAttribute('aria-pressed', 'true');
  const landscape = await page.evaluate(() => { const s = document.querySelectorAll('#pdf .pdf-slot')[6]; return s.offsetWidth > s.offsetHeight; });
  assert.ok(landscape, 'landscape page keeps its shape');
  pass('opens in continuous layout with every page laid out, mixed page sizes and no stale empty-state status');

  // Page/zoom strip sits inside the document area, Acrobat-style (bottom-right).
  const strip = await page.evaluate(() => {
    const s = document.querySelector('#pdf .pdf-page-strip').getBoundingClientRect(), v = document.querySelector('#pdf .pdf-viewport').getBoundingClientRect();
    return {inside: s.left >= v.left && s.right <= v.right && s.top >= v.top && s.bottom <= v.bottom, nearRight: v.right - s.right < 60, nearBottom: v.bottom - s.bottom < 60};
  });
  assert.deepEqual(strip, {inside: true, nearRight: true, nearBottom: true});
  for (const name of ['Previous PDF page', 'Next PDF page', 'Zoom in', 'Zoom out']) await expect(page.locator('#pdf .pdf-page-strip').getByRole('button', {name})).toBeVisible();
  pass('floating page/zoom strip at the bottom-right of the page');

  // Scrolling moves through pages; the page number and interactive page follow.
  const viewport = page.locator('#pdf .pdf-viewport'), box = await viewport.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 40 && await pageNumber(page) < 4; i++) { await page.mouse.wheel(0, 400); await page.waitForTimeout(60); }
  await settle(page);
  const scrolledTo = await pageNumber(page);
  assert.ok(scrolledTo >= 4, 'wheel scrolling reached page 4, got ' + scrolledTo);
  await waitPage(page, scrolledTo);
  info = await viewportInfo(page);
  assert.ok(info.loaded >= 2 && info.loaded < 12, 'pages load lazily, loaded ' + info.loaded);
  pass('mouse-wheel scrolling continues through pages; page number, text layer and lazy page images follow');

  // Keyboard navigation.
  await page.locator('#pdf .pdf-surface').click({position: {x: 30, y: 30}});
  await settle(page); const clickedOn = await pageNumber(page);
  await page.keyboard.press('ArrowRight'); await waitPage(page, clickedOn + 1);
  await page.keyboard.press('ArrowLeft'); await waitPage(page, clickedOn);
  await page.keyboard.press('End'); await waitPage(page, 12);
  await page.keyboard.press('Home'); await waitPage(page, 1);
  await page.keyboard.press('PageDown'); await waitPage(page, 2);
  pass('Arrow Left/Right, Home, End and Page Down navigate pages');

  // The thumbnail rail is not rebuilt on page changes.
  await page.evaluate(() => { document.querySelector('#pdf .pdf-rail button[data-page]').dataset.keep = '1'; });
  await page.keyboard.press('ArrowRight'); await waitPage(page, 3);
  assert.equal(await page.locator('#pdf .pdf-rail button[data-keep="1"]').count(), 1);
  await expect(page.locator('#pdf .pdf-rail button[aria-current=true]')).toHaveAttribute('data-page', '2');
  pass('thumbnail rail keeps its loaded thumbnails and highlights the current page');

  // Zoom: shortcuts, buttons, Ctrl+wheel, Fit page; the app's own zoom stays at 100%.
  const zoomSelect = page.getByRole('combobox', {name: 'PDF zoom', exact: true});
  const appZoom = () => app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].webContents.getZoomFactor());
  await page.locator('#pdf .pdf-surface').click({position: {x: 30, y: 30}});
  await page.keyboard.press('Control+='); await expect(zoomSelect).not.toHaveValue('fit');
  const zoomedIn = Number(await zoomSelect.inputValue());
  await page.keyboard.press('Control+-'); await expect.poll(async () => Number(await zoomSelect.inputValue())).toBeLessThan(zoomedIn);
  await page.keyboard.press('Control+0'); await expect(zoomSelect).toHaveValue('fit');
  assert.equal(await appZoom(), 1, 'app UI zoom unchanged by PDF zoom shortcuts');
  await page.locator('#pdf .pdf-page-strip').getByRole('button', {name: 'Zoom in'}).click(); await expect(zoomSelect).not.toHaveValue('fit');
  const viaButton = Number(await zoomSelect.inputValue());
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.down('Control'); await page.mouse.wheel(0, -120); await page.keyboard.up('Control');
  await expect.poll(async () => Number(await zoomSelect.inputValue())).toBeGreaterThan(viaButton);
  assert.equal(await appZoom(), 1, 'app UI zoom unchanged by Ctrl+wheel');
  await waitPage(page, 3);
  await page.screenshot({path: join(out, variant + '-zoomed.png')});
  await zoomSelect.selectOption('page');
  await expect.poll(() => page.evaluate(() => { const v = document.querySelector('#pdf .pdf-viewport'), s = document.querySelector('#pdf .pdf-slot.pdf-active'); return s.offsetHeight <= v.clientHeight; })).toBe(true);
  await waitPage(page, 3);
  await zoomSelect.selectOption('fit');
  pass('Ctrl+= / Ctrl+- / Ctrl+0, zoom buttons, Ctrl+wheel and Fit page zoom the PDF and keep the current page');

  // Single-page layout: only the current page is shown; wheel at the page end turns the page.
  await page.getByRole('button', {name: 'Continuous scrolling'}).click();
  await expect(page.getByRole('button', {name: 'Continuous scrolling'})).toHaveAttribute('aria-pressed', 'false');
  info = await viewportInfo(page); assert.equal(info.layout, 'single'); assert.equal(info.shown, 1);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 30 && await pageNumber(page) === 3; i++) { await page.mouse.wheel(0, 300); await page.waitForTimeout(120); }
  await settle(page);
  await waitPage(page, 4);
  await page.screenshot({path: join(out, variant + '-single.png')});
  await page.getByRole('button', {name: 'Continuous scrolling'}).click();
  await expect(page.getByRole('button', {name: 'Continuous scrolling'})).toHaveAttribute('aria-pressed', 'true');
  await waitPage(page, 4);
  pass('single-page layout shows one page and scrolling past its end turns to the next page');

  // Find jumps to the matching page and scrolls it into view.
  await page.getByRole('searchbox', {name: 'Find in PDF'}).fill('Page 9 marker');
  await page.getByRole('searchbox', {name: 'Find in PDF'}).press('Enter');
  await waitPage(page, 9);
  await expect(page.locator('#pdf .pdf-text .pdf-match')).toBeInViewport();
  pass('Find navigates to the match in continuous layout');

  // Editing still works in continuous layout and the layout follows the new page count.
  await pdfTool(page,"Organize pages","Insert blank page");
  await expect.poll(async () => (await viewportInfo(page)).slots).toBe(13);
  await expect(page.locator('#pdf .pdf-page-strip span')).toHaveText('/ 13');
  await expect(page.locator('#pdf .pdf-rail button[data-page]')).toHaveCount(13);
  await page.getByRole('button', {name: 'Undo PDF edit'}).click();
  await expect.poll(async () => (await viewportInfo(page)).slots).toBe(12);
  pass('page insertion and Undo update the continuous layout, rail and page count');

  // Acrobat-style All tools panel and quick-tool bar.
  const allTools = page.locator('#pdf .pdf-all-tools'), panel = page.locator('#pdf .pdf-tools'), quick = page.locator('#pdf .pdf-quick');
  await expect(allTools).toHaveAttribute('aria-expanded', 'true');
  await expect(panel.getByRole('heading', {name: 'Organize pages'})).toBeVisible();
  await panel.getByRole('button', {name: 'Back to all tools'}).click();
  await expect(panel.locator('.pdf-tools-list > button')).toHaveCount(14);
  for (const name of ['Edit a PDF', 'Organize pages', 'Add comments', 'Fill & Sign', 'Redact a PDF', 'Document']) await expect(panel.getByRole('button', {name, exact: true})).toBeVisible();
  await quick.getByRole('button', {name: 'Highlight text'}).click();
  await expect(quick.getByRole('button', {name: 'Highlight text'})).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#pdf .pdf-surface')).toHaveAttribute('data-mode', 'Highlight');
  await page.locator('#pdf .pdf-viewport').focus(); await page.keyboard.press('Escape');
  await expect(page.locator('#pdf .pdf-surface')).toHaveAttribute('data-mode', 'Read');
  await expect(quick.getByRole('button', {name: 'Select'})).toHaveAttribute('aria-pressed', 'true');
  await panel.getByRole('button', {name: 'Add comments', exact: true}).click();
  await panel.getByRole('button', {name: 'Rectangle', exact: true}).click();
  await expect(panel.getByRole('button', {name: 'Rectangle', exact: true})).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#pdf .pdf-surface')).toHaveAttribute('data-mode', 'Rectangle');
  await page.screenshot({path: join(out, variant + '-tools.png')});
  await quick.getByRole('button', {name: 'Select'}).click();
  await panel.getByRole('button', {name: 'Back to all tools'}).click();
  await panel.getByRole('searchbox', {name: 'Find a tool'}).fill('water');
  await expect(panel.locator('.pdf-tools-list > button')).toHaveText(['Add watermark']);
  await panel.getByRole('searchbox', {name: 'Find a tool'}).fill('');
  const slotWidth = () => page.evaluate(() => document.querySelector('#pdf .pdf-slot.pdf-active').offsetWidth);
  const withPanel = await slotWidth();
  await allTools.click(); await expect(panel).toBeHidden();
  await expect.poll(slotWidth).toBeGreaterThan(withPanel + 100);
  await allTools.click(); await expect(panel).toBeVisible();
  await expect.poll(slotWidth).toBe(withPanel);
  pass('All tools panel: categories, drill-in tools, Find a tool, quick-tool bar, Esc back to Select, fit width follows the panel');

  // Each tab has a close button; closing another tab keeps the current document and place.
  const tabNames = page.locator('#pdf .pdf-tabs .pdf-tab-name'), keepPage = await pageNumber(page);
  const confirmDiscard = async () => { const d = page.getByRole('dialog'); if (await d.isVisible().catch(() => false)) await d.getByRole('button', {name: 'Continue'}).click(); };
  await page.getByRole('button', {name: 'New PDF tab'}).click();
  await expect(tabNames).toHaveCount(2);
  const closeStyles = await page.locator('#pdf .pdf-tab').evaluateAll(tabs => tabs.map(tab => {
    const name = tab.querySelector('.pdf-tab-name').getBoundingClientRect(), close = tab.querySelector('.pdf-tab-close'), rect = close.getBoundingClientRect(), icon = close.querySelector('svg').getBoundingClientRect(), style = getComputedStyle(close);
    return {centerOffset: Math.abs(name.y + name.height / 2 - rect.y - rect.height / 2), iconOffset: Math.abs(icon.y + icon.height / 2 - rect.y - rect.height / 2), background: style.backgroundColor, color: style.color};
  }));
  for (const style of closeStyles) { assert.ok(style.centerOffset < 1); assert.ok(style.iconOffset < 1); assert.equal(style.background, 'rgb(180, 35, 50)'); assert.equal(style.color, 'rgb(255, 255, 255)'); }
  const blankName = await page.locator('#pdf .pdf-tab-active .pdf-tab-name').getAttribute('aria-label');
  await page.getByRole('button', {name: 'viewer.pdf', exact: true}).click();
  await waitPage(page, keepPage);
  await page.getByRole('button', {name: 'Close ' + blankName, exact: true}).click();
  await page.waitForTimeout(300);
  if (await page.getByRole('dialog').isVisible().catch(() => false)) {
    await page.getByRole('dialog').getByRole('button', {name: 'Cancel'}).click();
    await expect(tabNames).toHaveCount(2);
    await page.getByRole('button', {name: 'Close ' + blankName, exact: true}).click();
    await page.waitForTimeout(300); await confirmDiscard();
  }
  await expect(tabNames).toHaveCount(1);
  await expect(page.locator('#pdf .pdf-tab-active .pdf-tab-name')).toHaveAttribute('aria-label', 'viewer.pdf');
  await waitPage(page, keepPage);
  await page.getByRole('button', {name: 'New PDF tab'}).click();
  await expect(tabNames).toHaveCount(2);
  await page.locator('#pdf .pdf-tab-active .pdf-tab-name').click({button: 'middle'});
  await page.waitForTimeout(300); await confirmDiscard();
  await expect(tabNames).toHaveCount(1);
  await expect(page.locator('#pdf .pdf-tab-active .pdf-tab-name')).toHaveAttribute('aria-label', 'viewer.pdf');
  await waitPage(page, keepPage);
  await expect(page.locator('#pdf .pdf-slot.pdf-active')).toBeInViewport();
  await page.screenshot({path: join(out, variant + '-tabs.png')});
  pass('PDF tabs close from their x button or middle-click; the remaining document keeps its page');
  await page.screenshot({path: join(out, variant + '-desktop.png')});

  // Paired phone view uses the same viewer with touch scrolling.
  await pdfTool(page,"Document","Release editing to other device");
  await page.waitForFunction(async () => (await window.workspace.phoneStatus()).running);
  const pairing = await page.evaluate(() => window.workspace.phonePair());
  browser = await chromium.launch({headless: true, executablePath: checkChromium()});
  const mobile = await browser.newPage({viewport: {width: 384, height: 800}, isMobile: true, hasTouch: true});
  mobile.on('pageerror', e => errors.push('phone: ' + e.message));
  await mobile.goto(pairing.address + '/app#pair=' + new URL(pairing.link).searchParams.get('c'));
  await expect(mobile.locator('#link-state')).toContainText('Connected');
  await mobile.locator('#menu').click();
  await mobile.locator('#open-pdf').click();
  await expect(mobile.locator('#pdf .pdf-text')).toContainText('marker');
  assert.equal((await viewportInfo(mobile)).slots, 12);
  await expect(mobile.locator('#pdf .pdf-status')).not.toContainText('Open a PDF or create a new document.');
  const startPage = await pageNumber(mobile);
  await mobile.locator('#pdf .pdf-page-strip').getByRole('button', {name: 'Next PDF page'}).tap();
  await waitPage(mobile, startPage + 1);
  const phoneStrip = await mobile.evaluate(() => { const s = document.querySelector('#pdf .pdf-page-strip').getBoundingClientRect(); return s.right <= innerWidth && s.bottom <= innerHeight && s.width < 70; });
  assert.ok(phoneStrip, 'phone page strip fits on screen');
  await mobile.screenshot({path: join(out, variant + '-phone.png')});
  pass('paired phone shows the continuous viewer and page strip; Next page works by touch');

  // Phone: All tools opens as a drawer over the page and closes after choosing a tool.
  const phoneTools = mobile.locator('#pdf .pdf-tools');
  await expect(phoneTools).toBeHidden();
  await mobile.locator('#pdf .pdf-all-tools').tap();
  await expect(phoneTools).toBeVisible();
  assert.equal(await phoneTools.evaluate(e => getComputedStyle(e).position), 'absolute');
  await phoneTools.getByRole('button', {name: 'Add comments', exact: true}).tap();
  await phoneTools.getByRole('button', {name: 'Comment', exact: true}).tap();
  await expect(phoneTools).toBeHidden();
  await expect(mobile.locator('#pdf .pdf-quick').getByRole('button', {name: 'Add comment'})).toHaveAttribute('aria-pressed', 'true');
  const phoneQuick = await mobile.evaluate(() => { const q = document.querySelector('#pdf .pdf-quick').getBoundingClientRect(), s = document.querySelector('#pdf .pdf-page-strip').getBoundingClientRect(); return q.left >= 0 && q.bottom <= innerHeight && q.right < s.left; });
  assert.ok(phoneQuick, 'phone quick-tool bar fits beside the page strip');
  await mobile.screenshot({path: join(out, variant + '-phone-tools.png')});
  await mobile.locator('#pdf .pdf-quick').getByRole('button', {name: 'Select'}).tap();
  pass('phone All tools drawer closes after choosing a tool; quick-tool bar fits beside the page strip');

  assert.equal(calls, 0, 'no model calls');
  assert.deepEqual(errors, []);
  await writeFile(join(out, variant + '.json'), JSON.stringify({ok: true, variant, checks, modelCalls: calls, errors}, null, 2));
  console.log(variant + ' PDF viewer checks passed (' + checks.length + ')');
} catch (e) {
  if (app) await (await app.firstWindow()).screenshot({path: join(out, variant + '-failure.png')}).catch(() => {});
  await writeFile(join(out, variant + '.json'), JSON.stringify({ok: false, variant, checks, error: String(e.stack || e).slice(0, 3000), errors}, null, 2));
  throw e;
} finally {
  await browser?.close();
  if (app) { await app.evaluate(({dialog}) => { dialog.showMessageBoxSync = () => 1; }).catch(() => {}); await app.close().catch(() => {}); }
  await new Promise(r => server.close(r));
  await rm(profile, {recursive: true, force: true, maxRetries: 5, retryDelay: 300}).catch(() => {});
}
