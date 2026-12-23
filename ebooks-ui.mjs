// Host side of the Margin E-Books panel: loads the sandboxed reader frame and answers its requests through IPC.
// Read Aloud: the frame sends each sentence here and plays the Kokoro audio that comes back.
const origin = 'nebula-ebooks://app';
import {panelHostAction,panelTheme,observePanelMode} from './app-panel-controls.mjs';
const clean = error => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export function initializeEbooks({api, showTab, openSettings}) {
  const frame = document.getElementById('ebooks-frame'), status = document.getElementById('ebooks-status');
  let ready = false, loading = null, loadTimeout = null;
  const send = data => frame.contentWindow?.postMessage({nebulaEbooks: true, ...data}, origin);
  const setStatus = (text, error = false) => { status.textContent = text; status.classList.toggle('sr-only', !error); };
  const main = document.querySelector('main');
  const expanded = () => { if (ready) send({type: 'expanded', value: main.classList.contains('panel-expanded')}); };
  observePanelMode(main,expanded,theme);
  async function theme() { if (ready) send({type: 'theme', css: panelTheme(await api.ebooksTheme(),main)}); }
  function load() {
    loading ??= new Promise((resolve, reject) => {
      loadTimeout = setTimeout(() => { loadTimeout = null; loading = null; reject(Error('Margin E-Books could not finish loading. Open it again to retry.')); }, 60000);
      frame._ebooksReady = () => { clearTimeout(loadTimeout); loadTimeout = null; resolve(); };
      frame.src = origin + '/index.html';
    });
    return loading;
  }
  function close() {
    clearTimeout(loadTimeout);
    loadTimeout = null;
    frame._ebooksReady = null;
    ready = false;
    loading = null;
    frame.src = 'about:blank';
    setStatus('');
  }
  // A PDF chosen in the reader opens in Margin PDF instead.
  const opened = result => { if (result?.handedOff === 'pdf') showTab('pdf'); return result; };
  const actions = {
    'open-dialog': async () => opened(await api.ebooksOpenDialog()),
    'open-book': data => api.ebooksOpen(data.book),
    library: () => api.ebooksLibrary(),
    peek: data => api.ebooksPeek(data.book),
    folder: () => api.ebooksFolder(),
    'choose-folder': () => api.ebooksChooseFolder(),
    update: data => api.ebooksUpdate({id: data.book, patch: data.patch}),
    remove: data => api.ebooksRemove(data.book),
    voice: () => api.ebooksVoice(),
    speak: data => api.ttsSynthesize({text: String(data.text || '').slice(0, 2000), voice: data.voice, speed: data.speed}),
    'voice-settings': () => { openSettings('media'); return true; },
  };
  window.addEventListener('message', event => {
    if (event.source !== frame.contentWindow || event.origin !== origin || !event.data?.marginEbooks) return;
    const data = event.data;
    if (data.type === 'ready') { ready = true; setStatus('Margin E-Books'); frame._ebooksReady?.(); expanded(); void theme().catch(error => setStatus(error.message, true)); }
    if (data.type === 'host-action') panelHostAction('ebooks',data.action,showTab);
    if (data.type === 'request' && typeof data.id === 'string') void (async () => {
      try { const action = actions[data.action]; if (!action) throw Error('Unknown Margin E-Books action.'); send({type: 'reply', id: data.id, value: await action(data)}); }
      catch (error) { send({type: 'reply', id: data.id, error: clean(error)}); }
    })();
  });
  api.onEvent(event => {
    if (event.type === 'margin-theme') void theme().catch(() => {});
    if (event.type === 'ebooks-open-book' && event.book) void (async () => {
      showTab('ebooks');
      try {
        await load();
        send({type: 'open', book: event.book});
      } catch (error) { setStatus(error.message, true); }
    })();
  });
  return {
    open: async () => { showTab('ebooks'); try { await load(); await theme(); } catch (error) { setStatus(error.message, true); } },
    persist: () => { if (ready) send({type: 'persist'}); },
    close,
    isOpen: () => Boolean(loading || ready),
  };
}
