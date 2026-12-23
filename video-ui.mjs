// Host side of the Margin Videoshoot panel: loads the sandboxed editor frame and answers its requests through IPC.
const origin = 'nebula-video://app';
import {panelHostAction,panelTheme,observePanelMode} from './app-panel-controls.mjs';
const clean = error => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export function initializeVideo({api, showTab}) {
  const frame = document.getElementById('video-frame'), status = document.getElementById('video-status');
  let ready = false, loading = null, loadTimeout = null;
  const send = data => frame.contentWindow?.postMessage({nebulaVideo: true, ...data}, origin);
  const setStatus = (text, error = false) => { status.textContent = text; status.classList.toggle('sr-only', !error); };
  const main = document.querySelector('main');
  const expanded = () => { if (ready) send({type: 'expanded', value: main.classList.contains('panel-expanded')}); };
  observePanelMode(main,expanded,theme);
  async function theme() { if (ready) send({type: 'theme', css: panelTheme(await api.videoTheme(),main)}); }
  function load() {
    loading ??= new Promise((resolve, reject) => {
      loadTimeout = setTimeout(() => { loadTimeout = null; loading = null; reject(Error('Margin Videoshoot could not finish loading. Open it again to retry.')); }, 60000);
      frame._videoReady = () => { clearTimeout(loadTimeout); loadTimeout = null; resolve(); };
      frame._videoFailed = error => { clearTimeout(loadTimeout); loadTimeout = null; loading = null; reject(Error('Margin Videoshoot could not start: ' + error)); };
      frame.src = origin + '/index.html';
    });
    return loading;
  }
  function close() {
    clearTimeout(loadTimeout);
    loadTimeout = null;
    frame._videoReady = null;
    frame._videoFailed = null;
    ready = false;
    loading = null;
    api.videoDirty?.(false);
    frame.src = 'about:blank';
    setStatus('');
  }
  // Bytes cross to main as they are; the editor transfers its buffers to this window first.
  const actions = {
    'pick-media': () => api.videoPickMedia(),
    'locate-media': data => api.videoLocateMedia({files: data.files}),
    'open-project': () => api.videoOpenProject(),
    save: data => api.videoSave({name: data.name, token: data.token ?? undefined, project: data.project === true, bytes: data.bytes}),
    'export-mp4': data => api.videoExportMp4({name: data.name, bytes: data.bytes}),
    'recovery-save': data => api.videoRecoverySave({name: data.name, token: data.token ?? undefined, bytes: data.bytes}),
    'recovery-get': () => api.videoRecoveryGet(),
    'recovery-clear': () => api.videoRecoveryClear(),
  };
  window.addEventListener('message', event => {
    if (event.source !== frame.contentWindow || event.origin !== origin || !event.data?.marginVideo) return;
    const data = event.data;
    if (data.type === 'ready') { ready = true; setStatus('Margin Videoshoot'); frame._videoReady?.(); expanded(); void theme().catch(error => setStatus(error.message, true)); }
    if (data.type === 'failed') { setStatus('Margin Videoshoot could not start: ' + String(data.error || ''), true); frame._videoFailed?.(String(data.error || '')); }
    if (data.type === 'dirty') api.videoDirty?.(data.value === true);
    if (data.type === 'host-action') panelHostAction('video',data.action,showTab);
    if (data.type === 'agent-reply' && typeof data.requestId === 'string') void api.videoAgentReply({requestId: data.requestId, value: data.value, error: typeof data.error === 'string' ? data.error : undefined}).catch(() => {});
    if (data.type === 'request' && typeof data.id === 'string') void (async () => {
      try { const action = actions[data.action]; if (!action) throw Error('Unknown Margin Videoshoot action.'); send({type: 'reply', id: data.id, value: await action(data)}); }
      catch (error) { send({type: 'reply', id: data.id, error: clean(error)}); }
    })();
  });
  // The agent's video_ tools: main asks, the editor frame answers. FilmCraft only answers while it is on screen, so
  // every call brings Margin Videoshoot into view.
  api.onEvent(event => {
    if (event.type === 'margin-theme') void theme().catch(() => {});
    if (event.type === 'video-agent' && typeof event.requestId === 'string') void (async () => {
      try {
        showTab('video');
        await load(); if (!ready) throw Error('Margin Videoshoot is not ready.');
        send({type: 'agent', requestId: event.requestId, op: event.op, args: event.args});
      } catch (error) { await api.videoAgentReply({requestId: event.requestId, error: clean(error)}).catch(() => {}); }
    })();
  });
  return {
    open: async () => { showTab('video'); try { await load(); await theme(); } catch (error) { setStatus(error.message, true); } },
    persist: () => { if (ready) send({type: 'persist'}); },
    close,
    isOpen: () => Boolean(loading || ready),
  };
}
