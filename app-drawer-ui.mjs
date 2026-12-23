// Top-bar Apps drawer: a popover of app tiles with search, All/Tools/AI filters and grid keyboard navigation.
// Tiles are ordinary buttons that keep their own click handlers; the drawer only shows, filters and closes.

export const appFilters = Object.freeze(['all', 'tools', 'ai']);

/** True when a tile with this label/keywords/category passes the search text and filter. */
export function appMatches({label = '', keywords = '', category = 'tools'} = {}, {query = '', filter = 'all'} = {}) {
  if (filter !== 'all' && category !== filter) return false;
  const words = String(query).toLowerCase().split(/\s+/).filter(Boolean);
  const haystack = (label + ' ' + keywords).toLowerCase();
  return words.every(word => haystack.includes(word));
}

/** Next focused index for a grid key press, or null when the key is not a grid move. Rows wrap at `columns`. */
export function gridMove(index, key, count, columns = 4) {
  if (count <= 0) return null;
  const last = count - 1, at = Math.min(Math.max(index, 0), last);
  switch (key) {
    case 'ArrowRight': return Math.min(at + 1, last);
    case 'ArrowLeft': return Math.max(at - 1, 0);
    case 'ArrowDown': return at + columns <= last ? at + columns : at;
    case 'ArrowUp': return at - columns >= 0 ? at - columns : null; // null: leave the grid upwards (to the filters)
    case 'Home': return 0;
    case 'End': return last;
    default: return null;
  }
}

/** Status entries (api.appsStatus) with a change that applies after restart, mapped to drawer notes. */
export function pendingNotes(statuses = []) {
  const notes = new Map();
  for (const app of statuses || []) {
    if (app?.pending === 'install' && !app.installed) notes.set(app.id, {kind: 'install', title: app.title || app.id, note: 'Restart to add'});
    else if (app?.pending === 'install') notes.set(app.id, {kind: 'update', title: app.title || app.id, note: 'Restart to update'});
    else if (app?.pending === 'remove') notes.set(app.id, {kind: 'remove', title: app.title || app.id, note: 'Removed on restart'});
  }
  return notes;
}

// Built-in add-ons whose tiles exist in desktop.html; SDK app tiles carry data-app-id.
const builtinTiles = Object.freeze({'margin-markdown': 'toggle-margin', 'margin-pdf': 'toggle-pdf', 'margin-photoshoot': 'toggle-photoshoot', 'margin-video': 'toggle-video', 'margin-word': 'toggle-word', 'margin-ebooks': 'toggle-ebooks', 'agent-office': 'toggle-office'});

export function initializeAppDrawer({button, drawer, statuses = async () => [], openAddons, onToggle = () => {}}) {
  const grid = drawer.querySelector('.app-grid'), search = drawer.querySelector('input[type=search]'), empty = drawer.querySelector('.app-empty');
  const tabs = [...drawer.querySelectorAll('[data-app-filter]')], badge = document.getElementById('apps-badge');
  let filter = 'all', refreshing = 0;
  const isOpen = () => !drawer.hidden;
  const tiles = () => [...grid.querySelectorAll('.app-tile')];
  const visible = () => tiles().filter(tile => !tile.hidden && !tile.classList.contains('filtered-out'));
  const columns = () => getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length || 4;
  const tileText = tile => ({label: tile.querySelector('.app-tile-label')?.textContent || '', keywords: (tile.dataset.keywords || '') + ' ' + (tile.title || ''), category: tile.dataset.category || 'tools'});

  function applyFilter() {
    const query = search.value;
    for (const tile of tiles()) tile.classList.toggle('filtered-out', !appMatches(tileText(tile), {query, filter}));
    const shown = visible();
    empty.hidden = shown.length > 0;
    empty.textContent = tiles().some(tile => !tile.hidden) ? 'No apps match.' : 'No apps installed. Use Manage Apps to add some.';
    // One tab stop for the grid (roving tabindex), on the first visible tile unless focus is already inside.
    const focused = shown.includes(document.activeElement) ? document.activeElement : shown[0];
    for (const tile of tiles()) tile.tabIndex = tile === focused ? 0 : -1;
  }
  function updateBadge() { if (badge) badge.hidden = ![...grid.querySelectorAll('.office-badge')].some(item => !item.hidden); }
  function selectFilter(next, focus) {
    filter = appFilters.includes(next) ? next : 'all';
    for (const tab of tabs) { const on = tab.dataset.appFilter === filter; tab.setAttribute('aria-selected', String(on)); tab.tabIndex = on ? 0 : -1; if (on && focus) tab.focus(); }
    applyFilter();
  }

  // Add-on changes from Settings > Add-ons apply after restart: show those as notes on (or placeholder) tiles.
  async function refreshPending() {
    const run = ++refreshing;
    let notes;
    try { notes = pendingNotes(await statuses()); } catch { return; }
    if (run !== refreshing) return;
    for (const tile of grid.querySelectorAll('.app-tile[data-pending-placeholder]')) tile.remove();
    for (const tile of tiles()) { delete tile.dataset.pending; tile.querySelector('.app-tile-note')?.remove(); }
    for (const [id, info] of notes) {
      let tile = builtinTiles[id] ? document.getElementById(builtinTiles[id]) : grid.querySelector(`.app-tile[data-app-id="${CSS.escape(id)}"]`);
      if (tile?.hidden) tile = null;
      if (!tile) {
        if (info.kind === 'remove') continue;
        tile = document.createElement('button');
        tile.type = 'button'; tile.className = 'app-tile'; tile.dataset.pendingPlaceholder = id; tile.dataset.category = 'tools'; tile.title = info.title + ' — restart Nebula to finish installing';
        const icon = document.createElement('span'), letter = document.createElement('span'), label = document.createElement('span');
        icon.className = 'app-tile-icon'; letter.className = 'app-tile-letter'; letter.textContent = (info.title.trim()[0] || '?').toUpperCase(); icon.append(letter);
        label.className = 'app-tile-label'; label.textContent = info.title;
        tile.append(icon, label);
        tile.addEventListener('click', () => openAddons());
        grid.append(tile);
      }
      tile.dataset.pending = info.kind;
      const note = document.createElement('span'); note.className = 'app-tile-note'; note.textContent = info.note; tile.append(note);
    }
    applyFilter();
  }

  function open() {
    if (isOpen()) return;
    drawer.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    search.value = '';
    selectFilter('all');
    search.focus();
    onToggle(true);
    void refreshPending();
  }
  function close({restoreFocus = false} = {}) {
    if (!isOpen()) return;
    drawer.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    if (restoreFocus) button.focus();
    onToggle(false);
  }

  button.addEventListener('click', () => isOpen() ? close({restoreFocus: true}) : open());
  search.addEventListener('input', applyFilter);
  search.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' || (event.key === 'Enter' && search.value)) {
      const first = visible()[0];
      if (!first) return;
      event.preventDefault();
      if (event.key === 'Enter') first.click(); else first.focus();
    }
  });
  for (const tab of tabs) tab.addEventListener('click', () => selectFilter(tab.dataset.appFilter, true));
  drawer.querySelector('.app-filters').addEventListener('keydown', event => {
    const at = tabs.findIndex(tab => tab.dataset.appFilter === filter);
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') { event.preventDefault(); selectFilter(tabs[(at + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length].dataset.appFilter, true); }
    else if (event.key === 'ArrowDown') { const first = visible()[0]; if (first) { event.preventDefault(); first.focus(); } }
    else if (event.key === 'ArrowUp') { event.preventDefault(); search.focus(); }
  });
  grid.addEventListener('keydown', event => {
    const shown = visible(), index = shown.indexOf(document.activeElement);
    if (index < 0) return;
    const next = gridMove(index, event.key, shown.length, columns());
    if (next === null) { if (event.key === 'ArrowUp') { event.preventDefault(); tabs.find(tab => tab.dataset.appFilter === filter)?.focus(); } return; }
    event.preventDefault();
    for (const tile of shown) tile.tabIndex = -1;
    shown[next].tabIndex = 0; shown[next].focus();
  });
  // A tile's own handler runs first (target phase); then the drawer closes.
  grid.addEventListener('click', event => { if (event.target.closest('.app-tile')) close(); });
  drawer.querySelector('.app-manage').addEventListener('click', () => { close(); openAddons(); });
  drawer.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close({restoreFocus: true}); } });
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && isOpen() && document.activeElement === button) { event.preventDefault(); close(); } });
  document.addEventListener('pointerdown', event => { if (isOpen() && !drawer.contains(event.target) && !button.contains(event.target)) close(); }, true);
  document.addEventListener('focusin', event => { if (isOpen() && !drawer.contains(event.target) && !button.contains(event.target)) close(); });
  window.addEventListener('blur', () => close());

  // Tiles appear and disappear live (add-ons, Agent Wallet, SDK apps): keep the filter, empty state and badge in step.
  new MutationObserver(() => { applyFilter(); updateBadge(); }).observe(grid, {subtree: true, childList: true, attributes: true, attributeFilter: ['hidden']});
  applyFilter(); updateBadge();
  return {open, close, isOpen, refresh: refreshPending};
}
