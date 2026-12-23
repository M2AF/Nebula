// Panel controls that behave the same whichever app is open:
// - the Chats sidebar folds away from a pull tab on its right edge (remembered); folded, the tab stays at the window edge;
// - the side panel's Expand button gives the open app (Browser, Office, Margin, PDF, Wallet, add-ons, Details) the
//   chat's width until it is pressed again or the panel closes. Margin and PDF route their own Expand buttons here.
export const chatsCollapsedKey = 'nebula.chatsCollapsed';

export function initializePanelCollapse({main = document.querySelector('main'), storage = globalThis.localStorage, onChange = () => {}} = {}) {
  const get = id => document.getElementById(id);
  const toggleChats = get('toggle-chats'), expandPanel = get('expand-panel'), sidebar = main.querySelector('.sidebar');
  // The tab follows the sidebar's right edge; 0 when the sidebar is folded away.
  const edge = () => main.style.setProperty('--chats-edge', (main.classList.contains('chats-collapsed') ? 0 : Math.round(sidebar?.getBoundingClientRect().width || 0)) + 'px');
  if (sidebar && globalThis.ResizeObserver) new ResizeObserver(edge).observe(sidebar);
  function setChats(collapsed, {save = true, notify = true} = {}) {
    main.classList.toggle('chats-collapsed', collapsed);
    toggleChats.setAttribute('aria-expanded', String(!collapsed));
    toggleChats.setAttribute('aria-label', collapsed ? 'Show chats' : 'Hide chats');
    toggleChats.title = collapsed ? 'Show chats' : 'Hide chats';
    edge();
    if (save) try { storage?.setItem(chatsCollapsedKey, collapsed ? '1' : '0'); } catch {}
    if (notify) onChange();
  }
  function setExpanded(expanded) {
    if(main.classList.contains('advanced-layout'))expanded=false;
    main.classList.toggle('panel-expanded', expanded);
    expandPanel.setAttribute('aria-pressed', String(expanded));
    expandPanel.setAttribute('aria-label', expanded ? 'Restore panel' : 'Expand panel');
    expandPanel.title = expanded ? 'Restore: show the chat again' : 'Expand: give this panel the full width';
    onChange();
  }
  toggleChats.addEventListener('click', () => setChats(!main.classList.contains('chats-collapsed')));
  expandPanel.addEventListener('click', () => setExpanded(!main.classList.contains('panel-expanded')));
  let stored = false;
  try { stored = storage?.getItem(chatsCollapsedKey) === '1'; } catch {}
  setChats(stored, {save: false, notify: false});
  return {
    setChats, setExpanded,
    chatsCollapsed: () => main.classList.contains('chats-collapsed'),
    expanded: () => main.classList.contains('panel-expanded'),
    // When the side panel closes, the chat comes back; clear the state so the next panel opens beside the chat.
    dockClosed: () => { if (main.classList.contains('panel-expanded')) setExpanded(false); },
  };
}
