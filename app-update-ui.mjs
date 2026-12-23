// The update card above the chat and Settings → Updates. Both show the same state from app-update.mjs.
const megabytes = size => size ? ' (' + Math.round(size / 1048576) + ' MB)' : '';

/** What the card and the Settings page say and offer for a state. Exported for the unit test. */
export function updateView({ stage, version, percent, size, note, installed }) {
  switch (stage) {
    case 'checking': return { text: 'Checking for updates…', busy: true };
    case 'latest': return { text: 'You have the latest version.', action: 'check', label: 'Check for updates' };
    case 'available': return { card: true, text: 'Nebula ' + version + ' is ready to download' + megabytes(size) + '.', action: 'download', label: 'Download update', notes: true };
    case 'downloading': return { card: true, text: 'Downloading Nebula ' + version + '… ' + percent + '%', percent, action: 'cancel', label: 'Cancel' };
    case 'ready': return { card: true, notes: true, action: 'install', label: installed ? 'Restart to update' : 'Close and open installer',
      text: installed ? 'Nebula ' + version + ' is downloaded. Nebula closes, updates and opens again in about a minute. Your chats and settings stay.'
        : 'Nebula ' + version + ' is downloaded. This copy was not installed with the installer, so Nebula closes and the installer opens for you to choose a folder.' };
    case 'updated': return { card: true, text: note, action: 'check', label: 'Check for updates', cardAction: false, notes: true };
    case 'failed': return version ? { card: true, text: note, action: 'download', label: 'Try again', notes: true }
      : { card: /did not finish/.test(note), text: note, action: 'check', label: 'Check for updates' };
    default: return { text: 'Nebula looks for a new version shortly after it opens and once a day.', action: 'check', label: 'Check for updates' };
  }
}

export function initializeUpdates({ api, card, pane }) {
  let state = null;
  let hidden = '';
  let busy = false;
  const part = (root, name) => root.querySelector('[data-update="' + name + '"]');
  const actions = { check: () => api.updateCheck(), download: () => api.updateDownload(), cancel: () => api.updateCancel(), install: () => api.updateInstall() };

  async function run(action) {
    if (busy && action !== 'cancel') return;
    // A download runs until it ends, and Cancel has to work meanwhile, so it does not hold the buttons.
    if (action !== 'download') busy = true;
    render();
    try { state = await actions[action]() ?? state; }
    catch (error) {
      state = await api.updateState().catch(() => state);
      busy = false; render();
      const message = String(error.message).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
      for (const root of [card, pane]) part(root, 'text').textContent = message;
      return;
    }
    busy = false;
    render();
  }

  function render() {
    if (!state) return;
    const view = updateView(state);
    for (const root of [card, pane]) {
      part(root, 'text').textContent = view.text;
      const button = part(root, 'action');
      button.textContent = view.label ?? 'Check for updates';
      button.disabled = view.busy || (busy && view.action !== 'cancel');
      button.dataset.action = view.action ?? '';
      const progress = part(root, 'progress');
      progress.hidden = view.percent === undefined;
      progress.querySelector('i').style.width = (view.percent ?? 0) + '%';
      part(root, 'notes').hidden = !view.notes;
    }
    part(card, 'action').hidden = view.cardAction === false;
    part(card, 'later').textContent = { downloading: 'Hide', updated: 'Close' }[state.stage] ?? 'Later';
    card.hidden = !view.card || hidden === state.stage + state.version;
    part(pane, 'version').textContent = 'Nebula ' + state.current;
    part(pane, 'auto').checked = state.auto;
  }

  for (const root of [card, pane]) {
    part(root, 'action').addEventListener('click', event => { if (event.currentTarget.dataset.action) void run(event.currentTarget.dataset.action); });
    part(root, 'notes').addEventListener('click', () => void api.updateNotes());
  }
  part(card, 'later').addEventListener('click', () => { hidden = state.stage + state.version; render(); });
  part(pane, 'auto').addEventListener('change', async event => { state = await api.updateAuto(event.target.checked); render(); });
  api.onEvent(event => { if (event.type === 'app-update') { state = event.state; render(); } });
  const refresh = () => api.updateState().then(value => { state = value; render(); }).catch(() => {});
  void refresh();
  return { refresh };
}
