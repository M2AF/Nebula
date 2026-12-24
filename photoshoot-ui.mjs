// Host side of the Margin Photoshoot panel: loads the sandboxed editor frame and answers its requests through IPC.
const origin = 'nebula-photoshoot://app';
import {panelHostAction,panelTheme,observePanelMode} from './app-panel-controls.mjs';
const clean = error => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export function initializePhotoshoot({api, showTab}) {
  const frame = document.getElementById('photoshoot-frame'), status = document.getElementById('photoshoot-status');
  let ready = false, loading = null, loadTimeout = null;
  const send = data => frame.contentWindow?.postMessage({nebulaPhotoshoot: true, ...data}, origin);
  const setStatus = (text, error = false) => { status.textContent = text; status.classList.toggle('sr-only', !error); };
  const main = document.querySelector('main');
  const expanded = () => { if (ready) send({type: 'expanded', value: main.classList.contains('panel-expanded')}); };
  observePanelMode(main,expanded,theme);
  async function theme() { if (ready) send({type: 'theme', css: panelTheme(await api.photoshootTheme(),main)}); }
  function load() {
    loading ??= new Promise((resolve, reject) => {
      loadTimeout = setTimeout(() => { loadTimeout = null; loading = null; reject(Error('Photoshoot could not finish loading. Open it again to retry.')); }, 15000);
      frame._photoshootReady = () => { clearTimeout(loadTimeout); loadTimeout = null; resolve(); };
      frame.src = origin + '/index.html';
    });
    return loading;
  }
  function close() {
    clearTimeout(loadTimeout);
    loadTimeout = null;
    frame._photoshootReady = null;
    ready = false;
    loading = null;
    frame.src = 'about:blank';
    setStatus('');
  }
  const actions = {
    ...Object.fromEntries(['font-download','font-installed','font-library','font-family','font-describe'].map(action =>
      [action, data => api.photoshootFont({action, payload:data.payload})])),
    pick: () => api.photoshootPick(),
    export: data => api.photoshootExport({name: data.name, format: data.format, bytes: data.bytes}),
    'save-project': data => api.photoshootSaveProject({id: data.projectId, name: data.name, bytes: data.bytes, saveAs: data.saveAs}),
    'list-projects': () => api.photoshootListProjects(),
    'open-project': data => api.photoshootOpenProject(data.projectId),
    'remove-project': data => api.photoshootRemoveProject(data.projectId),
    'remove-background': data => api.photoshootRemoveBackground({bytes: data.bytes}),
    'cancel-background': () => api.photoshootCancelBackground(),
  };
  window.addEventListener('message', event => {
    if (event.source !== frame.contentWindow || event.origin !== origin || !event.data?.photoshoot) return;
    const data = event.data;
    if (data.type === 'ready') { ready = true; setStatus('Photoshoot'); frame._photoshootReady?.(); expanded(); void theme().catch(error => setStatus(error.message, true)); }
    if (data.type === 'host-action') panelHostAction('photoshoot',data.action,showTab);
    if (data.type === 'agent-reply' && typeof data.requestId === 'string') void api.photoshootAgentReply({requestId: data.requestId, value: data.value, error: typeof data.error === 'string' ? data.error : undefined}).catch(() => {});
    if (data.type === 'request' && typeof data.id === 'string') void (async () => {
      try { const action = actions[data.action]; if (!action) throw Error('Unknown Photoshoot action.'); send({type: 'reply', id: data.id, value: await action(data)}); }
      catch (error) { send({type: 'reply', id: data.id, error: clean(error)}); }
    })();
  });
  // The agent's photo_ tools: main asks, the editor frame answers. Edits bring Photoshoot into view so the user can watch.
  const quiet = new Set(['state', 'pickColor', 'render-preview']);
  api.onEvent(event => {
    if (event.type === 'margin-theme') void theme().catch(() => {});
    if (event.type === 'photoshoot-agent' && typeof event.requestId === 'string') void (async () => {
      try {
        if (!quiet.has(event.op === 'render' && event.args?.preview ? 'render-preview' : event.op)) showTab('photoshoot');
        await load(); if (!ready) throw Error('Photoshoot is not ready.');
        // Images arrive from main as bytes; the editor opens Blobs (structured clone carries them into the frame).
        const args = event.op === 'open' && Array.isArray(event.args?.files)
          ? {...event.args, files: event.args.files.map(f => f?.blob ? f : {name: f.name, type: f.type, blob: new Blob([f.bytes], {type: f.type || ''})})} : event.args;
        send({type: 'agent', requestId: event.requestId, op: event.op, args});
      } catch (error) { await api.photoshootAgentReply({requestId: event.requestId, error: clean(error)}).catch(() => {}); }
    })();
  });
  return {
    open: async () => { showTab('photoshoot'); try { await load(); await theme(); } catch (error) { setStatus(error.message, true); } },
    persist: () => { if (ready) send({type: 'persist'}); },
    close,
    isOpen: () => Boolean(loading || ready),
  };
}
