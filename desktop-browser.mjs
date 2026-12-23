import { BrowserWindow, Menu, WebContentsView, clipboard, session, shell } from 'electron';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { isWalletServiceRequest, walletProviderEnabled } from './desktop-wallet-bridge.mjs';
import { addressTarget, createRequestPolicy, formatBrowserSearchResponse, parseWebUrl, searchUrl } from './browser-policy.mjs';
import { consequentialWords, formatMarks, markPage } from './page-marks.mjs';
import {
  formatAnnotationsForAgent, resolveAnnotationColor, runPageAnnotations
} from './browser-annotations.mjs';

const hash = image => createHash('sha256').update(image).digest('hex');
export const browserPartition = 'persist:gemma-browser';
const configured = new WeakSet();
const elementActions = new Set(['browser_click', 'browser_type', 'browser_select', 'browser_press']);
const keyCodes = { Enter: 'Return', Escape: 'Escape', Tab: 'Tab', Backspace: 'Backspace', ArrowUp: 'Up', ArrowDown: 'Down',
  ArrowLeft: 'Left', ArrowRight: 'Right', PageUp: 'PageUp', PageDown: 'PageDown', Home: 'Home', End: 'End', Space: 'Space' };
const MAX_TABS = 16;

/** Clear cookies, storage, and cache of the persistent browser profile (signs out of every site). */
export async function clearBrowserProfile() {
  const scope = session.fromPartition(browserPartition);
  await scope.clearStorageData();
  await scope.clearCache();
}

/**
 * A multi-tab browser view the agent and user can observe, highlight, annotate, and act in.
 * With lockedOrigin it hosts one local app (Agent Office): only that origin loads, single tab,
 * and any other link opens in the user's own browser instead.
 */
export function createBrowser(window, onPage, onAddressPointer, { partition = browserPartition, lockedOrigin = '', walletBridge = null, walletInstalled = false } = {}) {
  const scope = session.fromPartition(partition);
  const multiTab = !lockedOrigin;
  const sameOrigin = url => { try { return new URL(url).origin === lockedOrigin; } catch { return false; } };
  const openOutside = url => { try { const parsed = parseWebUrl(url); void shell.openExternal(parsed.href); } catch { /* not a web link */ } };
  const explicitOrigins = new Set();
  const permits = createRequestPolicy();
  let sequence = 0;
  let tabSeq = 0;
  let currentBounds = null;
  let pageCss = '';
  let annotateState = { active: false, tool: 'box', color: '#ef4444', note: '' };
  const tabList = [];
  let activeTab = null;

  if (!configured.has(scope)) {
    configured.add(scope);
    const allowed = permission => permission === 'clipboard-sanitized-write';
    scope.setPermissionRequestHandler((_contents, permission, callback) => callback(allowed(permission)));
    scope.setPermissionCheckHandler((_contents, permission) => allowed(permission));
    scope.on('will-download', event => event.preventDefault());
  }
  scope.webRequest.onBeforeRequest((request, callback) => {
    // Allow loaded Chrome extension assets/scripts/popups inside the main browser session.
    if (multiTab && request.url.startsWith('chrome-extension://')) return callback({ cancel: false });
    if (walletBridge && isWalletServiceRequest(request.url, walletBridge.reservedPorts)) return callback({ cancel: true });
    const origin = activeTab?.explicitOrigin || (lockedOrigin || undefined);
    void permits(request, origin).then(allowed => callback({ cancel: !allowed }));
  });

  const injectWallet = walletProviderEnabled({ installed: walletInstalled, lockedOrigin, partition });

  const summarizeTabs = () => tabList.map(t => {
    const url = t.page.isDestroyed() ? '' : t.page.getURL();
    const cleanUrl = url === 'about:blank' ? '' : url;
    const rawTitle = t.page.isDestroyed() ? '' : (t.page.getTitle() || '');
    let title = rawTitle.trim();
    if (!title && cleanUrl) {
      try { title = new URL(cleanUrl).hostname; } catch { title = cleanUrl; }
    }
    return {
      id: t.id,
      title: (title || 'New tab').slice(0, 80),
      url: cleanUrl,
      loading: !t.page.isDestroyed() && t.page.isLoadingMainFrame(),
      active: t === activeTab,
      annotationCount: t.annotationCount || 0
    };
  });

  const navigationFor = tab => {
    if (!tab || tab.page.isDestroyed()) {
      return { url: '', title: '', back: false, forward: false, loading: false, activeTabId: '', tabs: summarizeTabs(), annotating: annotateState.active };
    }
    const url = tab.page.getURL();
    const cleanUrl = url === 'about:blank' ? '' : url;
    const history = tab.page.navigationHistory;
    return {
      url: cleanUrl,
      title: tab.page.getTitle() || '',
      back: history.canGoBack(),
      forward: history.canGoForward(),
      loading: tab.page.isLoadingMainFrame(),
      activeTabId: tab.id,
      tabs: summarizeTabs(),
      annotating: annotateState.active,
      annotationCount: tab.annotationCount || 0
    };
  };

  const emitNavigation = () => onPage(navigationFor(activeTab));

  const resolveTab = tabId => {
    if (!tabId) return activeTab;
    const found = tabList.find(t => t.id === tabId);
    if (!found) throw new Error('Browser tab not found: ' + tabId + '. Call browser_tabs to see open tabs.');
    return found;
  };

  const inspectTab = (tab, operation, args = {}) => tab.page.executeJavaScriptInIsolatedWorld(1001, [{
    code: '(' + inspectPage.toString() + ')(' + JSON.stringify({ operation, ...args }) + ')'
  }]);

  const markTab = (tab, operation, args = {}) => tab.page.executeJavaScriptInIsolatedWorld(1001, [{
    code: '(' + markPage.toString() + ')(' + JSON.stringify({ operation, ...args }) + ')'
  }]);

  const annotateTab = async (tab, operation, args = {}) => {
    if (!tab || tab.page.isDestroyed()) return { url: '', title: '', selection: '', annotating: false, count: 0, items: [] };
    const url = tab.page.getURL();
    if (!url || url === 'about:blank') return { url: '', title: '', selection: '', annotating: false, count: 0, items: [] };
    const res = await tab.page.executeJavaScriptInIsolatedWorld(1001, [{
      code: '(' + runPageAnnotations.toString() + ')(' + JSON.stringify({ operation, ...args }) + ')'
    }]);
    if (res && typeof res.count === 'number' && res.count !== tab.annotationCount) {
      tab.annotationCount = res.count;
      emitNavigation();
    }
    return res;
  };

  async function applyPageCssTo(tab) {
    if (!tab || tab.page.isDestroyed()) return;
    if (tab.pageCssKey) await tab.page.removeInsertedCSS(tab.pageCssKey).catch(() => {});
    tab.pageCssKey = pageCss ? await tab.page.insertCSS(pageCss).catch(() => null) : null;
  }

  function applyLayoutToTabs() {
    for (const tab of tabList) {
      if (tab.page.isDestroyed()) continue;
      const show = Boolean(currentBounds) && tab === activeTab;
      if (currentBounds) {
        const b = tab._lastBounds;
        if (!b || b.x !== currentBounds.x || b.y !== currentBounds.y || b.width !== currentBounds.width || b.height !== currentBounds.height) {
          tab._lastBounds = { ...currentBounds };
          tab.view.setBounds(currentBounds);
        }
      }
      if (tab._lastVisible !== show) {
        tab._lastVisible = show;
        tab.view.setVisible(show);
      }
    }
  }

  function createTab({ activate = true } = {}) {
    if (multiTab && tabList.length >= MAX_TABS) {
      throw new Error(`Maximum ${MAX_TABS} browser tabs open. Close a tab first.`);
    }
    const view = new WebContentsView({ webPreferences: {
      session: scope, sandbox: true, contextIsolation: true, nodeIntegration: false,
      nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false, webSecurity: true,
      ...(injectWallet ? { preload: fileURLToPath(new URL('./desktop-wallet-preload.cjs', import.meta.url)), additionalArguments: ['--nebula-agent-wallet'] } : {})
    } });
    view.setVisible(false);
    window.contentView.addChildView(view);
    const page = view.webContents;
    const tab = {
      id: 'tab-' + (++tabSeq),
      view,
      page,
      unregisterWallet: walletBridge?.register(page, scope),
      explicitOrigin: lockedOrigin || undefined,
      latest: null,
      marks: undefined,
      pointer: undefined,
      pageCssKey: null,
      annotationCount: 0
    };

    page.on('dom-ready', () => {
      tab.pageCssKey = null;
      void applyPageCssTo(tab);
      if (tab === activeTab && annotateState.active) {
        void annotateTab(tab, 'set-mode', annotateState).catch(() => {});
      }
      emitNavigation();
    });

    page.on('page-title-updated', () => emitNavigation());

    page.on('context-menu', (_event, params) => {
      const flags = params.editFlags;
      const items = params.isEditable
        ? [{ role: 'cut', enabled: flags.canCut }, { role: 'copy', enabled: flags.canCopy }, { role: 'paste', enabled: flags.canPaste },
          { type: 'separator' }, { role: 'selectAll' }]
        : [{ role: 'copy', enabled: Boolean(params.selectionText) }, { role: 'selectAll' }];
      if (multiTab && params.selectionText && params.selectionText.trim()) {
        items.push({ type: 'separator' }, {
          label: 'Highlight selection for AI',
          click: () => { void annotateTab(tab, 'highlight-selection', { color: '#fde047', note: '', author: 'user' }).catch(() => {}); }
        });
      }
      if (params.linkURL) {
        items.push({ type: 'separator' });
        if (multiTab && /^https?:\/\//i.test(params.linkURL)) {
          items.push({
            label: 'Open link in new tab',
            click: () => { void newTab(params.linkURL, { active: true, manual: true }).catch(() => {}); }
          });
        }
        items.push({ label: 'Copy link address', click: () => clipboard.writeText(params.linkURL) });
      }
      Menu.buildFromTemplate(items).popup({ window });
    });

    page.setWindowOpenHandler(({ url, disposition }) => {
      if (lockedOrigin) { openOutside(url); return { action: 'deny' }; }
      try { parseWebUrl(url); } catch { return { action: 'deny' }; }
      if (disposition === 'foreground-tab' || disposition === 'background-tab') {
        const active = disposition === 'foreground-tab';
        setImmediate(() => {
          void newTab(url, { active, manual: false }).catch(error => console.error('Browser new-tab link:', error.message));
        });
        return { action: 'deny' };
      }
      return { action: 'allow', overrideBrowserWindowOptions: {
        parent: window, width: 560, height: 760, autoHideMenuBar: true, backgroundColor: '#ffffff',
        webPreferences: { session: scope, preload: '', additionalArguments: [], sandbox: true, contextIsolation: true,
          nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false, webSecurity: true }
      } };
    });

    page.on('did-create-window', child => {
      child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      child.webContents.on('will-navigate', (event, url) => { try { parseWebUrl(event.url || url); } catch { event.preventDefault(); } });
    });

    page.on('will-navigate', (event, url) => {
      const target = event.url || url;
      if (lockedOrigin) { if (!sameOrigin(target)) { event.preventDefault(); openOutside(target); } return; }
      try { parseWebUrl(target); } catch { event.preventDefault(); }
    });

    const committed = () => {
      tab.latest = null;
      tab.marks = undefined;
      tab.pointer = undefined;
      tab.annotationCount = 0;
      if (!lockedOrigin && page.getURL().startsWith('http')) {
        try {
          if (new URL(page.getURL()).origin !== tab.explicitOrigin) tab.explicitOrigin = undefined;
        } catch {}
      }
      emitNavigation();
    };
    page.on('did-navigate', committed);
    page.on('did-navigate-in-page', (_event, _url, main) => { if (main) committed(); });
    page.on('did-start-loading', emitNavigation);
    page.on('did-stop-loading', emitNavigation);

    tabList.push(tab);
    if (activate || !activeTab) {
      activeTab = tab;
    }
    applyLayoutToTabs();
    emitNavigation();
    return tab;
  }

  function switchTab(tabId) {
    const next = resolveTab(tabId);
    if (next === activeTab) return navigationFor(activeTab);
    const prev = activeTab;
    activeTab = next;
    applyLayoutToTabs();
    if (annotateState.active) {
      if (prev && !prev.page.isDestroyed()) void annotateTab(prev, 'set-mode', { ...annotateState, active: false }).catch(() => {});
      void annotateTab(next, 'set-mode', annotateState).catch(() => {});
    }
    const nav = navigationFor(activeTab);
    onPage(nav);
    return nav;
  }

  function closeTab(tabId) {
    const idx = tabList.findIndex(t => t.id === tabId);
    if (idx < 0) return navigationFor(activeTab);
    const [tab] = tabList.splice(idx, 1);
    tab.unregisterWallet?.();
    if (!window.isDestroyed()) window.contentView.removeChildView(tab.view);
    if (!tab.page.isDestroyed()) tab.page.close();
    if (!tabList.length) {
      activeTab = null;
      createTab({ activate: true });
    } else if (activeTab === tab) {
      activeTab = tabList[Math.min(idx, tabList.length - 1)];
      applyLayoutToTabs();
    }
    const nav = navigationFor(activeTab);
    onPage(nav);
    return nav;
  }

  const captureImageFor = async tab => {
    for (let attempt = 1; ; attempt++) {
      try { return await tab.page.capturePage(undefined, { stayHidden: true }); }
      catch (error) { if (attempt >= 3 || tab.page.isDestroyed()) throw error; await delay(250); }
    }
  };

  async function navigateTab(tab, input, manual = true, showAddressPointer = !manual) {
    const url = parseWebUrl(manual ? addressTarget(input) : input);
    if (walletBridge && isWalletServiceRequest(url.href, walletBridge.reservedPorts)) {
      throw new Error('The Agent Wallet service is not available to browser pages.');
    }
    const previousOrigin = tab.explicitOrigin;
    if (manual) {
      explicitOrigins.add(url.origin);
      tab.explicitOrigin = url.origin;
    } else if (!await permits({ url: url.href, method: 'GET' }, tab.explicitOrigin)) {
      throw new Error('The destination is unavailable. Open a private site yourself in the address bar.');
    }
    tab.latest = null;
    if (showAddressPointer && tab === activeTab) {
      onAddressPointer();
      await delay(450);
    }
    try {
      let timer;
      let ready;
      try {
        await new Promise((resolve, reject) => {
          ready = resolve;
          timer = setTimeout(() => reject(new Error('The page did not become ready in 25 seconds.')), 25000);
          tab.page.once('dom-ready', ready);
          void tab.page.loadURL(url.href).then(resolve, error => {
            if (error.code !== 'ERR_ABORTED' && error.errno !== -3) reject(error);
          });
        });
      } finally {
        clearTimeout(timer);
        tab.page.removeListener('dom-ready', ready);
      }
    } catch (error) {
      if (tab.page.getURL().startsWith('http') && new URL(tab.page.getURL()).origin === previousOrigin) {
        tab.explicitOrigin = previousOrigin;
      }
      throw error;
    }
    return tab.page.getURL();
  }

  async function newTab(url = '', { active = true, manual = true } = {}) {
    if (!multiTab) {
      if (url) await navigateTab(activeTab, url, manual, false);
      return navigationFor(activeTab);
    }
    const tab = createTab({ activate: active !== false });
    if (url && String(url).trim()) {
      await navigateTab(tab, url, manual, false);
    }
    return { ...navigationFor(activeTab), createdTabId: tab.id, createdUrl: tab.page.getURL() };
  }

  function navigate(input, manual = true, showAddressPointer = !manual) {
    return navigateTab(activeTab, input, manual, showAddressPointer);
  }

  function traverse(action) {
    const tab = activeTab;
    const history = tab.page.navigationHistory;
    const offset = action === 'back' ? -1 : action === 'forward' ? 1 : 0;
    const target = history.getEntryAtIndex(history.getActiveIndex() + offset);
    if (!target?.url.startsWith('http')) return navigationFor(tab);
    const targetOrigin = new URL(target.url).origin;
    tab.explicitOrigin = explicitOrigins.has(targetOrigin) ? targetOrigin : undefined;
    tab.latest = null;
    if (offset) history.goToOffset(offset);
    else tab.page.reload();
    return navigationFor(tab);
  }

  async function showPointer(tab, point) {
    const previous = tab.pointer || { x: point.x, y: Math.max(0, point.y - 42) };
    await inspectTab(tab, 'cursor', previous);
    await delay(45);
    await inspectTab(tab, 'cursor', point);
    tab.page.sendInputEvent({ type: 'mouseMove', ...point });
    tab.pointer = point;
    await delay(270);
    await inspectTab(tab, 'pulse');
    await delay(170);
  }

  function key(tab, name) {
    const keyCode = keyCodes[name];
    tab.page.sendInputEvent({ type: 'keyDown', keyCode });
    if (name === 'Enter') tab.page.sendInputEvent({ type: 'char', keyCode: '\r' });
    if (name === 'Space') tab.page.sendInputEvent({ type: 'char', keyCode: ' ' });
    tab.page.sendInputEvent({ type: 'keyUp', keyCode });
  }

  async function settle(tab, url) {
    await delay(500);
    for (let waited = 0; tab.page.isLoadingMainFrame() && waited < 8000; waited += 250) await delay(250);
    return { url: tab.page.getURL(), navigated: tab.page.getURL() !== url };
  }

  function requireMarks(tab, url) {
    if (!url.startsWith('http')) throw new Error('No page is open. Open a URL or search first.');
    if (!tab.marks || tab.marks.url !== url) throw new Error('Element numbers come from browser_observe. Observe this page first.');
  }

  async function element(tab, operation, args, url) {
    requireMarks(tab, url);
    const result = await markTab(tab, operation, { ...args, index: args.element, generation: tab.marks.generation });
    if (result?.error) throw new Error(result.error);
    return result;
  }

  async function preflight(name, args) {
    if (walletBridge?.hasPending()) throw new Error('An Agent Wallet request is waiting for its owner.');
    const tab = activeTab;
    const url = tab.page.getURL();
    const host = url.startsWith('http') ? new URL(url).host : 'the page';
    if (name === 'browser_click') {
      const { info } = await element(tab, 'info', args, url);
      const toggles = ['checkbox', 'radio', 'switch', 'textbox', 'searchbox', 'combobox', 'slider', 'tab', 'option', 'menuitemcheckbox'];
      if ((info.submit && !info.search) || (!toggles.includes(info.role) && consequentialWords.test(info.label))) {
        return { title: 'Click "' + (info.label || info.role) + '" on ' + host, detail: url + '\n' + info.role + (info.submit ? ' (submits a form)' : '') + ': ' + info.label };
      }
    }
    if (name === 'browser_type' && args.submit) {
      const { info } = await element(tab, 'info', args, url);
      if (info.search) return null;
      return { title: 'Type and submit on ' + host, detail: url + '\nField: ' + info.label + '\nText: ' + args.text };
    }
    if (name === 'browser_press' && args.key === 'Enter') {
      const focused = await markTab(tab, 'focused');
      if (focused && !focused.search && (focused.inForm || focused.editable || focused.submit)) {
        return { title: 'Press Enter on ' + host, detail: url + '\nFocused: ' + focused.role + ' "' + focused.label + '" (may submit)' };
      }
    }
    if (name === 'browser_click_control' && consequentialWords.test(args.label)) {
      return { title: 'Click "' + args.label + '" on ' + host, detail: url };
    }
    return null;
  }

  async function runElementAction(tab, name, args) {
    const url = tab.page.getURL();
    if (name === 'browser_press') {
      if (!url.startsWith('http')) throw new Error('No page is open.');
      tab.page.focus();
      key(tab, args.key);
      const landed = await settle(tab, url);
      return { data: { ...landed, status: 'Pressed ' + args.key + '. Observe again to verify.' } };
    }
    if (name === 'browser_select') {
      const result = await element(tab, 'select', { ...args, option: args.option }, url);
      return { data: { url, status: 'Selected "' + result.selected + '" in [' + args.element + '].' } };
    }
    if (name === 'browser_click') {
      const { info, point } = await element(tab, 'point', args, url);
      if (!point.hit) throw new Error('Element [' + args.element + '] is covered by something else (maybe a dialog or banner). Observe again and close it first.');
      tab.page.focus();
      await showPointer(tab, point);
      if (tab.page.getURL() !== url) throw new Error('Page changed before clicking.');
      tab.page.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point });
      tab.page.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point });
      const landed = await settle(tab, url);
      return { data: { ...landed, status: 'Clicked [' + args.element + '] ' + info.role + ' "' + info.label + '". Observe again to verify.' } };
    }
    const focus = await element(tab, 'focus', { ...args, clear: args.clear !== false }, url);
    if (focus.info.sensitive) throw new Error('Field [' + args.element + '] is a password or payment field. Ask the user to type it themselves in the browser panel.');
    tab.page.focus();
    await showPointer(tab, focus.point);
    tab.page.insertText(args.text);
    await delay(150);
    const { value } = await element(tab, 'value', args, url);
    if (args.submit) key(tab, 'Enter');
    const landed = args.submit ? await settle(tab, url) : { url, navigated: false };
    return { data: { ...landed, field: focus.info.label, valueNow: value,
      status: 'Typed into [' + args.element + ']' + (args.submit ? ' and pressed Enter' : '') + '. Observe again to verify.' } };
  }

  async function run(name, args = {}) {
    if (walletBridge?.hasPending()) throw new Error('An Agent Wallet request is waiting for its owner.');

    // Multi-tab management tools
    if (name === 'browser_tabs') {
      return { data: { activeTabId: activeTab?.id || '', tabs: summarizeTabs() } };
    }
    if (name === 'browser_new_tab') {
      const res = await newTab(args.url || '', { active: args.active !== false, manual: false });
      return { data: { tabId: res.createdTabId, url: res.createdUrl === 'about:blank' ? '' : res.createdUrl, activeTabId: res.activeTabId, tabs: res.tabs, status: args.url ? 'Opened in new tab.' : 'Opened blank tab.' } };
    }
    if (name === 'browser_switch_tab') {
      const nav = switchTab(args.tabId);
      return { data: { activeTabId: nav.activeTabId, url: nav.url, title: nav.title, tabs: nav.tabs, status: 'Switched to tab ' + nav.activeTabId + '.' } };
    }
    if (name === 'browser_close_tab') {
      const nav = closeTab(args.tabId);
      return { data: { closed: args.tabId, activeTabId: nav.activeTabId, tabs: nav.tabs, status: 'Closed tab ' + args.tabId + '.' } };
    }

    // Highlight & Annotation tools
    if (name === 'browser_annotations') {
      const tab = resolveTab(args.tabId);
      const state = await annotateTab(tab, 'get');
      const summary = formatAnnotationsForAgent(state);
      return { data: { tabId: tab.id, ...state, summary: summary || 'No highlights, selections, or annotations on this page.' } };
    }
    if (name === 'browser_highlight') {
      const tab = resolveTab(args.tabId);
      if (!tab.page.getURL().startsWith('http')) throw new Error('No page is open in this tab.');
      const res = await annotateTab(tab, 'highlight-text', {
        text: args.text, color: resolveAnnotationColor(args.color, '#38bdf8'), note: args.note || '', author: 'ai'
      });
      if (res?.error) throw new Error(res.error);
      return { data: { tabId: tab.id, id: res.added, count: res.count, status: 'Highlighted text on the page.' } };
    }

    const tab = (name === 'browser_observe' || name === 'browser_read') ? resolveTab(args.tabId) : activeTab;
    const url = tab.page.getURL();
    if (elementActions.has(name)) return runElementAction(tab, name, args);
    if (name === 'browser_open') {
      const landed = await navigateTab(tab, args.url, false);
      return { data: { tabId: tab.id, url: landed, status: 'Opened. Observe the page before using it as a source.' } };
    }
    if (name === 'browser_search') {
      const landed = await navigateTab(tab, searchUrl(args.query), false);
      const details = await inspectTab(tab, 'observe').catch(() => null);
      return { data: formatBrowserSearchResponse({ tabId: tab.id, url: landed, query: args.query, links: details?.links || [] }) };
    }
    if (name === 'browser_read') {
      if (!url.startsWith('http')) throw new Error('No page is open. Open a URL or search first.');
      const reading = await inspectTab(tab, 'read', { offset: args.offset });
      if (tab.page.getURL() !== url) throw new Error('Page changed during reading. Try again.');
      const ann = await annotateTab(tab, 'get').catch(() => null);
      const annSummary = formatAnnotationsForAgent(ann);
      return { data: { tabId: tab.id, url, ...reading, ...(annSummary ? { userAnnotations: annSummary } : {}) } };
    }
    if (name === 'browser_observe') {
      if (!url.startsWith('http')) throw new Error('No page is open. Open a URL or search first.');
      const details = await inspectTab(tab, 'observe');
      const collected = await markTab(tab, 'collect');
      const ann = await annotateTab(tab, 'get').catch(() => null);
      const annSummary = formatAnnotationsForAgent(ann);
      tab.marks = { generation: collected.generation, url };
      let screenshot = null;
      if (args.visual) {
        await markTab(tab, 'overlay');
        try { screenshot = await captureImageFor(tab); } finally { await markTab(tab, 'clear-overlay').catch(() => {}); }
      }
      const image = screenshot?.toPNG();
      if (tab.page.getURL() !== url) throw new Error('Page changed during observation. Observe again.');
      if (image && !image.length) throw new Error('The browser preview has no visible area.');
      tab.latest = { ...details, id: ++sequence, url, screenshot };
      const page_ = details.page.split('\nControls:')[0];
      const annBlock = annSummary ? `\n\nUser highlights & annotations on this page:\n${annSummary}` : '';
      return { data: {
        observation: sequence, tabId: tab.id, url, ...details,
        ...(tabList.length > 1 ? { openTabs: summarizeTabs().map(t => `${t.id}${t.active ? ' (active)' : ''}: ${t.title} — ${t.url}`) } : {}),
        ...(annSummary ? { userAnnotations: annSummary } : {}),
        page: page_ + annBlock + '\n\nInteractive elements (use the number with browser_click, browser_type, browser_select):\n' + formatMarks(collected.items)
      }, image };
    }

    const previous = tab.latest;
    tab.latest = null;
    if (!previous || previous.id !== args.observation || previous.url !== url) {
      throw new Error('Observation is stale. Observe again.');
    }
    if (name === 'browser_follow_link') {
      const link = previous.links.find(entry => entry.url === args.url);
      if (!link || !await inspectTab(tab, 'has-link', { href: link.url })) {
        throw new Error('This link is no longer present. Observe again and choose a link from the result.');
      }
      const point = await inspectTab(tab, 'find-link', { href: link.url });
      if (point) await showPointer(tab, point);
      if (tab.page.getURL() !== url) throw new Error('Page changed before the link could be followed.');
      const landed = await navigateTab(tab, link.url, false, !point);
      return { data: { tabId: tab.id, url: landed, from: url, requestedUrl: link.url, status: 'Followed observed link.', pointerLocation: point ? 'page' : 'address bar' } };
    }
    const current = await inspectTab(tab, 'observe');
    if (current.viewport.width !== previous.viewport.width || current.viewport.height !== previous.viewport.height) {
      throw new Error('The page changed. Observe again before acting.');
    }
    if (name === 'browser_scroll') {
      await inspectTab(tab, 'scroll', { dy: args.dy });
      return { data: { tabId: tab.id, url, status: 'Scrolled. Observe again.' } };
    }
    let point;
    if (name === 'browser_click_point') {
      if (!previous.screenshot) throw new Error('Observe with a screenshot (visual) before clicking a spot.');
      if (!lockedOrigin && !sameClickRegion(previous.screenshot, await captureImageFor(tab), previous.viewport, args)) {
        throw new Error('The click area changed. If the target is a link, observe with visual=false and follow its URL.');
      }
      point = { x: args.x, y: args.y };
    } else {
      point = await inspectTab(tab, 'find', { role: args.role, label: args.label });
      if (!point) throw new Error('Could not find one matching visible control. Observe again.');
    }
    tab.page.focus();
    await showPointer(tab, point);
    if (tab.page.getURL() !== url) throw new Error('Page changed before clicking.');
    tab.page.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point });
    tab.page.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point });
    return { data: { tabId: tab.id, url, status: 'Clicked. Observe again to verify.', ...point } };
  }

  // Create initial tab
  createTab({ activate: true });

  return {
    run, preflight, navigate,
    navigation: () => navigationFor(activeTab),
    traverse, extended: true,
    url: () => {
      const u = activeTab && !activeTab.page.isDestroyed() ? activeTab.page.getURL() : '';
      return u === 'about:blank' ? '' : u;
    },
    capture: async (tabId) => (await captureImageFor(resolveTab(tabId))).toPNG(),
    partition,
    session: scope,
    tabs: summarizeTabs,
    newTab,
    switchTab,
    closeTab,
    getAnnotations: tabId => annotateTab(resolveTab(tabId), 'get'),
    highlightSelection: ({ color = '#fde047', note = '' } = {}) =>
      annotateTab(activeTab, 'highlight-selection', { color: resolveAnnotationColor(color, '#fde047'), note, author: 'user' }),
    highlightText: ({ text, color = '#38bdf8', note = '', tabId } = {}) =>
      annotateTab(resolveTab(tabId), 'highlight-text', { text, color: resolveAnnotationColor(color, '#38bdf8'), note, author: 'user' }),
    setAnnotateMode: async ({ active = false, tool = 'box', color = '#ef4444', note = '' } = {}) => {
      annotateState = { active: Boolean(active), tool: tool || 'box', color: resolveAnnotationColor(color, '#ef4444'), note: String(note || '') };
      const res = await annotateTab(activeTab, 'set-mode', annotateState);
      emitNavigation();
      return res;
    },
    undoAnnotation: () => annotateTab(activeTab, 'undo'),
    clearAnnotations: () => annotateTab(activeTab, 'clear'),
    captureAnnotated: async () => {
      const tab = activeTab;
      if (!tab || tab.page.isDestroyed() || !tab.page.getURL().startsWith('http')) {
        throw new Error('Open a web page first.');
      }
      const state = await annotateTab(tab, 'get');
      const png = (await captureImageFor(tab)).toPNG();
      return {
        tabId: tab.id,
        url: tab.page.getURL(),
        title: tab.page.getTitle() || '',
        annotations: state,
        summary: formatAnnotationsForAgent(state),
        imageBase64: png.toString('base64')
      };
    },
    setPageStyle(css) {
      pageCss = String(css || '');
      return Promise.all(tabList.map(t => applyPageCssTo(t)));
    },
    layout(bounds) {
      currentBounds = bounds || null;
      applyLayoutToTabs();
    },
    async blank() {
      currentBounds = null;
      for (const tab of tabList) {
        tab.view.setVisible(false);
        tab.latest = null;
        tab.marks = undefined;
        tab.pointer = undefined;
        tab.annotationCount = 0;
        if (!tab.page.isDestroyed()) await tab.page.loadURL('about:blank').catch(() => {});
      }
    },
    close() {
      for (const tab of tabList.splice(0)) {
        tab.unregisterWallet?.();
        if (!window.isDestroyed()) window.contentView.removeChildView(tab.view);
        if (!tab.page.isDestroyed()) tab.page.close();
      }
      activeTab = null;
    }
  };
}

function sameClickRegion(before, after, viewport, { x, y }) {
  const { width, height } = before.getSize();
  const size = after.getSize();
  if (!width || !height || width !== size.width || height !== size.height) return false;
  const left = Math.max(0, Math.round(x * width / viewport.width) - 12);
  const top = Math.max(0, Math.round(y * height / viewport.height) - 12);
  const rectangle = { x: left, y: top, width: Math.min(25, width - left), height: Math.min(25, height - top) };
  return hash(before.crop(rectangle).toBitmap()) === hash(after.crop(rectangle).toBitmap());
}

function inspectPage({ operation, role, label, x, y, dy, offset, href }) {
  const roleOf = element => element.getAttribute('role') || ({
    BUTTON: 'button', A: 'link', INPUT: element.type === 'checkbox' ? 'checkbox' : 'button'
  })[element.tagName];
  const labelOf = element => (element.getAttribute('aria-label') || element.innerText || element.value || '').trim();
  const controls = () => [...document.querySelectorAll('button,a[href],input[type=button],input[type=submit],input[type=checkbox],[role]')]
    .filter(element => element.getClientRects().length && roleOf(element) && labelOf(element));
  if (operation === 'observe' || operation === 'read') {
    const main = [...document.querySelectorAll('main, article, [role=main]')]
      .find(element => element.getClientRects().length && element.innerText?.trim().length >= 120);
    const text = ((main || document.body)?.innerText || '').trim().slice(0, 52000);
    if (operation === 'read') {
      const end = offset + 5000;
      return {
        title: document.title, text: text.slice(offset, end),
        nextOffset: end < text.length && end <= 50000 ? end : null
      };
    }
    const elements = controls();
    const names = elements.slice(0, 55).map(element => roleOf(element) + ': ' + labelOf(element).slice(0, 120));
    const links = new Map();
    for (const anchor of document.querySelectorAll('a[href]')) {
      if (!/^https?:$/.test(anchor.protocol) || anchor.href.length > 2048 || !anchor.getClientRects().length) continue;
      const label = labelOf(anchor).replace(/\s+/g, ' ').slice(0, 110);
      if (!links.has(anchor.href) || (!links.get(anchor.href).label && label)) {
        links.set(anchor.href, { label, url: anchor.href });
      }
      if (links.size >= 45) break;
    }
    return {
      viewport: { width: innerWidth, height: innerHeight },
      page: [document.title, text.slice(0, 6000), 'Controls:', ...names].join('\n').slice(0, 8500),
      links: [...links.values()]
    };
  }
  if (operation === 'has-link') {
    return [...document.querySelectorAll('a[href]')].some(element => element.href === href && element.getClientRects().length);
  }
  if (operation === 'find-link') {
    const matching = [...document.querySelectorAll('a[href]')].filter(anchor =>
      anchor.href === href && anchor.getClientRects().length);
    const centers = element => [...element.getClientRects()].map(rect => ({
      x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2)
    }));
    const hit = element => centers(element).find(point => element.contains(document.elementFromPoint(point.x, point.y)));
    for (const element of matching) {
      const point = hit(element);
      if (point) return point;
    }
    if (!matching.length) return null;
    matching[0].scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    return hit(matching[0]) || null;
  }
  if (operation === 'find') {
    const matches = controls().filter(element => roleOf(element) === role && labelOf(element) === label);
    if (matches.length !== 1) return null;
    const element = matches[0];
    element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const rectangle = element.getBoundingClientRect();
    const center = { x: Math.round(rectangle.x + rectangle.width / 2), y: Math.round(rectangle.y + rectangle.height / 2) };
    return element.contains(document.elementFromPoint(center.x, center.y)) ? center : null;
  }
  if (operation === 'scroll') {
    window.scrollBy({ top: dy, behavior: 'instant' });
    return;
  }
  let cursor = document.getElementById('gemma-harness-cursor');
  if (operation === 'pulse') {
    cursor?.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.35)' }, { transform: 'scale(1)' }], { duration: 320 });
    return;
  }
  if (!cursor) {
    const ns = 'http://www.w3.org/2000/svg';
    const make = (name, attributes, parent) => {
      const element = document.createElementNS(ns, name);
      for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
      parent?.appendChild(element);
      return element;
    };
    cursor = make('svg', { id: 'gemma-harness-cursor', 'aria-hidden': 'true', viewBox: '190 190 850 880', width: '30', height: '31' });
    const defs = make('defs', {}, cursor);
    const arrowFill = make('linearGradient', { id: 'gemma-harness-cursor-arrow', x1: '0', y1: '0', x2: '1', y2: '1' }, defs);
    make('stop', { offset: '0', 'stop-color': '#fbfcff' }, arrowFill);
    make('stop', { offset: '1', 'stop-color': '#dde1ee' }, arrowFill);
    const starFill = make('radialGradient', { id: 'gemma-harness-cursor-star', cx: '0.45', cy: '0.5', r: '0.6' }, defs);
    make('stop', { offset: '0', 'stop-color': '#ffffff' }, starFill);
    make('stop', { offset: '0.3', 'stop-color': '#b88cff' }, starFill);
    make('stop', { offset: '1', 'stop-color': '#38b8ff' }, starFill);
    make('path', { d: 'M215 215 L1018 616 L630 648 C590 680 555 820 546 1045 Z', fill: 'url(#gemma-harness-cursor-arrow)',
      stroke: '#2c2f36', 'stroke-width': '30', 'stroke-linejoin': 'round' }, cursor);
    make('path', { d: 'M810 748 Q830 840 918 860 Q830 880 810 972 Q790 880 700 860 Q790 840 810 748 Z', fill: 'url(#gemma-harness-cursor-star)',
      stroke: '#2c2f36', 'stroke-width': '24', 'stroke-linejoin': 'round' }, cursor);
    cursor.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483647;overflow:visible;margin:-1px 0 0 -1px;' +
      'transform-origin:1px 1px;filter:drop-shadow(0 1px 3px #0008);transition:left 240ms ease,top 240ms ease;';
    document.documentElement.appendChild(cursor);
  }
  cursor.style.left = x + 'px';
  cursor.style.top = y + 'px';
}
