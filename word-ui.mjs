// Host side of the Margin Word panel: loads the sandboxed editor frame and answers its requests through IPC.
const origin = 'nebula-word://app';
import {panelHostAction,panelTheme,observePanelMode} from './app-panel-controls.mjs';
const clean = error => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export function initializeWord({api, showTab, onClose}) {
  const frame = document.getElementById('word-frame'), status = document.getElementById('word-status');
  let ready = false, loading = null, loadTimeout = null, hasReadTextCapability = false, nextReq = 0;
  const hostReqs = new Map();
  const send = data => frame.contentWindow?.postMessage({nebulaWord: true, ...data}, origin);
  const setStatus = (text, error = false) => { status.textContent = text; status.classList.toggle('sr-only', !error); };
  const main = document.querySelector('main');
  const expanded = () => { if (ready) send({type: 'expanded', value: main.classList.contains('panel-expanded')}); };
  observePanelMode(main,expanded,theme);
  async function theme() { if (ready) send({type: 'theme', css: panelTheme(await api.wordTheme(),main)}); }
  function load() {
    loading ??= new Promise((resolve, reject) => {
      loadTimeout = setTimeout(() => { loadTimeout = null; loading = null; reject(Error('Margin Word could not finish loading. Open it again to retry.')); }, 90000);
      frame._wordReady = () => { clearTimeout(loadTimeout); loadTimeout = null; resolve(); };
      frame._wordFailed = error => { clearTimeout(loadTimeout); loadTimeout = null; loading = null; reject(Error('Margin Word could not start: ' + error)); };
      frame.src = origin + '/index.html';
    });
    return loading;
  }
  function close() {
    clearTimeout(loadTimeout);
    loadTimeout = null;
    frame._wordReady = null;
    frame._wordFailed = null;
    for (const item of hostReqs.values()) { clearTimeout(item.timer); item.reject(Error('Margin Word was closed.')); }
    hostReqs.clear();
    ready = false;
    hasReadTextCapability = false;
    loading = null;
    onClose?.();
    api.wordDirty?.(false);
    frame.src = 'about:blank';
    setStatus('');
  }
  function askFrame(payload, ms = 10000) {
    const requestId = 'word-ra-' + String(++nextReq);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { hostReqs.delete(requestId); reject(Error('Margin Word did not respond in time.')); }, ms);
      hostReqs.set(requestId, {resolve, reject, timer});
      send({...payload, requestId});
    });
  }
  async function getReadAloudText() {
    if (!ready) throw Error('Margin Word is still loading.');
    if (hasReadTextCapability) {
      return askFrame({type: 'read-aloud-text'});
    }
    // Backwards-compatible path for already-installed Margin Word add-ons: paginate via the existing agent read op.
    let offset = 0, full = '', more = true;
    const maxChars = 500000;
    while (more && offset < maxChars) {
      const chunk = await askFrame({type: 'agent', op: 'read', args: {offset, limit: 50000}}, 15000);
      const piece = String(chunk?.text || '');
      full += piece;
      more = Boolean(chunk?.more) && piece.length > 0;
      offset += piece.length;
    }
    return {hasDocument: Boolean(full.trim()), text: full, title: 'Margin Word'};
  }
  // Bytes cross to main as they are; the editor transfers its buffers to this window first.
  const actions = {
    'open-document': () => api.wordOpenDocument(),
    save: data => api.wordSave({name: data.name, token: data.token ?? undefined, document: data.document === true, bytes: data.bytes}),
    'recovery-save': data => api.wordRecoverySave({name: data.name, token: data.token ?? undefined, bytes: data.bytes}),
    'recovery-get': () => api.wordRecoveryGet(),
    'recovery-clear': () => api.wordRecoveryClear(),
  };
  window.addEventListener('message', event => {
    if (event.source !== frame.contentWindow || event.origin !== origin || !event.data?.marginWord) return;
    const data = event.data;
    if (data.type === 'ready') { ready = true; hasReadTextCapability = Array.isArray(data.capabilities) && data.capabilities.includes('read-text'); setStatus('Margin Word'); frame._wordReady?.(); expanded(); void theme().catch(error => setStatus(error.message, true)); }
    if (data.type === 'failed') { setStatus('Margin Word could not start: ' + String(data.error || ''), true); frame._wordFailed?.(String(data.error || '')); }
    if (data.type === 'dirty') api.wordDirty?.(data.value === true);
    if (data.type === 'host-action') panelHostAction('word',data.action,showTab);
    if ((data.type === 'read-aloud-reply' || data.type === 'agent-reply') && typeof data.requestId === 'string' && hostReqs.has(data.requestId)) {
      const item = hostReqs.get(data.requestId);
      hostReqs.delete(data.requestId);
      clearTimeout(item.timer);
      if (data.error) item.reject(Error(data.error)); else item.resolve(data.value);
      return;
    }
    if (data.type === 'agent-reply' && typeof data.requestId === 'string') void api.wordAgentReply({requestId: data.requestId, value: data.value, error: typeof data.error === 'string' ? data.error : undefined}).catch(() => {});
    if (data.type === 'request' && typeof data.id === 'string') void (async () => {
      try { const action = actions[data.action]; if (!action) throw Error('Unknown Margin Word action.'); send({type: 'reply', id: data.id, value: await action(data)}); }
      catch (error) { send({type: 'reply', id: data.id, error: clean(error)}); }
    })();
  });
  // The agent's word_ tools: main asks, the editor frame answers. WordCraft only answers while it is on screen, so
  // every call brings Margin Word into view.
  api.onEvent(event => {
    if (event.type === 'margin-theme') void theme().catch(() => {});
    if (event.type === 'word-agent' && typeof event.requestId === 'string') void (async () => {
      try {
        showTab('word');
        await load(); if (!ready) throw Error('Margin Word is not ready.');
        send({type: 'agent', requestId: event.requestId, op: event.op, args: event.args});
      } catch (error) { await api.wordAgentReply({requestId: event.requestId, error: clean(error)}).catch(() => {}); }
    })();
  });
  return {
    open: async () => { showTab('word'); try { await load(); await theme(); } catch (error) { setStatus(error.message, true); } },
    persist: () => { if (ready) send({type: 'persist'}); },
    close,
    getReadAloudText,
    isOpen: () => Boolean(loading || ready),
  };
}
