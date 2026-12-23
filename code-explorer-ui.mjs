// Built-in VS Code–style Code Explorer UI: project file tree, multi-file tabs, always-editable syntax-highlighted code, new/save/save-as, language picker & find.
import { highlightLines } from './code-highlight.mjs';
import {
  SELECTABLE_LANGUAGES,
  badgeForLanguage,
  defaultExtensionForLanguage,
  detectLanguage,
  languageLabel,
  suggestedFilenameForLanguage
} from './code-languages.mjs';

const ICON_SVG = {
  newFile: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M9 2H4a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V6L9 2Z"/><path d="M9 2v4h4"/><path d="M8 8.5v3.5M6.25 10.25h3.5"/></svg>',
  newFolder: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2 4.2A1.2 1.2 0 0 1 3.2 3h2.9l1.3 1.5h5.4A1.2 1.2 0 0 1 14 5.7v6.1a1.2 1.2 0 0 1-1.2 1.2H3.2A1.2 1.2 0 0 1 2 11.8Z"/><path d="M8 7v3.5M6.25 8.75h3.5"/></svg>',
  plus: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M8 3.2v9.6M3.2 8h9.6"/></svg>',
  refresh: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M13 8a5 5 0 1 1-1.5-3.6M13 2.5v3h-3"/></svg>',
  collapse: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4.5h10M3 8h6M3 11.5h10M11 6.5 13 8l-2 1.5"/></svg>',
  sidebar: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2.5" width="12" height="11" rx="1.5"/><path d="M6 2.5v11"/></svg>',
  folder: '<svg class="code-folder-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2 4.2A1.2 1.2 0 0 1 3.2 3h2.9l1.3 1.5h5.4A1.2 1.2 0 0 1 14 5.7v6.1a1.2 1.2 0 0 1-1.2 1.2H3.2A1.2 1.2 0 0 1 2 11.8Z"/></svg>',
  rename: '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M11.2 2.8a1.5 1.5 0 0 1 2.1 2.1L5.8 12.4 2.5 13.5l1.1-3.3 7.6-7.4Z"/></svg>',
  trash: '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2.8 4.2h10.4M6 2.5h4M4.5 4.2l.6 8.8a1 1 0 0 0 1 1h3.8a1 1 0 0 0 1-1l.6-8.8"/></svg>'
};

function cleanError(error) {
  return String(error?.message || error || 'Operation failed.').replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function parentDirOf(relPath = '') {
  const idx = String(relPath || '').lastIndexOf('/');
  return idx >= 0 ? relPath.slice(0, idx) : '';
}

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function svgFrom(markup) {
  const tpl = document.createElement('template');
  tpl.innerHTML = markup;
  return tpl.content.firstElementChild;
}

export function initializeCodeExplorer({ root, api, getFolder, onChooseFolder, onStateChange = () => {} }) {
  let currentFolder = '';
  let rootName = '';
  let expanded = new Set();
  let dirCache = new Map();
  let selectedDir = '';
  let filterText = '';
  let searchResults = null;
  let searchTimer = 0;
  let searchSeq = 0;
  let tabs = []; // { path, name, ext, language, languageLabel, content, savedContent, mtimeMs, size, lineCount, eol, encoding, binary, tooLarge, dirty, untitled, externalPath, activeLine, activeCol, scrollTop, scrollLeft, selStart, selEnd }
  let activePath = null;
  let untitledSeq = 1;
  let wrapLines = false;
  let findOpen = false;
  let findQuery = '';
  let findMatches = []; // [{ lineIndex, startOffset, endOffset, el }]
  let findIndex = -1;
  let noteTimer = 0;
  let initialized = false;
  let inlineDraft = null; // { mode: 'file'|'folder'|'rename', dir, targetPath?, initialValue?, depth }
  let langPickerOpen = false;
  let langPickerQuery = '';
  let savingKeys = new Set();

  // Live editor DOM handles (reused smoothly across edits in the active tab)
  let editorEls = null; // { path, gutter, surface, hlLayer, inputLayer, gutterCount }
  let hlRaf = 0;

  // Build static DOM skeleton once
  root.replaceChildren();
  const shell = el('div', 'code-shell');
  const workspace = el('div', 'code-workspace');

  // --- Left Explorer Sidebar ---
  const sidebar = el('aside', 'code-sidebar');
  sidebar.setAttribute('aria-label', 'Project files');
  const sidebarHead = el('div', 'code-sidebar-head');
  sidebarHead.append(el('span', 'code-sidebar-title', 'Explorer'));
  const sidebarActions = el('div', 'code-sidebar-actions');

  const newFileBtn = el('button', 'code-icon-btn');
  newFileBtn.type = 'button'; newFileBtn.title = 'New File'; newFileBtn.setAttribute('aria-label', 'New File');
  newFileBtn.append(svgFrom(ICON_SVG.newFile));

  const newFolderBtn = el('button', 'code-icon-btn');
  newFolderBtn.type = 'button'; newFolderBtn.title = 'New Folder'; newFolderBtn.setAttribute('aria-label', 'New Folder');
  newFolderBtn.append(svgFrom(ICON_SVG.newFolder));

  const refreshBtn = el('button', 'code-icon-btn');
  refreshBtn.type = 'button'; refreshBtn.title = 'Refresh Explorer'; refreshBtn.setAttribute('aria-label', 'Refresh Explorer');
  refreshBtn.append(svgFrom(ICON_SVG.refresh));

  const collapseBtn = el('button', 'code-icon-btn');
  collapseBtn.type = 'button'; collapseBtn.title = 'Collapse folders'; collapseBtn.setAttribute('aria-label', 'Collapse folders');
  collapseBtn.append(svgFrom(ICON_SVG.collapse));

  sidebarActions.append(newFileBtn, newFolderBtn, refreshBtn, collapseBtn);
  sidebarHead.append(sidebarActions);

  const filterWrap = el('div', 'code-filter-wrap');
  const filterInput = el('input', 'code-filter-input');
  filterInput.type = 'search';
  filterInput.placeholder = 'Filter files…';
  filterInput.setAttribute('aria-label', 'Filter project files');
  filterInput.spellcheck = false;
  filterWrap.append(filterInput);

  const sidebarScroll = el('div', 'code-sidebar-scroll');

  const openSection = el('details', 'code-section');
  openSection.open = true;
  openSection.hidden = true;
  const openSummary = el('summary');
  openSummary.append(el('span', 'code-section-name', 'Open Editors'));
  const openCount = el('span', 'code-section-count', '0');
  openSummary.append(openCount);
  const openList = el('div', 'code-open-list');
  openSection.append(openSummary, openList);

  const projectSection = el('details', 'code-section');
  projectSection.open = true;
  const projectSummary = el('summary');
  const projectNameEl = el('span', 'code-section-name', 'No folder');
  projectSummary.append(projectNameEl);
  const treeEl = el('div', 'code-tree');
  treeEl.setAttribute('role', 'tree');
  treeEl.setAttribute('aria-label', 'Project file tree');
  projectSection.append(projectSummary, treeEl);

  sidebarScroll.append(openSection, projectSection);
  sidebar.append(sidebarHead, filterWrap, sidebarScroll);

  // Splitter between sidebar and editor
  const splitter = el('div', 'code-splitter');
  splitter.setAttribute('role', 'separator');
  splitter.setAttribute('aria-orientation', 'vertical');
  splitter.setAttribute('aria-label', 'Resize file explorer');

  // --- Right Editor Pane ---
  const main = el('div', 'code-main');
  const tabsBar = el('div', 'code-tabs-bar');
  const sidebarToggle = el('button', 'code-sidebar-toggle');
  sidebarToggle.type = 'button';
  sidebarToggle.title = 'Toggle Explorer sidebar';
  sidebarToggle.setAttribute('aria-label', 'Toggle Explorer sidebar');
  sidebarToggle.setAttribute('aria-pressed', 'true');
  sidebarToggle.append(svgFrom(ICON_SVG.sidebar));
  const tabsEl = el('div', 'code-tabs');
  tabsEl.setAttribute('role', 'tablist');
  tabsEl.setAttribute('aria-label', 'Open code files');
  const newTabBtn = el('button', 'code-tab-add');
  newTabBtn.type = 'button';
  newTabBtn.title = 'New untitled file (Ctrl+N)';
  newTabBtn.setAttribute('aria-label', 'New untitled file');
  newTabBtn.append(svgFrom(ICON_SVG.plus));
  tabsBar.append(sidebarToggle, tabsEl, newTabBtn);

  const toolbar = el('div', 'code-toolbar');
  toolbar.hidden = true;
  const breadcrumbs = el('div', 'code-breadcrumbs');
  const toolbarActions = el('div', 'code-toolbar-actions');
  const findBtn = el('button', 'code-action-btn', 'Find');
  findBtn.type = 'button'; findBtn.title = 'Find in file (Ctrl+F)'; findBtn.setAttribute('aria-pressed', 'false');
  const wrapBtn = el('button', 'code-action-btn', 'Wrap');
  wrapBtn.type = 'button'; wrapBtn.title = 'Toggle word wrap'; wrapBtn.setAttribute('aria-pressed', 'false');
  const copyBtn = el('button', 'code-action-btn', 'Copy');
  copyBtn.type = 'button'; copyBtn.title = 'Copy file contents';
  const revertBtn = el('button', 'code-action-btn', 'Revert');
  revertBtn.type = 'button'; revertBtn.title = 'Discard unsaved changes'; revertBtn.hidden = true;
  const saveAsBtn = el('button', 'code-action-btn', 'Save As');
  saveAsBtn.type = 'button'; saveAsBtn.title = 'Save As… (Ctrl+Shift+S)';
  const saveBtn = el('button', 'code-action-btn', 'Save');
  saveBtn.type = 'button'; saveBtn.title = 'Save file (Ctrl+S)';
  toolbarActions.append(findBtn, wrapBtn, copyBtn, revertBtn, saveAsBtn, saveBtn);
  toolbar.append(breadcrumbs, toolbarActions);

  // Find bar
  const findBar = el('div', 'code-find-bar');
  findBar.hidden = true;
  const findInput = el('input', 'code-find-input');
  findInput.type = 'search'; findInput.placeholder = 'Find in file…'; findInput.setAttribute('aria-label', 'Find in file'); findInput.spellcheck = false;
  const findCount = el('span', 'code-find-count', '');
  const findPrev = el('button', 'code-action-btn', '↑');
  findPrev.type = 'button'; findPrev.title = 'Previous match (Shift+Enter)'; findPrev.setAttribute('aria-label', 'Previous match');
  const findNext = el('button', 'code-action-btn', '↓');
  findNext.type = 'button'; findNext.title = 'Next match (Enter)'; findNext.setAttribute('aria-label', 'Next match');
  const findClose = el('button', 'code-action-btn', '×');
  findClose.type = 'button'; findClose.title = 'Close find (Esc)'; findClose.setAttribute('aria-label', 'Close find');
  findBar.append(findInput, findCount, findPrev, findNext, findClose);

  const viewport = el('div', 'code-viewport');

  // Language mode picker popover (anchored above status bar)
  const langPicker = el('div', 'code-lang-picker');
  langPicker.hidden = true;
  langPicker.setAttribute('role', 'dialog');
  langPicker.setAttribute('aria-label', 'Select language mode');
  const langSearch = el('input', 'code-lang-search');
  langSearch.type = 'search';
  langSearch.placeholder = 'Select language mode…';
  langSearch.setAttribute('aria-label', 'Filter language modes');
  langSearch.spellcheck = false;
  const langList = el('div', 'code-lang-list');
  langList.setAttribute('role', 'listbox');
  langPicker.append(langSearch, langList);

  // Status bar
  const statusBar = el('div', 'code-statusbar');
  const statusLeft = el('div', 'code-status-left');
  const statusNote = el('span', 'code-status-note', '');
  statusNote.setAttribute('role', 'status');
  statusLeft.append(statusNote);
  const statusRight = el('div', 'code-status-right');
  const statusPos = el('span', '', '');
  const statusLines = el('span', '', '');
  const statusEncoding = el('span', '', '');
  const statusEolBtn = el('button', 'code-status-btn', '');
  statusEolBtn.type = 'button';
  statusEolBtn.title = 'Toggle line ending sequence (LF / CRLF)';
  statusEolBtn.hidden = true;
  const statusLangBtn = el('button', 'code-status-btn', '');
  statusLangBtn.type = 'button';
  statusLangBtn.title = 'Change language mode';
  statusLangBtn.setAttribute('aria-haspopup', 'listbox');
  statusLangBtn.setAttribute('aria-expanded', 'false');
  statusLangBtn.hidden = true;
  const statusFolder = el('span', '', '');
  const statusSize = el('span', '', '');
  statusRight.append(statusPos, statusLines, statusEncoding, statusEolBtn, statusLangBtn, statusFolder, statusSize);
  statusBar.append(statusLeft, statusRight);

  main.append(tabsBar, toolbar, findBar, viewport, langPicker, statusBar);
  workspace.append(sidebar, splitter, main);
  shell.append(workspace);
  root.append(shell);

  // --- Helpers ---
  const activeTab = () => tabs.find(t => t.path === activePath) || null;
  const displayTitle = t => (t.untitled ? `${t.name} (unsaved)` : (t.externalPath || t.path));

  function setNote(text, { error = false, sticky = false } = {}) {
    clearTimeout(noteTimer);
    statusNote.textContent = text || '';
    statusNote.classList.toggle('error', error);
    if (text && !sticky) {
      noteTimer = setTimeout(() => { statusNote.textContent = ''; statusNote.classList.remove('error'); }, 3500);
    }
  }

  function closeLangPicker({ restoreFocus = false } = {}) {
    if (!langPickerOpen) return;
    langPickerOpen = false;
    langPickerQuery = '';
    langSearch.value = '';
    langPicker.hidden = true;
    statusLangBtn.setAttribute('aria-expanded', 'false');
    if (restoreFocus && editorEls?.inputLayer?.isConnected) editorEls.inputLayer.focus();
  }

  function renderLangPickerList() {
    const t = activeTab();
    const q = langPickerQuery.trim().toLowerCase();
    const matches = SELECTABLE_LANGUAGES.filter(item => {
      if (!q) return true;
      return item.label.toLowerCase().includes(q)
        || item.id.toLowerCase().includes(q)
        || item.extensions.some(ext => ext.toLowerCase().includes(q));
    });
    langList.replaceChildren();
    if (!matches.length) {
      langList.append(el('div', 'code-lang-empty', 'No matching file types.'));
      return;
    }
    const frag = document.createDocumentFragment();
    for (const item of matches) {
      const btn = el('button', 'code-lang-item' + (t && t.language === item.id ? ' active' : ''));
      btn.type = 'button';
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', String(Boolean(t && t.language === item.id)));
      btn.dataset.lang = item.id;
      const badge = el('span', 'code-badge', item.badge);
      badge.dataset.lang = item.id;
      const name = el('span', 'code-lang-name', item.label);
      const exts = el('span', 'code-lang-ext', '.' + item.extensions.slice(0, 3).join(', .'));
      btn.append(badge, name, exts);
      btn.addEventListener('click', () => applyLanguageToActiveTab(item.id));
      frag.append(btn);
    }
    langList.append(frag);
  }

  function openLangPicker() {
    const t = activeTab();
    if (!t || t.binary || t.tooLarge) return;
    langPickerOpen = true;
    langPickerQuery = '';
    langSearch.value = '';
    langPicker.hidden = false;
    statusLangBtn.setAttribute('aria-expanded', 'true');
    renderLangPickerList();
    langSearch.focus();
  }

  function applyLanguageToActiveTab(langId) {
    const t = activeTab();
    closeLangPicker({ restoreFocus: true });
    if (!t || t.binary || t.tooLarge) return;
    t.language = langId;
    t.languageLabel = languageLabel(langId);
    if (t.untitled) {
      t.ext = '.' + defaultExtensionForLanguage(langId);
    }
    renderTabs();
    renderStatusBar();
    renderHighlightLayer(t);
    setNote(`Language mode: ${t.languageLabel}`);
  }

  function renderStatusBar() {
    const t = activeTab();
    if (!t) {
      statusPos.textContent = '';
      statusLines.textContent = '';
      statusEncoding.textContent = '';
      statusEolBtn.hidden = true;
      statusLangBtn.hidden = true;
      statusFolder.hidden = false;
      statusFolder.textContent = currentFolder ? rootName : 'No folder';
      statusSize.textContent = '';
      return;
    }
    const editable = !t.binary && !t.tooLarge;
    statusPos.textContent = editable ? `Ln ${t.activeLine || 1}, Col ${t.activeCol || 1}` : '';
    statusLines.textContent = editable ? `${t.lineCount} line${t.lineCount === 1 ? '' : 's'}` : '';
    statusEncoding.textContent = t.encoding || 'UTF-8';
    statusEolBtn.hidden = !editable;
    statusEolBtn.textContent = t.eol || 'LF';
    statusLangBtn.hidden = !editable;
    statusLangBtn.textContent = t.languageLabel || 'Plain Text';
    statusFolder.hidden = editable;
    if (!editable) statusFolder.textContent = t.languageLabel || 'Plain Text';
    statusSize.textContent = formatBytes(t.size);
  }

  function renderOpenEditors() {
    openSection.hidden = tabs.length === 0;
    openCount.textContent = String(tabs.length);
    openList.replaceChildren();
    for (const t of tabs) {
      const row = el('div', 'code-row' + (t.path === activePath ? ' active' : ''));
      row.dataset.path = t.path;
      const closeBtn = el('button', 'code-open-close', '×');
      closeBtn.type = 'button';
      closeBtn.title = 'Close ' + t.name;
      closeBtn.setAttribute('aria-label', 'Close ' + t.name);
      closeBtn.addEventListener('click', event => { event.stopPropagation(); closeTab(t.path); });
      const badge = el('span', 'code-badge', badgeForLanguage(t.language, t.ext));
      badge.dataset.lang = t.language;
      const name = el('span', 'code-row-name', (t.dirty || t.untitled ? '• ' : '') + t.name);
      name.title = displayTitle(t);
      row.append(closeBtn, badge, name);
      row.addEventListener('click', () => activateTab(t.path));
      row.addEventListener('auxclick', event => { if (event.button === 1) { event.preventDefault(); closeTab(t.path); } });
      openList.append(row);
    }
  }

  function renderTabs() {
    tabsEl.replaceChildren();
    for (const t of tabs) {
      const item = el('div', 'code-tab' + (t.path === activePath ? ' active' : '') + (t.untitled ? ' untitled' : ''));
      item.dataset.path = t.path;
      const btn = el('button', 'code-tab-btn');
      btn.type = 'button';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', String(t.path === activePath));
      btn.title = displayTitle(t);
      const badge = el('span', 'code-badge', badgeForLanguage(t.language, t.ext));
      badge.dataset.lang = t.language;
      const label = el('span', 'code-tab-label', t.name);
      const dirtyDot = el('span', 'code-tab-dirty');
      dirtyDot.hidden = !(t.dirty || t.untitled);
      dirtyDot.title = t.untitled ? 'Unsaved new file' : 'Unsaved changes';
      btn.append(badge, label, dirtyDot);
      btn.addEventListener('click', () => activateTab(t.path));
      const closeBtn = el('button', 'code-tab-close', '×');
      closeBtn.type = 'button';
      closeBtn.title = 'Close ' + t.name;
      closeBtn.setAttribute('aria-label', 'Close ' + t.name);
      closeBtn.addEventListener('click', event => { event.stopPropagation(); closeTab(t.path); });
      item.addEventListener('auxclick', event => { if (event.button === 1) { event.preventDefault(); closeTab(t.path); } });
      item.append(btn, closeBtn);
      tabsEl.append(item);
    }
    renderOpenEditors();
  }

  function renderBreadcrumbs() {
    const t = activeTab();
    toolbar.hidden = !t;
    if (!t) {
      breadcrumbs.replaceChildren();
      return;
    }
    breadcrumbs.replaceChildren();
    if (t.untitled) {
      breadcrumbs.append(
        el('span', 'code-crumb-file', t.name),
        el('span', 'code-crumb-tag', 'Unsaved')
      );
      breadcrumbs.title = `${t.name} (not yet saved to disk)`;
    } else if (t.externalPath) {
      const parts = t.externalPath.replace(/\\/g, '/').split('/').filter(Boolean);
      const shown = parts.length > 3 ? ['…', ...parts.slice(-3)] : parts;
      shown.forEach((part, idx) => {
        if (idx > 0) breadcrumbs.append(el('span', 'code-crumb-sep', '›'));
        breadcrumbs.append(el('span', idx === shown.length - 1 ? 'code-crumb-file' : '', part));
      });
      breadcrumbs.title = t.externalPath;
    } else {
      const parts = t.path.split('/');
      parts.forEach((part, idx) => {
        if (idx > 0) breadcrumbs.append(el('span', 'code-crumb-sep', '›'));
        breadcrumbs.append(el('span', idx === parts.length - 1 ? 'code-crumb-file' : '', part));
      });
      breadcrumbs.title = t.path;
    }
    const editable = !t.binary && !t.tooLarge;
    const canSave = editable && (t.dirty || t.untitled);
    findBtn.hidden = !editable;
    wrapBtn.hidden = !editable;
    copyBtn.hidden = !editable;
    saveAsBtn.hidden = !editable;
    saveBtn.hidden = !editable;
    saveBtn.disabled = !canSave;
    saveBtn.classList.toggle('primary', canSave);
    saveBtn.title = t.untitled ? 'Save new file (Ctrl+S)' : canSave ? 'Save file (Ctrl+S)' : 'All changes saved';
    revertBtn.hidden = !editable || !t.dirty || t.untitled;
    wrapBtn.setAttribute('aria-pressed', String(wrapLines));
    findBtn.setAttribute('aria-pressed', String(findOpen));
  }

  function renderGutter(gutter, lineCount, activeLine) {
    if (editorEls && editorEls.gutterCount === lineCount) {
      const prev = gutter.querySelector('.code-gutter-num.active');
      prev?.classList.remove('active');
      gutter.children[activeLine - 1]?.classList.add('active');
      return;
    }
    const frag = document.createDocumentFragment();
    for (let i = 1; i <= lineCount; i++) {
      const num = el('div', 'code-gutter-num' + (i === activeLine ? ' active' : ''), String(i));
      frag.append(num);
    }
    gutter.replaceChildren(frag);
    if (editorEls) editorEls.gutterCount = lineCount;
  }

  function updateActiveLineVisual(t) {
    if (!editorEls || editorEls.path !== t.path) return;
    const line = Math.max(1, t.activeLine || 1);
    editorEls.surface.style.setProperty('--code-active-line', String(line - 1));
    const prev = editorEls.gutter.querySelector('.code-gutter-num.active');
    prev?.classList.remove('active');
    editorEls.gutter.children[line - 1]?.classList.add('active');
  }

  function renderHighlightLayer(t) {
    if (!editorEls || editorEls.path !== t.path) return;
    const tokenized = highlightLines(t.content, t.language);
    const queryLower = findOpen && findQuery.trim() ? findQuery.trim().toLowerCase() : '';
    findMatches = [];
    const frag = document.createDocumentFragment();
    let offset = 0;

    for (let i = 0; i < tokenized.length; i++) {
      if (i > 0) {
        frag.append(document.createTextNode('\n'));
        offset += 1;
      }
      const lineTokens = tokenized[i];
      for (const tok of lineTokens) {
        if (!queryLower) {
          frag.append(el('span', 'tok-' + tok.type, tok.text));
          offset += tok.text.length;
        } else {
          const lower = tok.text.toLowerCase();
          let pos = 0;
          while (pos < tok.text.length) {
            const hit = lower.indexOf(queryLower, pos);
            if (hit === -1) {
              const tail = tok.text.slice(pos);
              frag.append(el('span', 'tok-' + tok.type, tail));
              offset += tail.length;
              break;
            }
            if (hit > pos) {
              const before = tok.text.slice(pos, hit);
              frag.append(el('span', 'tok-' + tok.type, before));
              offset += before.length;
            }
            const matched = tok.text.slice(hit, hit + queryLower.length);
            const matchSpan = el('span', 'tok-' + tok.type + ' code-match', matched);
            findMatches.push({ lineIndex: i, startOffset: offset, endOffset: offset + matched.length, el: matchSpan });
            frag.append(matchSpan);
            offset += matched.length;
            pos = hit + queryLower.length;
          }
        }
      }
    }
    // Keep trailing empty line height identical to <textarea> when content ends with a newline
    if (t.content.endsWith('\n') || t.content === '') {
      frag.append(document.createTextNode('\u200b'));
    }
    editorEls.hlLayer.replaceChildren(frag);
    renderGutter(editorEls.gutter, tokenized.length, t.activeLine || 1);
    updateActiveLineVisual(t);
    if (findOpen) updateFindHighlight(false);
  }

  function scheduleHighlight(t) {
    if (hlRaf) cancelAnimationFrame(hlRaf);
    hlRaf = requestAnimationFrame(() => {
      hlRaf = 0;
      if (activePath === t.path) renderHighlightLayer(t);
    });
  }

  function updateFindHighlight(scroll = true) {
    for (const item of findMatches) item.el.classList.remove('active');
    if (!findQuery.trim()) {
      findCount.textContent = '';
      return;
    }
    if (!findMatches.length) {
      findCount.textContent = 'No matches';
      return;
    }
    if (findIndex < 0 || findIndex >= findMatches.length) findIndex = 0;
    const current = findMatches[findIndex];
    current.el.classList.add('active');
    findCount.textContent = `${findIndex + 1} of ${findMatches.length}`;
    if (scroll) {
      current.el.scrollIntoView({ block: 'center', inline: 'nearest' });
      const t = activeTab();
      if (t && editorEls && editorEls.path === t.path) {
        t.activeLine = current.lineIndex + 1;
        t.selStart = current.startOffset;
        t.selEnd = current.endOffset;
        updateActiveLineVisual(t);
        renderStatusBar();
      }
    }
  }

  function syncCaretFromTextarea(t, textarea) {
    const pos = textarea.selectionStart || 0;
    t.selStart = pos;
    t.selEnd = textarea.selectionEnd || pos;
    const before = textarea.value.slice(0, pos);
    const lines = before.split('\n');
    t.activeLine = lines.length;
    t.activeCol = lines[lines.length - 1].length + 1;
    updateActiveLineVisual(t);
    renderStatusBar();
  }

  function handleEditorKeydown(t, textarea, event) {
    if (event.key === 'Tab') {
      event.preventDefault();
      const val = textarea.value;
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      if (!event.shiftKey && start === end) {
        textarea.setRangeText('  ', start, end, 'end');
      } else {
        const lineStart = val.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
        const block = val.slice(lineStart, end);
        const lines = block.split('\n');
        let nextBlock;
        let firstDelta = 0;
        let totalDelta = 0;
        if (event.shiftKey) {
          nextBlock = lines.map((ln, idx) => {
            const cut = ln.startsWith('  ') ? 2 : (ln.startsWith(' ') || ln.startsWith('\t')) ? 1 : 0;
            if (idx === 0) firstDelta = -cut;
            totalDelta -= cut;
            return ln.slice(cut);
          }).join('\n');
        } else {
          nextBlock = lines.map((ln, idx) => {
            if (idx === 0) firstDelta = 2;
            totalDelta += 2;
            return '  ' + ln;
          }).join('\n');
        }
        textarea.setRangeText(nextBlock, lineStart, end, 'preserve');
        textarea.selectionStart = Math.max(lineStart, start + firstDelta);
        textarea.selectionEnd = Math.max(textarea.selectionStart, end + totalDelta);
      }
      textarea.dispatchEvent(new Event('input'));
      return;
    }
    if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      const val = textarea.value;
      const lineStart = val.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
      const currentLine = val.slice(lineStart, start);
      const indentMatch = /^[ \t]*/.exec(currentLine);
      let indent = indentMatch ? indentMatch[0] : '';
      if (/[{[(:]\s*$/.test(currentLine)) indent += '  ';
      if (indent) {
        event.preventDefault();
        textarea.setRangeText('\n' + indent, start, end, 'end');
        textarea.dispatchEvent(new Event('input'));
      }
    }
  }

  function renderViewport({ focus = false } = {}) {
    viewport.classList.toggle('wrap', wrapLines);
    const t = activeTab();
    findMatches = [];
    if (!t) {
      closeLangPicker();
      editorEls = null;
      findBar.hidden = true;
      viewport.replaceChildren();
      const welcome = el('div', 'code-welcome');
      welcome.append(
        el('h3', '', currentFolder ? rootName : 'Code Editor'),
        el('p', '', currentFolder
          ? 'Select a file from the Explorer or create a new one with live syntax highlighting. Press Ctrl+N for a new file, Ctrl+F to find, Ctrl+S to save, or Ctrl+Shift+S for Save As.'
          : 'Create a new file, open any code file, or choose a project folder to browse and edit side by side with Nebula.')
      );
      const actions = el('div', 'code-welcome-actions');
      const newBtn = el('button', currentFolder ? 'primary' : 'subtle', 'New file');
      newBtn.type = 'button';
      newBtn.addEventListener('click', () => createUntitledTab());
      actions.append(newBtn);
      if (typeof api.codeOpenFile === 'function') {
        const openBtn = el('button', 'subtle', 'Open file…');
        openBtn.type = 'button';
        openBtn.addEventListener('click', () => void openFileFromDialog());
        actions.append(openBtn);
      }
      if (!currentFolder && onChooseFolder) {
        const choose = el('button', 'primary', 'Choose folder…');
        choose.type = 'button';
        choose.addEventListener('click', () => onChooseFolder());
        actions.append(choose);
      }
      welcome.append(actions);
      viewport.append(welcome);
      renderBreadcrumbs();
      renderStatusBar();
      return;
    }

    renderBreadcrumbs();

    if (t.tooLarge) {
      closeLangPicker();
      editorEls = null;
      findBar.hidden = true;
      viewport.replaceChildren();
      const msg = el('div', 'code-welcome');
      msg.append(
        el('h3', '', t.name),
        el('p', '', `This file is ${formatBytes(t.size)}, which is above the 2 MB inline code editor limit.`)
      );
      viewport.append(msg);
      renderStatusBar();
      return;
    }

    if (t.binary) {
      closeLangPicker();
      editorEls = null;
      findBar.hidden = true;
      viewport.replaceChildren();
      const msg = el('div', 'code-welcome');
      msg.append(
        el('h3', '', t.name),
        el('p', '', `Binary file (${formatBytes(t.size)}). Not displayed as text.`)
      );
      viewport.append(msg);
      renderStatusBar();
      return;
    }

    findBar.hidden = !findOpen;

    // Reuse mounted live editor if we are still on the same tab
    if (editorEls && editorEls.path === t.path && editorEls.inputLayer.isConnected) {
      editorEls.inputLayer.setAttribute('aria-label', 'Code editor for ' + t.name);
      if (editorEls.inputLayer.value !== t.content) editorEls.inputLayer.value = t.content;
      renderHighlightLayer(t);
      renderStatusBar();
      if (focus) editorEls.inputLayer.focus();
      return;
    }

    // Mount always-editable live syntax-highlighted editor
    const wrap = el('div', 'code-live-editor');
    const gutter = el('div', 'code-gutter');
    gutter.setAttribute('aria-hidden', 'true');
    const surface = el('div', 'code-surface');
    const activeLineBg = el('div', 'code-active-line-bg');
    activeLineBg.setAttribute('aria-hidden', 'true');
    const hlLayer = el('pre', 'code-hl-layer');
    hlLayer.setAttribute('aria-hidden', 'true');
    const inputLayer = el('textarea', 'code-input-layer');
    inputLayer.spellcheck = false;
    inputLayer.setAttribute('autocomplete', 'off');
    inputLayer.setAttribute('autocorrect', 'off');
    inputLayer.setAttribute('autocapitalize', 'off');
    inputLayer.setAttribute('aria-label', 'Code editor for ' + t.name);
    inputLayer.value = t.content;

    surface.append(activeLineBg, hlLayer, inputLayer);
    wrap.append(gutter, surface);
    viewport.replaceChildren(wrap);

    editorEls = { path: t.path, gutter, surface, hlLayer, inputLayer, gutterCount: 0 };

    inputLayer.addEventListener('input', () => {
      t.content = inputLayer.value;
      t.lineCount = t.content === '' ? 1 : t.content.split('\n').length;
      const wasDirty = t.dirty;
      t.dirty = t.content !== t.savedContent || (t.savedEol && t.eol !== t.savedEol);
      t.size = new Blob([t.content]).size;
      syncCaretFromTextarea(t, inputLayer);
      scheduleHighlight(t);
      if (t.dirty !== wasDirty) {
        renderTabs();
        renderBreadcrumbs();
      }
    });
    inputLayer.addEventListener('keyup', () => syncCaretFromTextarea(t, inputLayer));
    inputLayer.addEventListener('click', () => syncCaretFromTextarea(t, inputLayer));
    inputLayer.addEventListener('select', () => syncCaretFromTextarea(t, inputLayer));
    inputLayer.addEventListener('keydown', event => handleEditorKeydown(t, inputLayer, event));

    renderHighlightLayer(t);
    if (Number.isFinite(t.selStart) && Number.isFinite(t.selEnd)) {
      inputLayer.setSelectionRange(t.selStart, t.selEnd);
    }
    if (Number.isFinite(t.scrollTop)) viewport.scrollTop = t.scrollTop;
    if (Number.isFinite(t.scrollLeft)) viewport.scrollLeft = t.scrollLeft;
    renderStatusBar();
    if (focus) inputLayer.focus();
  }

  function buildInlineDraftRow(draft) {
    const row = el('div', 'code-row code-draft-row');
    row.dataset.depth = String(Math.min(draft.depth || 0, 10));
    const icon = draft.mode === 'folder'
      ? svgFrom(ICON_SVG.folder)
      : el('span', 'code-badge', badgeForLanguage(detectLanguage(draft.initialValue || '')));
    const input = el('input', 'code-draft-input');
    input.type = 'text';
    input.value = draft.initialValue || '';
    input.spellcheck = false;
    input.setAttribute('autocomplete', 'off');
    input.placeholder = draft.mode === 'folder'
      ? 'folder-name'
      : draft.mode === 'rename'
        ? 'new-name'
        : 'filename.ext (e.g. app.py)';
    input.setAttribute('aria-label', draft.mode === 'folder' ? 'New folder name' : draft.mode === 'rename' ? 'Rename item' : 'New file name');

    let settled = false;
    const cancel = () => {
      if (settled) return;
      settled = true;
      inlineDraft = null;
      renderTree();
    };
    const commit = async () => {
      if (settled) return;
      const raw = input.value.trim();
      if (!raw || (draft.mode === 'rename' && raw === draft.initialValue)) {
        cancel();
        return;
      }
      settled = true;
      inlineDraft = null;
      try {
        if (draft.mode === 'file') {
          const rel = draft.dir ? `${draft.dir}/${raw}` : raw;
          const created = await api.codeCreateFile({ path: rel, content: '' });
          const createdParent = parentDirOf(created.path);
          if (createdParent) {
            const segs = createdParent.split('/');
            let acc = '';
            for (const s of segs) {
              acc = acc ? `${acc}/${s}` : s;
              expanded.add(acc);
              await loadDir(acc).catch(() => {});
            }
          }
          await loadDir('');
          if (createdParent) await loadDir(createdParent).catch(() => {});
          selectedDir = createdParent;
          const tab = {
            ...created,
            savedContent: created.content,
            savedEol: created.eol || 'LF',
            dirty: false,
            untitled: false,
            externalPath: null,
            activeLine: 1,
            activeCol: 1,
            scrollTop: 0,
            scrollLeft: 0,
            selStart: 0,
            selEnd: 0
          };
          tabs.push(tab);
          rememberScroll();
          activePath = tab.path;
          editorEls = null;
          renderTabs();
          renderTree();
          renderViewport({ focus: true });
          onStateChange();
          setNote('Created ' + created.name);
        } else if (draft.mode === 'folder') {
          const rel = draft.dir ? `${draft.dir}/${raw}` : raw;
          const created = await api.codeCreateFolder(rel);
          const parent = parentDirOf(created.path);
          if (parent) await loadDir(parent).catch(() => {});
          await loadDir('');
          expanded.add(created.path);
          await loadDir(created.path).catch(() => {});
          selectedDir = created.path;
          renderTree();
          setNote('Created folder ' + created.name);
        } else if (draft.mode === 'rename') {
          const targetRel = draft.dir ? `${draft.dir}/${raw}` : raw;
          const renamed = await api.codeRename({ from: draft.targetPath, to: targetRel });
          // Update any open tabs referencing the renamed file or inside the renamed folder
          const oldPrefix = renamed.from + '/';
          for (const tab of tabs) {
            if (tab.untitled || tab.externalPath) continue;
            if (tab.path === renamed.from) {
              if (activePath === tab.path) activePath = renamed.to;
              if (editorEls?.path === tab.path) editorEls.path = renamed.to;
              tab.path = renamed.to;
              tab.name = renamed.name;
              tab.ext = renamed.ext;
              tab.language = renamed.language;
              tab.languageLabel = renamed.languageLabel;
            } else if (tab.path.startsWith(oldPrefix)) {
              const nextPath = renamed.to + tab.path.slice(renamed.from.length);
              if (activePath === tab.path) activePath = nextPath;
              if (editorEls?.path === tab.path) editorEls.path = nextPath;
              tab.path = nextPath;
            }
          }
          // Update expanded folder set
          if (expanded.has(renamed.from)) {
            expanded.delete(renamed.from);
            expanded.add(renamed.to);
          }
          for (const dir of [...expanded]) {
            if (dir.startsWith(oldPrefix)) {
              expanded.delete(dir);
              expanded.add(renamed.to + dir.slice(renamed.from.length));
            }
          }
          await refresh({ reloadFiles: false });
          setNote('Renamed to ' + renamed.name);
        }
      } catch (error) {
        setNote(cleanError(error), { error: true });
        renderTree();
      }
    };

    input.addEventListener('keydown', event => {
      event.stopPropagation();
      if (event.key === 'Enter') { event.preventDefault(); void commit(); }
      else if (event.key === 'Escape') { event.preventDefault(); cancel(); }
    });
    input.addEventListener('blur', () => {
      if (input.value.trim() && draft.mode !== 'rename') {
        void commit();
      } else {
        cancel();
      }
    });

    row.append(icon, input);
    requestAnimationFrame(() => {
      if (!input.isConnected) return;
      input.focus();
      if (draft.mode === 'rename' && draft.initialValue) {
        const dot = draft.initialValue.lastIndexOf('.');
        if (dot > 0) input.setSelectionRange(0, dot);
        else input.select();
      }
    });
    return row;
  }

  function renderTree() {
    newFolderBtn.disabled = !currentFolder;
    treeEl.replaceChildren();
    if (!currentFolder) {
      projectNameEl.textContent = 'No folder';
      const empty = el('div', 'code-empty-tree');
      empty.append(el('span', '', 'No project folder selected.'));
      if (onChooseFolder) {
        const btn = el('button', 'subtle', 'Choose folder…');
        btn.type = 'button';
        btn.addEventListener('click', () => onChooseFolder());
        empty.append(btn);
      }
      treeEl.append(empty);
      return;
    }

    projectNameEl.textContent = rootName || currentFolder;

    // Flat search results mode when filtering
    if (filterText.trim()) {
      if (!searchResults) {
        treeEl.append(el('div', 'code-empty-tree', 'Searching…'));
        return;
      }
      if (!searchResults.length) {
        treeEl.append(el('div', 'code-empty-tree', 'No matching files.'));
        return;
      }
      const frag = document.createDocumentFragment();
      for (const item of searchResults) {
        const row = el('div', 'code-row' + (item.path === activePath ? ' active' : ''));
        row.setAttribute('role', 'treeitem');
        row.tabIndex = 0;
        row.dataset.depth = '0';
        row.dataset.path = item.path;
        row.title = item.path;
        const badge = el('span', 'code-badge', badgeForLanguage(item.language, item.ext));
        badge.dataset.lang = item.language;
        const name = el('span', 'code-row-name', item.name);
        const dir = parentDirOf(item.path);
        row.append(badge, name);
        if (dir) row.append(el('span', 'code-row-sub', dir));
        row.addEventListener('click', () => { selectedDir = dir; void openFile(item.path); });
        row.addEventListener('keydown', ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); selectedDir = dir; void openFile(item.path); } });
        frag.append(row);
      }
      treeEl.append(frag);
      return;
    }

    const rootEntries = dirCache.get('');
    if (!rootEntries) {
      treeEl.append(el('div', 'code-empty-tree', 'Loading folder…'));
      return;
    }

    const frag = document.createDocumentFragment();
    const appendDir = (dirPath, depth) => {
      if (inlineDraft && (inlineDraft.mode === 'file' || inlineDraft.mode === 'folder') && inlineDraft.dir === dirPath) {
        frag.append(buildInlineDraftRow({ ...inlineDraft, depth }));
      }
      const entries = dirCache.get(dirPath) || [];
      const clampedDepth = Math.min(depth, 10);
      for (const entry of entries) {
        if (inlineDraft && inlineDraft.mode === 'rename' && inlineDraft.targetPath === entry.path) {
          frag.append(buildInlineDraftRow({ ...inlineDraft, depth: clampedDepth }));
          if (entry.kind === 'dir' && expanded.has(entry.path)) appendDir(entry.path, depth + 1);
          continue;
        }
        const isDir = entry.kind === 'dir';
        const isOpen = isDir && expanded.has(entry.path);
        const row = el('div', 'code-row' + (!isDir && entry.path === activePath ? ' active' : '') + (entry.dimmed ? ' dimmed' : ''));
        row.setAttribute('role', 'treeitem');
        row.tabIndex = 0;
        row.dataset.depth = String(clampedDepth);
        row.dataset.path = entry.path;
        row.dataset.kind = entry.kind;
        row.title = entry.path;
        if (isDir) {
          row.setAttribute('aria-expanded', String(isOpen));
          row.append(el('span', 'code-chevron', '›'), svgFrom(ICON_SVG.folder), el('span', 'code-row-name', entry.name));
          row.addEventListener('click', () => {
            selectedDir = isOpen ? parentDirOf(entry.path) : entry.path;
            void toggleDir(entry.path);
          });
          row.addEventListener('keydown', ev => {
            if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); void toggleDir(entry.path); }
          });
        } else {
          const badge = el('span', 'code-badge', badgeForLanguage(entry.language, entry.ext));
          badge.dataset.lang = entry.language;
          row.append(el('span', 'code-chevron', ''), badge, el('span', 'code-row-name', entry.name));
          row.addEventListener('click', () => {
            selectedDir = parentDirOf(entry.path);
            void openFile(entry.path);
          });
          row.addEventListener('keydown', ev => {
            if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); void openFile(entry.path); }
          });
        }

        // Hover actions: Rename & Delete (move to Recycle Bin)
        const actions = el('span', 'code-row-actions');
        if (typeof api.codeRename === 'function') {
          const renBtn = el('button', 'code-row-action');
          renBtn.type = 'button';
          renBtn.title = 'Rename ' + entry.name;
          renBtn.setAttribute('aria-label', 'Rename ' + entry.name);
          renBtn.append(svgFrom(ICON_SVG.rename));
          renBtn.addEventListener('click', ev => {
            ev.stopPropagation();
            inlineDraft = { mode: 'rename', dir: parentDirOf(entry.path), targetPath: entry.path, initialValue: entry.name, depth: clampedDepth };
            renderTree();
          });
          actions.append(renBtn);
        }
        if (typeof api.codeDelete === 'function') {
          const delBtn = el('button', 'code-row-action danger');
          delBtn.type = 'button';
          delBtn.title = 'Delete ' + entry.name;
          delBtn.setAttribute('aria-label', 'Delete ' + entry.name);
          delBtn.append(svgFrom(ICON_SVG.trash));
          delBtn.addEventListener('click', ev => {
            ev.stopPropagation();
            void deleteEntry(entry);
          });
          actions.append(delBtn);
        }
        row.append(actions);

        frag.append(row);
        if (isOpen) appendDir(entry.path, depth + 1);
      }
    };
    appendDir('', 0);
    if (!rootEntries.length && !inlineDraft) {
      treeEl.append(el('div', 'code-empty-tree', 'This folder is empty.'));
      return;
    }
    treeEl.append(frag);
  }

  async function deleteEntry(entry) {
    if (!confirm(`Move "${entry.name}" to the Recycle Bin?`)) return;
    try {
      await api.codeDelete(entry.path);
      const prefix = entry.path + '/';
      for (const tab of [...tabs]) {
        if (tab.untitled || tab.externalPath) continue;
        if (tab.path === entry.path || tab.path.startsWith(prefix)) {
          const idx = tabs.indexOf(tab);
          if (idx >= 0) tabs.splice(idx, 1);
          if (activePath === tab.path) { activePath = tabs[0]?.path || null; editorEls = null; }
        }
      }
      expanded.delete(entry.path);
      dirCache.delete(entry.path);
      for (const dir of [...expanded]) {
        if (dir.startsWith(prefix)) { expanded.delete(dir); dirCache.delete(dir); }
      }
      if (selectedDir === entry.path || selectedDir.startsWith(prefix)) selectedDir = parentDirOf(entry.path);
      await refresh({ reloadFiles: false });
      onStateChange();
      setNote('Moved ' + entry.name + ' to Recycle Bin');
    } catch (error) {
      setNote(cleanError(error), { error: true });
    }
  }

  async function startInlineCreate(mode) {
    if (!currentFolder) {
      if (mode === 'file') createUntitledTab();
      return;
    }
    if (filterText) {
      filterText = '';
      filterInput.value = '';
      searchResults = null;
    }
    if (workspace.classList.contains('sidebar-collapsed')) {
      workspace.classList.remove('sidebar-collapsed');
      sidebarToggle.setAttribute('aria-pressed', 'true');
    }
    projectSection.open = true;
    const targetDir = selectedDir && dirCache.has(selectedDir) ? selectedDir : '';
    if (targetDir) expanded.add(targetDir);
    if (!dirCache.has(targetDir)) await loadDir(targetDir).catch(() => {});
    const depth = targetDir ? targetDir.split('/').length : 0;
    inlineDraft = { mode, dir: targetDir, depth };
    renderTree();
  }

  function createUntitledTab({ language = 'plaintext', content = '' } = {}) {
    const num = untitledSeq++;
    const name = `Untitled-${num}`;
    const ext = '.' + defaultExtensionForLanguage(language);
    const path = `untitled:${num}`;
    const normalized = String(content || '').replace(/\r\n/g, '\n');
    const tab = {
      path,
      name,
      ext,
      language,
      languageLabel: languageLabel(language),
      content: normalized,
      savedContent: '',
      savedEol: 'LF',
      mtimeMs: null,
      size: new Blob([normalized]).size,
      lineCount: normalized === '' ? 1 : normalized.split('\n').length,
      eol: 'LF',
      encoding: 'UTF-8',
      binary: false,
      tooLarge: false,
      dirty: normalized !== '',
      untitled: true,
      externalPath: null,
      activeLine: 1,
      activeCol: 1,
      scrollTop: 0,
      scrollLeft: 0,
      selStart: normalized.length,
      selEnd: normalized.length
    };
    tabs.push(tab);
    rememberScroll();
    activePath = tab.path;
    editorEls = null;
    findIndex = -1;
    renderTabs();
    renderTree();
    renderViewport({ focus: true });
    onStateChange();
    return tab;
  }

  async function loadDir(relDir = '') {
    const result = await api.codeList(relDir);
    rootName = result.rootName || rootName;
    dirCache.set(relDir, result.entries || []);
    return result;
  }

  async function toggleDir(relDir) {
    if (expanded.has(relDir)) {
      expanded.delete(relDir);
      renderTree();
      return;
    }
    expanded.add(relDir);
    if (!dirCache.has(relDir)) {
      try { await loadDir(relDir); } catch (error) {
        expanded.delete(relDir);
        setNote(cleanError(error), { error: true });
      }
    }
    renderTree();
  }

  function rememberScroll() {
    const t = activeTab();
    if (t && !t.binary && !t.tooLarge) {
      t.scrollTop = viewport.scrollTop;
      t.scrollLeft = viewport.scrollLeft;
    }
  }

  function activateTab(relPath) {
    if (activePath === relPath) return;
    closeLangPicker();
    rememberScroll();
    activePath = relPath;
    findIndex = -1;
    renderTabs();
    renderTree();
    renderViewport();
  }

  function scrollToLine(line) {
    if (!Number.isInteger(line) || line <= 1) return;
    const top = Math.max(0, (line - 1) * 20 - viewport.clientHeight * 0.35);
    viewport.scrollTop = top;
  }

  function mountOpenedFile(data, { line = 1 } = {}) {
    const existing = tabs.find(t => t.path === data.path);
    if (existing) {
      existing.activeLine = line || existing.activeLine || 1;
      activateTab(data.path);
      return;
    }
    const tab = {
      ...data,
      savedContent: data.content,
      savedEol: data.eol || 'LF',
      dirty: false,
      untitled: false,
      externalPath: data.externalPath || null,
      activeLine: line || 1,
      activeCol: 1,
      scrollTop: 0,
      scrollLeft: 0,
      selStart: 0,
      selEnd: 0
    };
    tabs.push(tab);
    rememberScroll();
    activePath = tab.path;
    findIndex = -1;
    renderTabs();
    renderTree();
    renderViewport();
    onStateChange();
    if (line > 1 && !tab.binary && !tab.tooLarge) scrollToLine(line);
  }

  async function openFile(relPath, { line = 1 } = {}) {
    if (!relPath) return;
    const existing = tabs.find(t => t.path === relPath);
    if (existing) {
      existing.activeLine = line || existing.activeLine || 1;
      activateTab(relPath);
      if (line > 1) {
        updateActiveLineVisual(existing);
        scrollToLine(line);
      }
      return;
    }
    try {
      const data = await api.codeRead(relPath);
      mountOpenedFile(data, { line });
    } catch (error) {
      setNote(cleanError(error), { error: true });
    }
  }

  async function openFileFromDialog() {
    if (typeof api.codeOpenFile !== 'function') return;
    try {
      const res = await api.codeOpenFile();
      if (!res) return;
      if (res.insideWorkspace) {
        await openFile(res.path);
      } else if (res.file) {
        mountOpenedFile(res.file);
      }
    } catch (error) {
      setNote(cleanError(error), { error: true });
    }
  }

  async function saveAsActiveTab() {
    const t = activeTab();
    if (!t || t.binary || t.tooLarge) return false;
    if (typeof api.codeSaveAs !== 'function') return false;
    const lockKey = t.path;
    if (savingKeys.has(lockKey)) return false;
    savingKeys.add(lockKey);
    try {
      const suggestedName = t.untitled
        ? suggestedFilenameForLanguage(t.name, t.language, { forceExtension: true })
        : t.name;
      const saved = await api.codeSaveAs({
        suggestedName,
        currentRelPath: t.untitled ? '' : t.path,
        currentExternalPath: t.externalPath || '',
        preferredType: t.untitled ? t.language : (t.ext || t.name || t.language),
        language: t.language,
        content: t.content,
        eol: t.eol || 'LF'
      });
      if (!saved) return false;

      // If another tab already holds the destination path, remove it cleanly
      const dupIdx = tabs.findIndex(other => other !== t && other.path === saved.path);
      if (dupIdx >= 0) tabs.splice(dupIdx, 1);

      const oldPath = t.path;
      t.path = saved.path;
      t.name = saved.name;
      t.ext = saved.ext;
      t.language = saved.language;
      t.languageLabel = saved.languageLabel;
      t.mtimeMs = saved.mtimeMs;
      t.size = saved.size;
      t.lineCount = saved.lineCount;
      t.eol = saved.eol || t.eol || 'LF';
      t.savedEol = t.eol;
      t.savedContent = t.content;
      t.dirty = false;
      t.untitled = false;
      t.externalPath = saved.externalPath || null;

      if (activePath === oldPath) activePath = t.path;
      if (editorEls && editorEls.path === oldPath) {
        editorEls.path = t.path;
        editorEls.inputLayer.setAttribute('aria-label', 'Code editor for ' + t.name);
      }

      if (saved.insideWorkspace && currentFolder) {
        const parent = parentDirOf(saved.path);
        if (parent) {
          let acc = '';
          for (const seg of parent.split('/')) {
            acc = acc ? `${acc}/${seg}` : seg;
            expanded.add(acc);
            await loadDir(acc).catch(() => {});
          }
        }
        await loadDir('').catch(() => {});
        if (parent) await loadDir(parent).catch(() => {});
      }

      renderTabs();
      renderBreadcrumbs();
      renderTree();
      renderHighlightLayer(t);
      renderStatusBar();
      onStateChange();
      setNote('Saved ' + t.name);
      return true;
    } catch (error) {
      setNote(cleanError(error), { error: true, sticky: true });
      return false;
    } finally {
      savingKeys.delete(lockKey);
    }
  }

  async function saveActiveTab({ force = false } = {}) {
    const t = activeTab();
    if (!t || t.binary || t.tooLarge) return false;
    if (t.untitled) return saveAsActiveTab();
    if (!t.dirty) {
      setNote('Already saved');
      return false;
    }
    const lockKey = t.path;
    if (savingKeys.has(lockKey)) return false;
    savingKeys.add(lockKey);
    try {
      const saved = await api.codeSave({
        path: t.path,
        externalPath: t.externalPath || undefined,
        content: t.content,
        expectedMtimeMs: t.mtimeMs,
        eol: t.eol || 'LF',
        force
      });
      t.savedContent = t.content;
      t.savedEol = saved.eol || t.eol || 'LF';
      t.dirty = false;
      t.mtimeMs = saved.mtimeMs;
      t.size = saved.size;
      t.lineCount = saved.lineCount;
      renderTabs();
      renderBreadcrumbs();
      renderStatusBar();
      setNote('Saved ' + t.name);
      return true;
    } catch (error) {
      const msg = cleanError(error);
      if (!force && /changed on disk/i.test(msg)) {
        if (confirm(`${t.name} changed on disk since you opened it. Overwrite it anyway?`)) {
          savingKeys.delete(lockKey);
          return saveActiveTab({ force: true });
        }
      }
      setNote(msg, { error: true, sticky: true });
      return false;
    } finally {
      savingKeys.delete(lockKey);
    }
  }

  function closeTab(relPath) {
    const idx = tabs.findIndex(t => t.path === relPath);
    if (idx < 0) return false;
    const t = tabs[idx];
    if (t.dirty && !confirm(`Discard unsaved changes to ${t.name}?`)) return false;
    tabs.splice(idx, 1);
    if (activePath === relPath) {
      const next = tabs[idx] || tabs[idx - 1] || null;
      activePath = next ? next.path : null;
      editorEls = null;
    }
    renderTabs();
    renderTree();
    renderViewport();
    onStateChange();
    return true;
  }

  async function refresh({ reloadFiles = true } = {}) {
    const folder = getFolder?.() || '';
    if (folder !== currentFolder) {
      currentFolder = folder;
      rootName = '';
      expanded = new Set();
      dirCache = new Map();
      selectedDir = '';
      inlineDraft = null;
      // Keep untitled & external standalone tabs alive when switching folders
      tabs = tabs.filter(t => t.untitled || t.externalPath);
      if (!tabs.some(t => t.path === activePath)) {
        activePath = tabs[0]?.path || null;
        editorEls = null;
      }
      filterText = '';
      filterInput.value = '';
      searchResults = null;
      findOpen = false;
      findQuery = '';
      findInput.value = '';
    }
    if (!currentFolder) {
      renderTree();
      renderTabs();
      renderViewport();
      return;
    }
    try {
      await loadDir('');
      for (const dir of [...expanded]) {
        try { await loadDir(dir); } catch { expanded.delete(dir); dirCache.delete(dir); }
      }
      if (reloadFiles && tabs.length) {
        for (const t of [...tabs]) {
          if (t.dirty || t.untitled) continue;
          try {
            const fresh = await api.codeRead(t.path);
            Object.assign(t, fresh, { savedContent: fresh.content, savedEol: fresh.eol || 'LF', dirty: false, externalPath: fresh.externalPath || t.externalPath || null });
          } catch {
            const idx = tabs.indexOf(t);
            if (idx >= 0) tabs.splice(idx, 1);
            if (activePath === t.path) { activePath = tabs[0]?.path || null; editorEls = null; }
          }
        }
      }
      renderTree();
      renderTabs();
      renderViewport();
    } catch (error) {
      setNote(cleanError(error), { error: true });
      renderTree();
    }
  }

  // --- Wire UI Controls ---
  newFileBtn.addEventListener('click', () => void startInlineCreate('file'));
  newFolderBtn.addEventListener('click', () => void startInlineCreate('folder'));
  newTabBtn.addEventListener('click', () => createUntitledTab());

  refreshBtn.addEventListener('click', () => {
    void refresh({ reloadFiles: true }).then(() => setNote('Refreshed'));
  });

  collapseBtn.addEventListener('click', () => {
    expanded.clear();
    selectedDir = '';
    renderTree();
  });

  sidebarToggle.addEventListener('click', () => {
    const collapsed = workspace.classList.toggle('sidebar-collapsed');
    sidebarToggle.setAttribute('aria-pressed', String(!collapsed));
  });

  filterInput.addEventListener('input', () => {
    filterText = filterInput.value;
    clearTimeout(searchTimer);
    if (!filterText.trim()) {
      searchResults = null;
      renderTree();
      return;
    }
    searchResults = null;
    renderTree();
    const seq = ++searchSeq;
    searchTimer = setTimeout(async () => {
      try {
        const res = await api.codeSearch(filterText);
        if (seq !== searchSeq) return;
        searchResults = res.results || [];
        renderTree();
      } catch (error) {
        if (seq !== searchSeq) return;
        setNote(cleanError(error), { error: true });
      }
    }, 140);
  });

  splitter.addEventListener('pointerdown', event => {
    event.preventDefault();
    splitter.setPointerCapture(event.pointerId);
    splitter.classList.add('dragging');
    const startX = event.clientX;
    const startW = sidebar.getBoundingClientRect().width;
    const onMove = ev => {
      const next = Math.max(150, Math.min(460, Math.round(startW + (ev.clientX - startX))));
      workspace.style.setProperty('--code-sidebar-w', next + 'px');
    };
    const onUp = () => {
      splitter.classList.remove('dragging');
      splitter.removeEventListener('pointermove', onMove);
      splitter.removeEventListener('pointerup', onUp);
      splitter.removeEventListener('pointercancel', onUp);
    };
    splitter.addEventListener('pointermove', onMove);
    splitter.addEventListener('pointerup', onUp);
    splitter.addEventListener('pointercancel', onUp);
  });

  findBtn.addEventListener('click', () => {
    findOpen = !findOpen;
    if (!findOpen) { findQuery = ''; findInput.value = ''; }
    renderViewport();
    if (findOpen) { findInput.focus(); findInput.select(); }
  });

  findInput.addEventListener('input', () => {
    findQuery = findInput.value;
    findIndex = 0;
    const t = activeTab();
    if (t) renderHighlightLayer(t);
    updateFindHighlight(true);
  });

  const stepFind = dir => {
    if (!findMatches.length) return;
    findIndex = (findIndex + dir + findMatches.length) % findMatches.length;
    updateFindHighlight(true);
  };
  findNext.addEventListener('click', () => stepFind(1));
  findPrev.addEventListener('click', () => stepFind(-1));
  findClose.addEventListener('click', () => {
    findOpen = false;
    findQuery = '';
    findInput.value = '';
    renderViewport({ focus: true });
  });
  findInput.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); stepFind(event.shiftKey ? -1 : 1); }
    else if (event.key === 'Escape') { event.preventDefault(); findClose.click(); }
  });

  wrapBtn.addEventListener('click', () => {
    wrapLines = !wrapLines;
    wrapBtn.setAttribute('aria-pressed', String(wrapLines));
    viewport.classList.toggle('wrap', wrapLines);
  });

  copyBtn.addEventListener('click', async () => {
    const t = activeTab();
    if (!t || t.binary || t.tooLarge) return;
    try {
      await api.copyText(t.content);
      setNote('Copied ' + t.name);
    } catch (error) {
      setNote(cleanError(error), { error: true });
    }
  });

  revertBtn.addEventListener('click', () => {
    const t = activeTab();
    if (!t || !t.dirty || t.untitled) return;
    if (!confirm(`Discard unsaved changes to ${t.name}?`)) return;
    t.content = t.savedContent;
    t.eol = t.savedEol || 'LF';
    t.dirty = false;
    t.lineCount = t.content === '' ? 1 : t.content.split('\n').length;
    t.size = new Blob([t.content]).size;
    renderTabs();
    renderBreadcrumbs();
    renderViewport({ focus: true });
    setNote('Reverted ' + t.name);
  });

  saveBtn.addEventListener('click', () => void saveActiveTab());
  saveAsBtn.addEventListener('click', () => void saveAsActiveTab());

  statusEolBtn.addEventListener('click', () => {
    const t = activeTab();
    if (!t || t.binary || t.tooLarge) return;
    t.eol = t.eol === 'CRLF' ? 'LF' : 'CRLF';
    t.dirty = t.content !== t.savedContent || (t.savedEol && t.eol !== t.savedEol);
    renderStatusBar();
    renderTabs();
    renderBreadcrumbs();
    setNote(`Line endings: ${t.eol}`);
  });

  statusLangBtn.addEventListener('click', event => {
    event.stopPropagation();
    if (langPickerOpen) closeLangPicker({ restoreFocus: true });
    else openLangPicker();
  });

  langSearch.addEventListener('input', () => {
    langPickerQuery = langSearch.value;
    renderLangPickerList();
  });

  langSearch.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeLangPicker({ restoreFocus: true });
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const first = langList.querySelector('.code-lang-item');
      if (first) applyLanguageToActiveTab(first.dataset.lang);
    }
  });

  root.addEventListener('pointerdown', event => {
    if (langPickerOpen && !langPicker.contains(event.target) && event.target !== statusLangBtn) {
      closeLangPicker();
    }
  });

  // Panel-scoped shortcuts (Ctrl+N, Ctrl+O, Ctrl+F, Ctrl+W, Ctrl+S, Ctrl+Shift+S)
  root.addEventListener('keydown', event => {
    if (event.key === 'Escape' && langPickerOpen) {
      event.preventDefault();
      closeLangPicker({ restoreFocus: true });
      return;
    }
    if (!(event.ctrlKey || event.metaKey)) return;
    const key = event.key.toLowerCase();
    const t = activeTab();
    if (key === 'n' && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      createUntitledTab();
    } else if (key === 'o' && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      void openFileFromDialog();
    } else if (key === 'f' && t && !t.binary && !t.tooLarge) {
      event.preventDefault();
      findOpen = true;
      renderViewport();
      findInput.focus();
      findInput.select();
    } else if (key === 'w' && t) {
      event.preventDefault();
      closeTab(t.path);
    } else if (key === 's' && event.shiftKey && t && !t.binary && !t.tooLarge) {
      event.preventDefault();
      void saveAsActiveTab();
    } else if (key === 's' && !event.shiftKey && t && !t.binary && !t.tooLarge) {
      event.preventDefault();
      void saveActiveTab();
    }
  });

  return {
    async open() {
      initialized = true;
      await refresh({ reloadFiles: true });
      onStateChange();
    },
    async openFile(relPath, options) {
      initialized = true;
      if (!dirCache.size || currentFolder !== (getFolder?.() || '')) await refresh({ reloadFiles: false });
      await openFile(relPath, options);
      onStateChange();
    },
    newFile(options) {
      initialized = true;
      createUntitledTab(options);
    },
    async syncFolder() {
      if (!initialized) return;
      const folder = getFolder?.() || '';
      if (folder !== currentFolder) await refresh({ reloadFiles: false });
    },
    async refresh() {
      if (!initialized) return;
      await refresh({ reloadFiles: true });
    },
    close() {
      const dirtyTabs = tabs.filter(t => t.dirty);
      if (dirtyTabs.length) {
        const msg = dirtyTabs.length === 1
          ? `Close Code Explorer and discard unsaved changes to ${dirtyTabs[0].name}?`
          : `Close Code Explorer and discard unsaved changes to ${dirtyTabs.length} files?`;
        if (!confirm(msg)) return false;
      }
      closeLangPicker();
      initialized = false;
      inlineDraft = null;
      selectedDir = '';
      tabs = [];
      activePath = null;
      editorEls = null;
      expanded.clear();
      dirCache.clear();
      filterText = '';
      filterInput.value = '';
      searchResults = null;
      findOpen = false;
      findQuery = '';
      findInput.value = '';
      renderTabs();
      renderTree();
      renderViewport();
      onStateChange();
      return true;
    },
    isOpen: () => initialized || tabs.length > 0
  };
}
