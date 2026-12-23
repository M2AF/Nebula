async function initialize() {
  const api = window.workspace;
  let openSettingsQueued = false;
  const queueOpenSettings = () => { openSettingsQueued = true; };
  document.getElementById('open-settings')?.addEventListener('click', queueOpenSettings);
  // Load workspace state and core UI modules in one parallel batch instead of a 20-step sequential waterfall.
  const [
    savedInitial,
    { uploadFile },
    { initializeSpelling },
    { initializeWriting },
    { initializeSdkApps },
    { initializeNebulaApps },
    { initializeAppDrawer },
    { initializePanelResize },
    { initializeDetailsTools },
    { initializeSettingsHelp },
    { contextChoices: defaultContextChoices, qwenOutputChoices: defaultQwenOutputChoices, cpuContextChoices: defaultCpuContextChoices, rateTokenBudgets },
    { createModelPresence },
    { initializeDesktopTools },
    { initializeAssistant },
    { markdownDocumentLink },
    { initializeMargin },
    { initializePdf },
    { pdfDocumentLink },
    { photoshootDocumentLink },
    { initializeTerminalTabs },
    { initializePanelCollapse },
    { initializeCodeExplorer },
    { initializeDocumentReader },
    { KOKORO_VOICES },
    { initializeAdvancedLayout },
    { panelHostAction },
    { chatModels, defaultModelRoles, modelOptions },
    { initializeDashboard },
    { initializeUpdates }
  ] = await Promise.all([
    api.load(),
    import('./file-transfer-ui.mjs'),
    import('./spelling-ui.mjs'),
    import('./writing-ui.mjs'),
    import('./nebula-sdk-ui.mjs'),
    import('./nebula-apps-ui.mjs'),
    import('./app-drawer-ui.mjs'),
    import('./panel-resize.mjs'),
    import('./details-tools-ui.mjs'),
    import('./settings-help.mjs'),
    import('./token-budget.mjs'),
    import('./model-presence.mjs'),
    import('./desktop-tools-ui.mjs'),
    import('./desktop-assistant-ui.mjs'),
    import('./markdown-document-link.mjs'),
    import('./margin-ui.mjs'),
    import('./pdf-ui.mjs'),
    import('./pdf-document-link.mjs'),
    import('./photoshoot-document-link.mjs'),
    import('./terminal-tabs-ui.mjs'),
    import('./panel-collapse.mjs'),
    import('./code-explorer-ui.mjs'),
    import('./doc-reader-ui.mjs'),
    import('./tts-catalog.mjs'),
    import('./advanced-layout.mjs'),
    import('./app-panel-controls.mjs'),
    import('./model-picker.mjs'),
    import('./dashboard-ui.mjs'),
    import('./app-update-ui.mjs')
  ]);
  initializeSpelling({check:word=>api.spelling(word)});
  initializeWriting({review:payload=>api.writingReview(payload),cancel:id=>api.writingCancel(id),targets:[{field:'#prompt',host:'.composer-bar'},{field:'#assistant-prompt',host:'.assistant-compose-actions'}]});
  let pcRouting=false;
  function renderPcState(value){if(!value)return;const item=document.getElementById("pc-assistant-indicator");item.textContent="PC assistant \u00b7 CPU \u00b7 "+value.state;item.title=value.detail||"Automatic CPU controls; click for settings";item.dataset.state=value.state;}

  const updateWindowOverlay = () => document.documentElement.toggleAttribute('data-window-overlay', Boolean(navigator.windowControlsOverlay?.visible));
  updateWindowOverlay();
  navigator.windowControlsOverlay?.addEventListener('geometrychange', updateWindowOverlay);
  const get = id => document.getElementById(id);
  let saved = savedInitial;
  const { initializeAgentDashboard } = await import('./agent-dashboard.mjs');
  const refreshAgentDashboard = initializeAgentDashboard(api,get,()=>saved.id);
  const sdkApps=initializeSdkApps({api,apps:saved.developerApps||[],show:()=>showTab('sdk-app')});
  const updatesUi=initializeUpdates({api,card:get('update-card'),pane:get('update-pane')});
  const nebulaAppsUi=initializeNebulaApps({api,root:get('nebula-apps'),startupNotes:saved.nebulaApps?.notes||[],openApp:id=>{get('settings-dialog').close();return sdkApps.open(id);}});
  // Settings → Programs & models state; read by the token-fit display during startup, so it is declared first.
  let setupInfo = null;
  let ttsStatusCache = null;
  let stopTtsPreview = null;
  const availableApps=saved.nebulaApps;
  for(const [id,button] of [['margin-markdown','toggle-margin'],['margin-pdf','toggle-pdf'],['margin-photoshoot','toggle-photoshoot'],['margin-video','toggle-video'],['margin-word','toggle-word'],['margin-ebooks','toggle-ebooks'],['agent-office','toggle-office']])if(availableApps)get(button).hidden=!availableApps[id];
  // Declare layout-referenced state before initializeAppDrawer / api.onEvent so early clicks cannot hit TDZ.
  let tab = 'context';
  let dockOpen = false;
  let browserOpen = false;
  let pdfOpen = false;
  let officeLoaded = false;
  // The Agent Wallet add-on's tab: shown only once the add-on is installed (Settings → Add-ons).
  let walletLoaded = false;
  let walletReady = false;
  let photoshoot = null;
  let video = null;
  let word = null;
  let ebooks = null;
  const APP_TABS = new Set(['computer-use', 'browser', 'code', 'dashboard', 'office', 'wallet', 'margin', 'pdf', 'photoshoot', 'video', 'word', 'ebooks', 'sdk-app']);
  const { initializeComputerUse } = await import('./computer-use-ui.mjs');
  const computerUse = initializeComputerUse({ api, openConnections: () => openSettingsAt('connections') });
  // Dashboard (title-bar speedometer): live PC resources, loaded models, performance, and the model library and settings.
  let dashboard = null;
  const walletOwnerCards = new Map();
  // Top-bar Apps drawer: the feature buttons (above) live in it as tiles and keep their own handlers.
  const appDrawer=initializeAppDrawer({button:get('toggle-apps'),drawer:get('app-drawer'),statuses:()=>api.appsStatus(),openAddons:()=>openSettingsAt('addons'),onToggle:()=>layout()});
  // Native views (browser, Office, Wallet) draw above the page, so they step aside while an overlay is open.
  const overlayOpen=()=>Boolean(document.querySelector('dialog[open]'))||appDrawer.isOpen();
  let panelResizer,panelCollapse,advancedLayout;
  const detailTools=initializeDetailsTools({api,saved:()=>saved});
  initializeSettingsHelp();
  initializeSettingsHelp(get('dash-model-views'), { id: 'dashboard-help-popup', area: get('dash-scroll') });
  dashboard = initializeDashboard({ api, root: get('dashboard'), getSaved: () => saved, onView: view => dashboardView(view) });

  const presence = createModelPresence(get('model-presence'), saved.model);
  let presenceBusy = false;
  let marginReader = null, wordReader = null;
  const syncDocumentReaders = () => { marginReader?.syncSettings(); wordReader?.syncSettings(); };
  const stopDocumentReaders = except => {
    if (except !== 'margin') marginReader?.stop();
    if (except !== 'word') wordReader?.stop();
  };
  const saveDocReaderTtsPatch = async patch => {
    try {
      saved = await api.ttsSaveSettings(patch);
      renderSettings();
      syncDocumentReaders();
    } catch {}
  };
  const getLiveTtsStatus = async () => {
    if (ttsStatusCache?.installed) return ttsStatusCache;
    try { ttsStatusCache = await api.ttsStatus(); } catch {}
    return ttsStatusCache;
  };
  const margin=initializeMargin({api,getState:()=>saved,showTab,navigate:url=>{showTab('browser');return navigate(url);},onClose:()=>marginReader?.stop()});
  marginReader = initializeDocumentReader({
    container: get('margin'),
    kind: 'margin',
    label: 'Margin Markdown',
    isMarkdown: true,
    getDocument: () => margin.getReadAloudText(),
    getSettings: () => saved?.settings || {},
    onSaveSettings: saveDocReaderTtsPatch,
    getTtsStatus: getLiveTtsStatus,
    synthesize: payload => api.ttsSynthesize(payload),
    openVoiceSettings: () => openSettingsAt('media'),
    onBeforePlay: () => { stopSpeaking?.(); stopTtsPreview?.(); stopDocumentReaders('margin'); }
  });
  const codeExplorer=initializeCodeExplorer({root:get('code'),api,getFolder:()=>saved?.folder||'',onChooseFolder:()=>get('choose-folder').click(),onStateChange:()=>syncAppIndicators()});
  const choosePdfUpload=accept=>api.pdfPickSource(accept);
  const pdf=initializePdf({root:get('pdf'),api:{list:()=>api.pdfList(),new:()=>api.pdfNew(),save:p=>api.pdfSave(p),action:p=>api.pdfAction(p),openRef:p=>api.pdfOpenRef(p),import:p=>api.pdfImport(p),exportFormat:p=>api.pdfExportFormat(p),createFromFile:p=>api.pdfCreateFromFile(p),compare:p=>api.pdfCompare(p)},pick:p=>api.pdfPick(p),upload:choosePdfUpload,download:ref=>api.fileSave(ref),print:id=>api.pdfPrint(id),sign:p=>api.pdfSign(p),register:()=>api.pdfRegister(),openExternal:url=>{showTab('browser');void navigate(url);},minimize:()=>panelHostAction('pdf','minimize',showTab),expand:()=>panelHostAction('pdf','expand',showTab),close:()=>panelHostAction('pdf','close',showTab)});
  get('toggle-pdf').onclick=()=>{if(dockOpen&&tab==='pdf'){dockOpen=false;updateDock();}else{showTab('pdf');void pdf.open().catch(e=>{get('chat-state').textContent=e.message;});}};
  api.onEvent(event=>{if(event.type==='pdf-opened'||event.type==='pdf-password'){showTab('pdf');void(event.type==='pdf-opened'?pdf.activate(event.id):pdf.openRequest(event.request)).catch(e=>{get('chat-state').textContent=e.message;});}else if(event.type==='pdf-error')get('chat-state').textContent=event.message;else if(event.type==='pdf-agent'){showTab('pdf');void pdf.agent(event).catch(e=>{get('chat-state').textContent=e.message;});}else if(event.type==='pdf-changed'&&!get('pdf').hidden)void pdf.refresh().catch(e=>{get('chat-state').textContent=e.message;});});
  // Not awaited: initialization must not pause before the declarations below (layout() reads them).
  const photoshootReady=import('./photoshoot-ui.mjs').then(({initializePhotoshoot})=>(photoshoot=initializePhotoshoot({api,showTab})));
  const videoReady=import('./video-ui.mjs').then(({initializeVideo})=>(video=initializeVideo({api,showTab})));
  get('toggle-video').onclick=()=>{if(dockOpen&&tab==='video'){dockOpen=false;updateDock();}else void videoReady.then(v=>v.open());};
  const wordReady=import('./word-ui.mjs').then(({initializeWord})=>(word=initializeWord({api,showTab,onClose:()=>wordReader?.stop()})));
  wordReader = initializeDocumentReader({
    container: get('word'),
    kind: 'word',
    label: 'Margin Word',
    isMarkdown: false,
    getDocument: async () => (word ?? await wordReady).getReadAloudText(),
    getSettings: () => saved?.settings || {},
    onSaveSettings: saveDocReaderTtsPatch,
    getTtsStatus: getLiveTtsStatus,
    synthesize: payload => api.ttsSynthesize(payload),
    openVoiceSettings: () => openSettingsAt('media'),
    onBeforePlay: () => { stopSpeaking?.(); stopTtsPreview?.(); stopDocumentReaders('word'); }
  });
  get('toggle-word').onclick=()=>{if(dockOpen&&tab==='word'){dockOpen=false;updateDock();}else void wordReady.then(w=>w.open());};
  const ebooksReady=import('./ebooks-ui.mjs').then(({initializeEbooks})=>(ebooks=initializeEbooks({api,showTab,openSettings:section=>openSettingsAt(section)})));
  get('toggle-ebooks').onclick=()=>{if(dockOpen&&tab==='ebooks'){dockOpen=false;updateDock();}else void ebooksReady.then(e=>e.open());};
  get('toggle-photoshoot').onclick=()=>{if(dockOpen&&tab==='photoshoot'){dockOpen=false;updateDock();}else void photoshootReady.then(p=>p.open());};
  get('toggle-margin').onclick=()=>{if(dockOpen&&tab==='margin'){dockOpen=false;updateDock();}else void margin.open().catch(error=>{get('margin-status').textContent=error.message;get('margin-status').classList.remove('sr-only');});};
  const initialStyle = initializeAppearance(saved.appearance);
  const markdown = window.markdownit({ html: false, linkify: true, breaks: true });
  markdown.validateLink = value => {
    try {
      const url = new URL(value);
      return (markdownDocumentLink(value)||pdfDocumentLink(value)||photoshootDocumentLink(value)||['http:', 'https:'].includes(url.protocol)) && !url.username && !url.password;
    } catch { return markdownDocumentLink(value)||pdfDocumentLink(value)||photoshootDocumentLink(value); }
  };
  // Keep remote images from loading automatically as a conversation is rendered.
  markdown.renderer.rules.image = (tokens, index) => markdown.utils.escapeHtml(tokens[index].content);
  dockOpen = initialStyle !== 'modern';
  const terminals=initializeTerminalTabs({api,state:()=>saved,onResize:()=>panelResizer?.refresh()});
  let pageUrl = saved.url;
  function walletOwnerCard(card) {
    if (walletOwnerCards.has(card.requestId)) return;
    const article = node('article', 'approval wallet-owner-card');
    article.dataset.requestId = card.requestId;
    article.append(node('h3', '', card.kind === 'connect' ? 'Connect to the agent wallet?' : 'Agent Wallet request'),
      node('p', 'wallet-owner-origin', card.origin), node('p', 'context-note', `${card.chainFamily} · ${card.method}`),
      node('p', '', card.summary), node('p', 'context-note', 'This site is outside the App Hub. This decision applies to this request only. Wallet signing checks and Stop still apply.'));
    const bar = node('div', 'toolbar');
    for (const [label, allow] of [['Deny', false], ['Allow this request', true]]) {
      const button = node('button', allow ? 'primary' : 'subtle', label); button.type = 'button';
      button.addEventListener('click', async event => {
        if (!event.isTrusted) return;
        for (const control of bar.querySelectorAll('button')) control.disabled = true;
        try { await api.walletDappDecide({ requestId: card.requestId, digest: card.digest, allow }); }
        catch (error) { article.append(node('p', 'error', error.message)); }
      });
      bar.append(button);
    }
    article.append(bar); walletOwnerCards.set(card.requestId, article);
    get('wallet-dapp-requests').append(article); get('wallet-dapp-requests').hidden = false;
    dockOpen = true; showTab('wallet'); layout();
  }
  let officeOpening = null;
  let navigation = saved.navigation;
  let busy = false;
  let attachments = [];
  // Text and code files attached to the next message: { name, text }.
  let attachedFiles = [];
  let attachmentUpload = null;
  // 'edit' or 'regenerate' while the next send replaces the last message and the reply after it.
  let redo = null;
  // The chat a task is running in. Other chats can be opened meanwhile; the task's live output shows only in its own.
  let runChat = null;
  let finishedElsewhere = '';
  const elsewhere = () => busy && runChat !== null && saved.id !== runChat;
  let recorder = null;
  let stopSpeaking = null;
  let modelLoading = false;
  let imageMode = false;
  try { imageMode = localStorage.getItem('gemma-image-mode') === 'on'; } catch {}
  // Direct image mode: with image mode on, the message goes to the image model as written, without Gemma.
  let imageDirect = false;
  try { imageDirect = localStorage.getItem('gemma-image-direct') === 'on'; } catch {}
  let planMode = false;
  let worktreeMode = false;
  let loadingPage = false;
  let library = saved.skills;
  let count = 0;

  const labels = {
    pc_find:'Searched Everything index',pc_open:'Opened search result',everything_status:'Checked Everything',clock_now:'Read clock',timer_list:'Listed timers',timer_start:'Started timer',timer_cancel:'Cancelled timer',calendar_list:'Read calendar',calendar_upsert:'Saved calendar event',calendar_delete:'Deleted calendar event',app_search:'Searched applications',app_open:'Opened application',audio_get:'Read audio',audio_set:'Changed audio',nexus_search_library:'Searched Nexus library',nexus_launch_game:'Launched game',nexus_status:'Read Nexus status',nexus_set_favorite:'Updated game favorite',nexus_rescan:'Rescanned game libraries',
    calculate: 'Calculated expression',
    browser_follow_link: 'Followed observed link', browser_read: 'Read page text', browser_open: 'Opened web page', browser_search: 'Searched the web',
    github_read_repository: 'Read GitHub repository', browser_observe: 'Inspected page', browser_click_point: 'Clicked screenshot coordinates',
    browser_click_control: 'Clicked page control', browser_scroll: 'Scrolled page',
    browser_click: 'Clicked element', browser_type: 'Typed into field', browser_select: 'Chose option', browser_press: 'Pressed key',
    workspace_list: 'Listed files', workspace_glob: 'Found files by pattern', workspace_read: 'Read file', workspace_search: 'Searched files',
    workspace_write: 'Wrote file', workspace_edit: 'Edited file', workspace_patch: 'Patched file', workspace_delete: 'Deleted file', workspace_rename: 'Renamed file',
    shell_run: 'Ran command', shell_start: 'Started background process', shell_logs: 'Read process logs', shell_stop: 'Stopped background process',
    explore_codebase: 'Explored codebase (subagent)', review_changes: 'Reviewed git diff (subagent)', todo_write: 'Updated task checklist',
    context_routing: 'Prepared task context', context_budget: 'Deferred optional context to fit', chat_ready: 'Ready for chat', skill_load: 'Loaded skill', skill_read_file: 'Read skill file',
    image_generate: 'Generated image', model3d_generate: 'Generated 3D model', image_remove_background: 'Processed image transparency', image_layers_split: 'Split image into layers', image_layers_edit: 'Edited an image layer', image_layers_composite: 'Combined image layers', image_generate_cutout: 'Generated a transparent cutout', memory_save: 'Saved to memory', memory_search: 'Searched memory', workspace_semantic_search: 'Searched workspace by meaning',
    tool_search: 'Enabled more tools', second_opinion: 'Consulted the other model', self_diagnosis: 'Self-diagnosis after repeated failures', lesson_learned: 'Learned a lesson'
  };

  function renderGuidance() {
    get('guidance-text').value = saved.guidance.text;
    get('guidance-source').textContent = saved.guidance.source === 'yours' ? 'Edited by you' : saved.guidance.text.trim() ? 'From evaluation' : 'None yet';
  }

  let learnedEntries = [];
  async function renderLearned() {
    try { learnedEntries = await api.memoryList(); } catch (error) { get('learned-status').textContent = error.message; }
    showLearned();
    void renderTranscriptStats();
  }
  async function renderTranscriptStats() {
    const el = get('transcript-stats');
    if (!el || typeof api.transcriptStats !== 'function') return;
    try {
      const stats = await api.transcriptStats();
      el.textContent = stats.runs
        ? `${stats.runs} run${stats.runs === 1 ? '' : 's'} · ${stats.exchanges} exchange${stats.exchanges === 1 ? '' : 's'}${stats.embedded ? ` (${stats.embedded} vectorized)` : ''}`
        : 'No runs yet';
    } catch {
      el.textContent = '';
    }
  }
  async function searchTranscripts(query) {
    const resultsEl = get('transcript-results');
    const statusEl = get('transcript-status');
    const q = String(query || '').trim();
    if (q.length < 2) {
      resultsEl.replaceChildren();
      statusEl.textContent = '';
      return;
    }
    statusEl.textContent = 'Searching past coding sessions…';
    try {
      const hits = await api.transcriptSearch(q, { limit: 8 });
      statusEl.textContent = hits.length
        ? `${hits.length} matching exchange${hits.length === 1 ? '' : 's'} (BM25 + semantic hybrid)`
        : 'No matching past coding sessions found.';
      resultsEl.replaceChildren(...hits.map(hit => {
        const card = node('div', 'learned-row transcript-row');
        const body = node('div', 'learned-body');
        const folderLabel = hit.folder ? hit.folder.replace(/[\\/]+$/, '').split(/[\\/]/).pop() : 'general';
        const metaParts = [hit.created, folderLabel];
        if (hit.tools?.length) metaParts.push(hit.tools.slice(0, 4).join(', '));
        if (hit.failed > 0) metaParts.push(`${hit.failed} tool error${hit.failed === 1 ? '' : 's'}`);
        const meta = node('span', 'learned-meta', metaParts.join(' · '));
        if (hit.folder) meta.title = hit.folder;
        const snippet = node('p', '', hit.snippet);
        const details = document.createElement('details');
        details.className = 'transcript-details';
        const summary = document.createElement('summary');
        summary.textContent = 'View full exchange';
        const pre = node('pre', 'transcript-full', 'Loading…');
        details.append(summary, pre);
        let loaded = false;
        details.addEventListener('toggle', async () => {
          if (!details.open || loaded) return;
          loaded = true;
          try {
            const full = await api.transcriptGet(hit.id);
            pre.textContent = full.text || '(empty)';
          } catch (error) {
            pre.textContent = cleanError(error);
          }
        });
        body.append(meta, snippet, details);
        card.append(body);
        return card;
      }));
    } catch (error) {
      statusEl.textContent = cleanError(error);
      resultsEl.replaceChildren();
    }
  }
  /** The memory list, narrowed by the search box: words in the text, the kind, or the project's folder name. */
  function showLearned() {
    const entries = learnedEntries;
    const words = get('learned-filter').value.toLowerCase().split(/\s+/).filter(Boolean);
    const kindName = entry => entry.kind === 'run' ? 'Past task' : entry.kind === 'lesson' ? 'Lesson' : 'Fact';
    const projectName = entry => entry.folder ? entry.folder.split(/[\\/]/).filter(Boolean).pop() : '';
    const shown = entries.filter(entry => words.every(word => (entry.text + ' ' + kindName(entry) + ' ' + (entry.folder || 'everywhere')).toLowerCase().includes(word)));
    get('learned-count').textContent = entries.length ? (words.length ? shown.length + ' of ' : '') + entries.length + ' saved' : '';
    get('learned-list').replaceChildren(...(shown.length ? shown.slice(0, 300).map(entry => {
      const row = node('div', 'learned-row');
      const text = node('p', '', entry.text);
      const meta = node('span', 'learned-meta', kindName(entry) + ' · ' + (projectName(entry) ? 'project ' + projectName(entry) : 'everywhere') + ' · ' + entry.created.slice(0, 10));
      if (entry.folder) meta.title = entry.folder;
      const edit = node('button', 'subtle', 'Edit');
      edit.type = 'button';
      edit.addEventListener('click', () => {
        const box = node('textarea');
        box.value = entry.text;
        box.maxLength = entry.kind === 'run' ? 1500 : 600;
        box.setAttribute('aria-label', 'Edit memory');
        const save = node('button', 'subtle', 'Save');
        save.type = 'button';
        save.addEventListener('click', async () => {
          save.disabled = true;
          try { learnedEntries = await api.memoryUpdate(entry.id, box.value); get('learned-status').textContent = 'Saved.'; showLearned(); }
          catch (error) { save.disabled = false; get('learned-status').textContent = cleanError(error); }
        });
        text.replaceWith(box);
        edit.replaceWith(save);
        box.focus();
      });
      const remove = node('button', 'subtle', 'Forget');
      remove.type = 'button';
      remove.addEventListener('click', async () => { remove.disabled = true; await api.memoryDelete(entry.id); await renderLearned(); });
      const body = node('div', 'learned-body');
      body.append(meta, text);
      const actions = node('div', 'learned-actions');
      actions.append(edit, remove);
      row.append(body, actions);
      return row;
    }) : [node('p', 'empty-small', entries.length ? 'No memory matches that search.' : 'Nothing learned yet. Gemma saves facts with memory_save and remembers finished tasks automatically.')]));
  }
  let live = null;

  function nearBottom() {
    const box = get('messages');
    return box.scrollHeight - box.scrollTop - box.clientHeight < 120;
  }
  function stick(wasNear) { if (wasNear) get('messages').scrollTop = get('messages').scrollHeight; }

  // The running task's bubble keeps collecting what Gemma streams even while another chat is on screen; it is put
  // back, with everything so far, when its chat is opened again.
  function liveBubble() {
    if (live) {
      if (!elsewhere() && !live.article.isConnected) { get('welcome').hidden = true; get('messages').append(live.article); }
      return live;
    }
    const article = node('article', 'message live');
    const thinking = node('details', 'thinking');
    thinking.hidden = true;
    const thought = node('pre', 'thought');
    thinking.append(node('summary', '', 'Thinking'), thought);
    const copy = node('div', 'live-copy markdown-copy');
    const status = node('p', 'live-status', 'Working…');
    article.append(node('p', 'message-role', pcRouting ? 'PC assistant \u00b7 CPU' : /qwen/i.test(saved.model) ? 'Qwen' : /gemma/i.test(saved.model) ? 'Gemma' : 'Assistant'), thinking, copy, status);
    article.insertBefore(messageTime(Date.now()),thinking);
    if (!elsewhere()) { get('welcome').hidden = true; get('messages').append(article); }
    live = { article, thinking, thought, copy, status, source: '', frame: null };
    return live;
  }
  function endLive() {
    if (live && live.frame !== null) cancelAnimationFrame(live.frame);
    if (live && live.renderTimer) clearTimeout(live.renderTimer);
    live?.article.remove();
    live = null;
  }

  function scheduleMarkdown(bubble, wasNear) {
    if (bubble.frame !== null || bubble.renderTimer) return;
    const paint = () => {
      bubble.frame = null;
      bubble.renderTimer = null;
      bubble.lastRender = performance.now();
      bubble.copy.innerHTML = markdown.render(bubble.source);
      stick(wasNear);
    };
    const gap = bubble.source.length > 6000 ? 64 : 0;
    const wait = gap ? Math.max(0, gap - (performance.now() - (bubble.lastRender || 0))) : 0;
    if (wait > 16) bubble.renderTimer = setTimeout(() => { bubble.renderTimer = null; bubble.frame = requestAnimationFrame(paint); }, wait);
    else bubble.frame = requestAnimationFrame(paint);
  }

  function approvalCard(event) {
    const wasNear = nearBottom();
    if (document.querySelector('.approval[data-id="' + CSS.escape(event.id) + '"]')) return;
    get('welcome').hidden = true;
    const card = node('article', 'approval');
    card.dataset.id = event.id;
    card.dataset.name = event.name;
    if (event.office) card.dataset.office = 'true';
    const heading = node('p', 'approval-title', event.title);
    const meta = node('p', 'approval-meta', event.office ? 'Agent Office · answered there too' : event.name + (event.undoable ? ' · can be undone' : ' · cannot be undone automatically'));
    const detail = node('pre', 'approval-detail', event.detail);
    const bar = node('div', 'toolbar');
    // A request from Agent Office: allow or deny it here, or answer a question in the office itself. A request that
    // always asks (a command reaching outside the workspace) cannot be allowed for good.
    const choices = event.question ? [] : event.office || event.alwaysAsk ? [['Allow once', 'once', 'primary'], ['Deny', 'deny', 'subtle']]
      : [['Allow once', 'once', 'primary'], [event.alwaysLabel || 'Always allow', 'always', 'subtle'], ['Deny', 'deny', 'subtle']];
    for (const [label, decision, style] of choices) {
      const button = node('button', style, label);
      button.type = 'button';
      button.addEventListener('click', () => {
        for (const control of bar.querySelectorAll('button')) control.disabled = true;
        card.dataset.decision = decision;
        void api.respondApproval(event.id, decision);
      });
      bar.append(button);
    }
    if (event.office) {
      const open = node('button', event.question ? 'primary' : 'subtle', event.question ? 'Answer in Agent Office' : 'Open Agent Office');
      open.type = 'button';
      open.addEventListener('click', () => showOffice());
      bar.append(open);
    }
    card.append(heading, meta, detail, bar);
    get('pending-approvals').append(card);
    get('pending-approvals').hidden = false;
    stick(wasNear);
  }
  function closeApproval(id) {
    const card = document.querySelector('.approval[data-id="' + CSS.escape(id) + '"]');
    if (!card) return;
    for (const control of card.querySelectorAll('button')) control.disabled = true;
    const decision = card.dataset.decision;
    card.classList.add('resolved');
    card.querySelector('.toolbar').replaceChildren(node('span', 'approval-result',
      !decision && card.dataset.office ? 'Answered in Agent Office'
        : decision === 'deny' || !decision ? 'Denied' : decision === 'always' ? (card.dataset.name === 'shell_run' ? 'Allowed (always, this command here)' : 'Allowed (always)') : 'Allowed'));
    if(['shell_run','shell_start','verify_gate'].includes(card.dataset.name))card.remove();else get('messages').append(card);
    get('pending-approvals').hidden = !get('pending-approvals').childElementCount;
  }

  const tokenControls = {
    smartContext: { select: 'setting-context', input: 'setting-context-custom', label: 'setting-context-custom-label', fit: 'setting-context-fit', choices: () => saved.contextChoices || defaultContextChoices },
    qwenContext: { select: 'setting-qwen-context-preset', input: 'setting-qwen-context', label: 'setting-qwen-context-label', fit: 'setting-qwen-context-fit', choices: () => saved.contextChoices || defaultContextChoices },
    qwenOutput: { select: 'setting-qwen-output-preset', input: 'setting-qwen-output', label: 'setting-qwen-output-label', fit: 'setting-qwen-output-fit', choices: () => saved.qwenOutputChoices || defaultQwenOutputChoices },
    cpuContext: { select: 'setting-cpu-context-preset', input: 'setting-cpu-context', label: 'setting-cpu-context-label', fit: 'setting-cpu-context-fit', choices: () => saved.cpuContextChoices || defaultCpuContextChoices }
  };

  function syncTokenCustom(spec) {
    const custom = get(spec.select).value === 'custom';
    get(spec.label).hidden = !custom;
    get(spec.input).hidden = !custom;
    get(spec.input).disabled = !custom;
  }

  function populateTokenControl(spec, value) {
    const choices = spec.choices();
    const select = get(spec.select);
    select.replaceChildren(...choices.map(size => new Option((size / 1024) + 'K tokens', size)), new Option('Custom…', 'custom'));
    select.value = choices.includes(value) ? String(value) : 'custom';
    get(spec.input).value = value;
    syncTokenCustom(spec);
  }

  function readTokenControl(spec) {
    const select = get(spec.select);
    return Number(select.value === 'custom' ? get(spec.input).value : select.value);
  }

  function renderTokenFits() {
    // The same estimate holds on Unsloth: it runs llama.cpp with the same weights and KV cache type, so memory need
    // depends on the model and context, not on which backend places the layers.
    const hardware = setupInfo?.hardware || saved.hardware || null;
    const ratings = rateTokenBudgets({
      hardware,
      smartModel: get('setting-model').value.trim() || saved.settings.model,
      qwenModel: get('setting-cpu-model').value.trim() || saved.settings.cpuModel,
      numCtx: readTokenControl(tokenControls.smartContext),
      qwenContext: readTokenControl(tokenControls.qwenContext),
      qwenOutput: readTokenControl(tokenControls.qwenOutput),
      cpuContext: readTokenControl(tokenControls.cpuContext),
      ollamaLongContext: get('setting-long-context').checked,
      cpuAllowPaging: get('setting-cpu-paging').checked,
      installedModels: setupInfo?.installedModels || []
    });
    for (const [key, spec] of Object.entries(tokenControls)) {
      const badge = get(spec.fit);
      if (!badge || !ratings[key]) continue;
      badge.textContent = ratings[key].label;
      badge.dataset.fit = ratings[key].fit;
    }
  }

  function renderCustomContext() {
    syncTokenCustom(tokenControls.smartContext);
    renderTokenFits();
  }

  function renderQualityGroupState() {
    const qualityOn = get('setting-quality').checked;
    const qualityBadge = get('quality-mode-badge');
    const cpuBadge = get('cpu-fallback-badge');
    const cpuGroup = get('settings-cpu-fallback-group');
    if (qualityBadge) {
      qualityBadge.textContent = qualityOn ? 'Quality mode on' : 'Using CPU fallback';
      qualityBadge.dataset.state = qualityOn ? 'active' : 'muted';
    }
    if (cpuBadge) {
      cpuBadge.textContent = qualityOn ? 'Inactive · Quality mode is on' : 'Active · Quality mode is off';
      cpuBadge.dataset.state = qualityOn ? 'muted' : 'active';
    }
    if (cpuGroup) cpuGroup.classList.toggle('is-inactive', qualityOn);
    renderTokenFits();
  }

  let ollamaAssistantDraft = saved.settings.assistantModel || 'qwen3.5:2b-q4_K_M';
  let modelDrafts = {}, modelFieldsBackend = 'ollama', modelRequest = 0;
  const modelCatalogs = {};
  function populateModelSelect(id, models, selected, emptyLabel) {
    const select = get(id);
    select.replaceChildren(...modelOptions(models, selected, emptyLabel).map(item => new Option(item.label, item.value)));
    select.value = selected || '';
  }
  function renderHelperModels(models = modelCatalogs.unsloth || []) {
    populateModelSelect('setting-unsloth-assistant', chatModels(models), get('setting-unsloth-assistant').value, 'Use Fast model on CPU');
    populateModelSelect('setting-unsloth-embedding', models.filter(model => /embed/i.test(model.task || model.name)), get('setting-unsloth-embedding').value, 'Choose a local embedding model');
  }
  const modelLibraries={};
  function sharedLibraryEnabled() {
    if (!modelLibraries[get('setting-backend').value]?.folder) return false;
    try {
      const u=new URL(saved.settings.ollamaUrl || 'http://127.0.0.1:11434');
      return ['127.0.0.1','localhost','[::1]'].includes(u.hostname) && u.protocol==='http:' && u.port==='11434';
    } catch { return false; }
  }
  async function updateLibrary(operation) {
    await setupCall(operation);
    await refreshModelOptions();
  }
  function renderLibrary(result) {
    const shared=sharedLibraryEnabled();
    get('library-title').textContent=result.folder?'Shared model library':'Backend models';
    get('model-manager-block').hidden=get('setting-backend').value==='unsloth' && !shared;
    const box=get('library-repairs');
    box.replaceChildren();
    for(const entry of result.repairable || []) {
      const card=node('details','');
      card.append(node('summary','','Repair · '+entry.name));
      for(const layer of entry.missing) {
        const kind=({model:'Model weights',projector:'Vision projector',draft:'Draft weights',adapter:'Adapter'})[layer.kind] || 'File';
        card.append(node('p','context-note',kind+' · '+layer.problem+(layer.size?' · '+gbText(layer.size):'')));
        if (layer.file) card.append(node('code','',layer.file));
        card.append(node('p','context-note',layer.digest));
        if (layer.problem==='missing') {
          const locate=node('button','subtle','Locate '+(layer.kind==='model'?'weights':layer.kind)+' file');
          locate.type='button';
          locate.onclick=()=>updateLibrary(()=>api.repairModelFile(entry.name,layer.digest));
          card.append(locate);
        }
      }
      card.append(node('p','context-note','For a custom model, download the original GGUF from its source and locate it here. Nebula verifies its SHA-256 before restoring it.'));
      if (shared) {
        card.append(node('p','context-note','For an Ollama registry model, download the tag again. Ollama can reuse existing files. The registry version may have changed.'));
        const download=node('button','subtle','Download again from Ollama');
        download.type='button';
        download.onclick=()=>updateLibrary(()=>api.setupPullModel(entry.name));
        card.append(download);
      }
      box.append(card);
    }
  }
  async function refreshModelOptions() {
    const backend = get('setting-backend').value;
    const request = ++modelRequest;
    const addressField = get(backend === 'unsloth' ? 'setting-unsloth-url' : 'setting-ollama-url');
    const address = addressField.value.trim();
    const key = backend === 'unsloth' ? get('setting-unsloth-key').value.trim() : '';
    const current = () => request === modelRequest && get('setting-backend').value === backend && addressField.value.trim() === address && (backend !== 'unsloth' || get('setting-unsloth-key').value.trim() === key);
    const status = get('model-options-status');
    const options={backend,url:address,...(backend==='unsloth'?{key,autoStart:get('setting-studio-start').checked}:{})};
    const show=(result,final)=>{
      captureModelDraft();
      modelCatalogs[backend] = result.models;
      modelLibraries[backend]=result;
      if (final) modelDrafts[backend] = defaultModelRoles(result.models, modelDrafts[backend]);
      showModelDraft(backend);
      if (backend === 'unsloth') renderHelperModels(result.models);
      renderLibrary(result);
      if (setupInfo) renderModelRows();
      renderTokenFits();
    };
    status.textContent = 'Reading downloaded models…';
    try {
      const disk=await api.modelOptions({backend,url:address,diskOnly:true});
      if (!current()) return;
      if (disk.folder || modelLibraries[backend]?.folder) show(disk,false);
      status.textContent = disk.folder ? disk.folder+' · Checking backend…' : 'Checking backend…';
      const result = await api.modelOptions(options);
      if (!current()) return;
      show(result,true);
      const count=result.models.length;
      const path=result.folder?' · '+result.folder:'';
      const waiting=result.models.filter(m=>m.shared && !m.listed).length;
      status.textContent=result.warning ? result.warning+' You can still select local models.'+path :
        (count ? count+' models available'+path : 'No downloaded models found.'+path) +
        (waiting?' · '+waiting+' local models pending backend discovery.':'');
      get('unsloth-status').textContent = backend === 'unsloth' ? result.warning ||
        'Connected · '+result.models.filter(m=>m.listed).length+' models · '+address : '';
      return !result.warning;
    } catch (error) {
      if (!current()) return;
      status.textContent = cleanError(error) + ' Existing selections are kept.';
      if (backend === 'unsloth') get('unsloth-status').textContent = status.textContent;
      return false;
    }
  }
  function captureModelDraft() {
    modelDrafts[modelFieldsBackend] = { model: get('setting-model').value.trim(), fast: get('setting-fast-model').value.trim(), review: get('setting-cpu-model').value.trim() };
  }
  function showModelDraft(backend) {
    modelFieldsBackend = backend;
    const draft = modelDrafts[backend] || {};
    const models = chatModels(modelCatalogs[backend] || []);
    for (const [id, role] of [['setting-model','model'],['setting-fast-model','fast'],['setting-cpu-model','review']])
      populateModelSelect(id, models, draft[role] || '', 'Choose a downloaded model');
  }
  function modelSettingsPatch() {
    captureModelDraft();
    return { model: modelDrafts.ollama.model, fastModel: modelDrafts.ollama.fast, cpuModel: modelDrafts.ollama.review,
      unslothModel: modelDrafts.unsloth.model, unslothFastModel: modelDrafts.unsloth.fast, unslothReviewModel: modelDrafts.unsloth.review };
  }
  function renderBackendControls() {
    const unsloth = get('setting-backend').value === 'unsloth';
    get('unsloth-settings').hidden = !unsloth;
    get('unsloth-status').hidden = !unsloth;
    for (const id of ['setting-ollama-url', 'setting-cpu-path']) {
      get(id).hidden = unsloth;
      document.querySelector('label[for="' + id + '"]').hidden = unsloth;
    }
    document.querySelector('label[for="setting-cpu-model"]').textContent = unsloth ? 'Review model' : 'Qwen model';
    const qualityGroup = get('setting-quality').closest('.settings-group');
    qualityGroup.querySelector('h4').textContent = unsloth ? 'Review & Quality mode' : 'Qwen & Quality mode';
    get('settings-cpu-fallback-group').querySelector('h4').textContent = unsloth ? 'Review CPU fallback' : 'Qwen CPU fallback';
    get('setting-cpu-paging').closest('label').hidden = unsloth;
    get('setup-ollama-block').hidden = unsloth;
    get('setup-model-picker-heading').closest('.setup-block').hidden = false;
    get('unsloth-model-helpers').hidden = !unsloth;
    get('unsloth-training-settings').hidden = !unsloth;
    get('model-manager-block').hidden = unsloth && !sharedLibraryEnabled();
    get('setup-programs-summary').textContent = unsloth
      ? 'Unsloth runs chat, embeddings and the CPU assistant. Model selections and downloads are in the Dashboard under Models.'
      : 'Ollama runs chat models and the CPU assistant. Model selections and downloads are in the Dashboard under Models.';
    get('dual-model-profile').hidden = false;
    renderTokenFits();
  }

  function renderSettings() {
    ++modelRequest;
    const settings = saved.settings;
    ollamaAssistantDraft = settings.assistantModel || 'qwen3.5:2b-q4_K_M';
    get('setting-backend').value = settings.inferenceBackend || 'ollama';
    get('unsloth-settings').hidden = settings.inferenceBackend !== 'unsloth';
    get('setting-studio-start').checked = settings.unslothAutoStart !== false;
    get('setting-unsloth-url').value = settings.unslothUrl || 'http://127.0.0.1:8888';
    get('setting-unsloth-key').value = '';
    get('setting-unsloth-key').placeholder = saved.unslothKeySaved ? 'Saved securely · leave blank to keep' : 'Paste an Unsloth API key';
    populateModelSelect('setting-unsloth-assistant', chatModels(modelCatalogs.unsloth || []), settings.unslothAssistantModel || '', 'Use Fast model on CPU');
    populateModelSelect('setting-unsloth-embedding', (modelCatalogs.unsloth || []).filter(model => /embed/i.test(model.task || model.name)), settings.unslothEmbeddingModel || 'google/embeddinggemma-300m', 'Choose a local embedding model');
    modelDrafts = { ollama: { model: settings.model, fast: settings.fastModel, review: settings.cpuModel },
      unsloth: { model: settings.unslothModel, fast: settings.unslothFastModel, review: settings.unslothReviewModel } };
    get('output-images-path').textContent = saved.outputFolders?.images || '';
    get('output-files-path').textContent = saved.outputFolders?.files || '';
    get('output-folder-status').textContent = (saved.outputFolders?.warnings || []).join('\n');
    showModelDraft(settings.inferenceBackend || 'ollama');
    get('setting-placement').value = settings.numGpu === 999 || settings.numGpu === 0 ? String(settings.numGpu) : 'auto';
    get('setting-cpu-advisor').checked = settings.cpuAdvisor;
    get('setting-agent-wsl').value = settings.agentWsl || 'off';
    get('setting-cpu-path').value = settings.cpuOllamaPath;
    get('setting-cpu-paging').checked = settings.cpuAllowPaging;
    get('setting-quality').checked = settings.qualityMode;
    get('setting-qwen-effort').value = settings.qwenReasoningEffort;
    populateTokenControl(tokenControls.smartContext, settings.numCtx);
    populateTokenControl(tokenControls.qwenContext, settings.qwenContext);
    populateTokenControl(tokenControls.qwenOutput, settings.qwenOutput);
    populateTokenControl(tokenControls.cpuContext, settings.cpuContext);
    get('setting-steps').value = settings.maxSteps;
    get('setting-thinking').value = settings.thinkingEffort;
    const fastContext = get('setting-fast-context');
    if (![...fastContext.options].some(option => Number(option.value) === settings.fastContext)) fastContext.add(new Option(settings.fastContext.toLocaleString() + ' tokens', String(settings.fastContext)));
    fastContext.value = String(settings.fastContext || 0);
    const fastPlacement = get('setting-fast-placement');
    if (Number.isInteger(settings.fastNumGpu) && ![...fastPlacement.options].some(option => option.value === String(settings.fastNumGpu))) fastPlacement.add(new Option(settings.fastNumGpu + ' GPU layers', String(settings.fastNumGpu)));
    fastPlacement.value = Number.isInteger(settings.fastNumGpu) ? String(settings.fastNumGpu) : 'inherit';
    get('setting-keep-warm').checked = settings.keepModelsWarm;
    get('setting-preload-start').checked = settings.preloadOnStart;
    get('setting-compact-chat').checked = settings.compactChatContext;
    get('setting-long-context').checked = settings.ollamaLongContext;
    get('setting-ollama-url').value = settings.ollamaUrl || 'http://127.0.0.1:11434';
    get('setting-swarm').value = settings.swarmWorkers;
    renderQualityGroupState();
    renderBackendControls();
    get('setting-comfy-url').value = settings.comfyUrl;
    get('setting-free-gpu').checked = settings.freeGpuForImages;
    get('setting-comfy-autostart').checked = settings.comfyAutoStart;
    get('setting-use-reference').checked = settings.useReferenceModel;
    get('setting-comfy-idle').value = settings.comfyIdleMinutes;
    get('setting-voice-model').value = settings.voiceModel;
    get('setting-read-aloud').checked = settings.readAloud;
    get('setting-tts-engine').value = settings.ttsEngine || 'system';
    get('setting-tts-quality').value = settings.ttsQuality || 'fp32';
    get('setting-tts-speed').value = String(settings.ttsSpeed ?? 1);
    get('tts-speed-label').textContent = Number(settings.ttsSpeed ?? 1).toFixed(2) + '×';
    populateTtsVoices(settings.ttsEngine || 'system', settings.ttsEngine === 'kokoro' ? settings.ttsVoice : settings.ttsSystemVoice);
    syncTtsControlsVisibility();
    syncDocumentReaders();
    get('workflow-status').textContent = settings.imageWorkflow
      ? 'Using your imported workflow (' + Object.keys(settings.imageWorkflow).length + ' nodes).'
      : 'Using the built-in Z-Image Turbo workflow.';
    get('reset-workflow').disabled = !settings.imageWorkflow;
    get('model').textContent = saved.model || (settings.useCpuModel ? settings.cpuModel : settings.useFast ? settings.fastModel : settings.model);
    const speaker = /muse[-_]?glimmer/i.test(get('model').textContent) ? 'Muse' : /qwen/i.test(get('model').textContent) ? 'Qwen' : /gemma/i.test(get('model').textContent) ? 'Gemma' : 'the assistant';
    get('prompt').placeholder = 'Message ' + speaker + '…';
    get('prompt').setAttribute('aria-label', 'Message ' + speaker);
    presence.select(get('model').textContent);
    get('use-smart').setAttribute('aria-pressed', !settings.useFast && !settings.useCpuModel);
    get('use-fast').setAttribute('aria-pressed', settings.useFast && !settings.useCpuModel);
    get('use-qwen').setAttribute('aria-pressed', settings.useCpuModel);
    get('use-fast').textContent = 'Fast';
    get('use-smart').textContent = 'Smart';
    get('use-smart').title = 'Smart: ' + settings.model + ' (best for coding, tools and the browser)';
    get('use-fast').title = 'Fast: ' + settings.fastModel + ' (quicker replies for chat and voice)';
    if (settings.inferenceBackend === 'unsloth') {
      get('use-smart').title = 'Unsloth Smart: ' + (settings.unslothModel || 'choose a model in Settings');
      get('use-fast').title = 'Unsloth Fast: ' + (settings.unslothFastModel || settings.unslothModel || 'choose a model in Settings');
    }
    get('use-qwen').textContent = 'Quality';
    get('use-qwen').title = settings.inferenceBackend === 'unsloth' ? 'Quality (Unsloth): ' + (settings.unslothReviewModel || settings.unslothModel || 'choose a model in Settings') : 'Quality: ' + settings.cpuModel;
    get('request-opinion').hidden = !settings.cpuAdvisor;
  }

  function renderPermissions() {
    const names = Object.keys(saved.permissions || {});
    get('permission-list').replaceChildren(...(names.length ? names.map(name => {
      const row = node('div', 'permission-row');
      const revoke = node('button', 'subtle', 'Revoke');
      revoke.type = 'button';
      revoke.addEventListener('click', async () => { saved = await api.revokePermission(name); renderPermissions(); });
      // Command grants name their command and folder; the old all-or-nothing shell_run grant is dropped at startup.
      row.append(node('code', '', name), revoke);
      return row;
    }) : [node('p', 'empty-small', 'Nothing is always allowed.')]));
  }

  function renderMcp(servers = saved.mcpServers) {
    saved.mcpServers = servers;
    get('mcp-storage').textContent = saved.secretsEncrypted ? 'Connector settings and sign-in tokens are encrypted with Windows data protection.' : 'Warning: OS encryption is unavailable, so connector settings are stored unencrypted.';
    get('mcp-servers').replaceChildren(...servers.map(server => {
      const card = node('article', 'tool mcp-server');
      const head = node('div', 'mcp-head');
      head.append(node('h3', '', server.name), node('span', 'chip chip-' + server.status, server.status.replace('-', ' ')));
      card.append(head, node('p', '', server.type.toUpperCase() + ' · ' + server.target));
      if (server.error) card.append(node('p', 'error-text', server.error));
      if (server.tools.length) {
        const list = node('details', 'mcp-tools');
        list.append(node('summary', '', server.tools.length + ' tools (' + server.tools.filter(tool => tool.readOnly).length + ' read-only)'));
        for (const tool of server.tools) list.append(node('p', '', (tool.readOnly ? '◇ ' : '◆ ') + tool.original));
        card.append(list);
      }
      const bar = node('div', 'toolbar');
      const actions = server.status === 'connected' ? [['Disconnect', api.disconnectMcp]] :
        server.status === 'disabled' ? [] : [[server.status === 'needs-auth' ? 'Sign in' : 'Connect', api.connectMcp]];
      if (server.type !== 'stdio' && server.status !== 'disabled') actions.push(['Sign out', api.signOutMcp]);
      if (server.name !== 'office') actions.push(['Remove', async name => {
        if (!window.confirm('Remove the connector ' + name + '? Gemma will no longer be able to use it.')) return saved.mcpServers;
        saved = await api.removeConnector(name);
        get('mcp-config').value = saved.mcpConfig;
        return saved.mcpServers;
      }]);
      for (const [label, action] of actions) {
        const button = node('button', 'subtle', label);
        button.type = 'button';
        button.disabled = ['connecting', 'authorizing'].includes(server.status);
        button.addEventListener('click', async () => { button.disabled = true; renderMcp(await action(server.name)); });
        bar.append(button);
      }
      card.append(bar);
      return card;
    }));
    if (!servers.length) get('mcp-servers').append(node('p', 'empty-small', 'No connectors yet.'));
    renderGallery();
  }

  // The connector gallery: one card per listed service, showing whether it is added and connected.
  const cleanMessage = error => String(error?.message ?? error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  let galleryBusy = '';
  let tokenOpen = '';
  async function galleryAction(id, label, action) {
    galleryBusy = id;
    get('connector-status').textContent = label;
    renderGallery();
    try {
      saved = await action();
      get('mcp-config').value = saved.mcpConfig;
      get('connector-status').textContent = '';
      tokenOpen = '';
    } catch (error) {
      get('connector-status').textContent = cleanMessage(error);
    } finally {
      galleryBusy = '';
      renderMcp(saved.mcpServers);
    }
  }
  function renderGallery() {
    const gallery = get('connector-gallery');
    if (!gallery) return;
    const servers = new Map((saved.mcpServers ?? []).map(server => [server.name, server]));
    gallery.replaceChildren(...(saved.connectorCatalog ?? []).map(connector => {
      const server = servers.get(connector.id);
      const card = node('article', 'connector-card');
      card.dataset.connector = connector.id;
      const head = node('div', 'connector-head');
      head.append(node('span', 'connector-mark', connector.name.slice(0, 1)), node('strong', '', connector.name));
      const state = !server ? '' : server.status === 'connected' ? 'Connected · ' + server.tools.length + ' tools'
        : server.status === 'needs-auth' ? 'Needs sign-in' : server.status === 'authorizing' ? 'Waiting for sign-in in your browser…'
        : server.status === 'connecting' ? 'Connecting…' : server.tokenRefused ? 'Token refused' : server.status === 'error' ? 'Could not connect' : server.status;
      if (state) head.append(node('span', 'chip chip-' + server.status, state));
      card.append(head, node('p', 'connector-about', connector.about));
      if (server?.error) card.append(node('p', 'error-text', server.error));
      const bar = node('div', 'toolbar');
      const button = (label, style, onClick) => {
        const element = node('button', style, label);
        element.type = 'button';
        element.disabled = Boolean(galleryBusy);
        element.addEventListener('click', onClick);
        bar.append(element);
        return element;
      };
      if (!server && connector.auth === 'token' && tokenOpen === connector.id) {
        const input = node('input');
        input.type = 'password';
        input.placeholder = 'Paste your ' + connector.name + ' token';
        input.setAttribute('aria-label', connector.name + ' token');
        input.autocomplete = 'off';
        const help = node('p', 'context-note', connector.tokenHint + ' ');
        const link = node('a', '', 'Create a token on ' + connector.name);
        link.href = connector.tokenUrl;
        link.addEventListener('click', event => { event.preventDefault(); void api.openConnectorHelp(connector.id); });
        help.append(link);
        card.append(help, input);
        button('Connect', 'primary', () => void galleryAction(connector.id, 'Connecting ' + connector.name + '…', () => api.addConnector(connector.id, input.value)));
        button('Cancel', 'subtle', () => { tokenOpen = ''; renderGallery(); });
      } else if (!server && connector.auth === 'local') {
        const sandbox = node('input');
        sandbox.placeholder = 'NOCA Lite sandbox name';
        sandbox.setAttribute('aria-label', 'NOCA Lite sandbox name');
        sandbox.autocomplete = 'off';
        sandbox.maxLength = 63;
        card.append(sandbox);
        button('Connect', 'primary', () => void galleryAction(connector.id, 'Connecting ' + connector.name + '…', () => api.addConnector(connector.id, sandbox.value)));
      } else if (!server) {
        button(galleryBusy === connector.id ? 'Adding…' : 'Add', 'primary', () => {
          if (connector.auth === 'token') { tokenOpen = connector.id; renderGallery(); return; }
          void galleryAction(connector.id, 'Opening your browser to sign in to ' + connector.name + '…', () => api.addConnector(connector.id));
        });
      } else {
        if (connector.auth === 'browser' && (server.status === 'needs-auth' || server.status === 'error')) button('Sign in again', 'subtle', () => void galleryAction(connector.id, 'Opening your browser…', async () => { await api.connectMcp(connector.id); return api.load(); }));
        if (connector.auth === 'local' && server.status === 'error') button('Reconnect', 'subtle', () => void galleryAction(connector.id, 'Reconnecting…', async () => { await api.connectMcp(connector.id); return api.load(); }));
        button('Remove', 'subtle', () => {
          if (!window.confirm('Remove ' + connector.name + '? Gemma will no longer be able to use it, and its sign-in is deleted from this PC.')) return;
          void galleryAction(connector.id, 'Removing ' + connector.name + '…', () => api.removeConnector(connector.id));
        });
      }
      card.append(bar);
      return card;
    }));
  }
  get('connector-address-add').addEventListener('click', () => {
    const address = get('connector-address').value.trim();
    if (!address) return;
    void galleryAction('address', 'Adding ' + address + '…', async () => {
      const result = await api.addConnectorByAddress(address);
      get('connector-address').value = '';
      return result;
    });
  });

  /** The Agent Office card in Settings → Connections: where it is, whether it runs, whether Gemma is connected. */
  function renderOffice(office) {
    if (!office) return;
    const chip = get('office-chip');
    const state = !office.dir ? ['not found', 'chip-error'] : office.connected ? ['connected', 'chip-connected'] :
      office.configured ? ['added, not connected', 'chip-disconnected'] : ['not connected', 'chip-disconnected'];
    chip.textContent = state[0];
    chip.className = 'chip ' + state[1];
    get('office-detail').textContent = !office.dir ? 'Agent Office was not found in Documents, your home folder or the Desktop. Choose its folder.' :
      office.dir + ' · ' + (office.running ? 'running' : 'not running (starts by itself when Gemma needs it)') + (office.error ? ' · ' + office.error : '');
    get('office-connect').hidden = !office.dir || office.connected;
    get('office-connect').textContent = office.configured ? 'Reconnect Agent Office' : 'Connect Agent Office';
    get('office-open').disabled = !office.dir;
  }

  function renderFunes(funes) {
    if (!funes) return;
    const chip = get('funes-chip');
    const state = !funes.binary ? ['not installed', 'chip-disconnected']
      : funes.connected ? ['connected', 'chip-connected']
      : funes.configured ? ['added, not connected', 'chip-disconnected']
      : ['installed', 'chip-disconnected'];
    chip.textContent = state[0];
    chip.className = 'chip ' + state[1];
    get('funes-detail').textContent = !funes.binary
      ? `Not found on this PC. Click "Install Funes" or run in PowerShell: ${funes.installCommand}`
      : `${funes.binary}${funes.version ? ' · ' + funes.version : ''}${funes.connected && funes.tools ? ` · ${funes.tools} MCP tools ready` : ''}${funes.error ? ' · ' + funes.error : ''}`;
    get('funes-install').hidden = Boolean(funes.binary);
    get('funes-connect').hidden = !funes.binary || funes.connected;
    get('funes-connect').textContent = funes.configured ? 'Reconnect Funes' : 'Connect Funes';
    get('funes-index').hidden = !funes.binary;
    get('funes-disconnect').hidden = !funes.configured;
  }

  async function funesAction(button, action, busyText, doneText) {
    const status = get('funes-status');
    button.disabled = true;
    status.textContent = busyText;
    try {
      const result = await action();
      if (result?.initial) {
        saved = result.initial;
        get('mcp-config').value = saved.mcpConfig;
        renderMcp();
        renderFunes(result.funes);
      } else if (result?.funes) {
        renderFunes(result.funes);
      } else {
        renderFunes(result);
      }
      status.textContent = typeof doneText === 'function' ? doneText(result) : (doneText || '');
    } catch (error) {
      status.textContent = cleanError(error);
    } finally {
      button.disabled = false;
    }
  }

  /** The office connector was just added: show it in Settings → Connections. */
  function applyOfficeConnector(next) {
    saved = next;
    get('mcp-config').value = saved.mcpConfig;
    renderMcp();
  }

  async function officeAction(button, action, busy) {
    const status = get('office-status');
    button.disabled = true;
    status.textContent = busy;
    try {
      const result = await action();
      if (result?.initial) {
        saved = result.initial;
        get('mcp-config').value = saved.mcpConfig;
        renderMcp();
        renderOffice(result.office);
      } else renderOffice(result);
      status.textContent = '';
    } catch (error) {
      status.textContent = error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    } finally {
      button.disabled = false;
    }
  }

  function renderUndo() {
    const count = saved.undoCount || 0;
    get('undo-changes').hidden = !count;
    get('undo-changes').textContent = 'Undo last task’s file changes (' + count + ')';
    syncChangeCards();
  }

  async function undoLastTask() {
    try {
      saved = await api.undo();
      message('assistant', saved.messages.at(-1).content);
      renderEnvironment();
    } catch (error) { get('chat-state').textContent = cleanError(error); }
  }

  const CHANGES_SHOWN = 3;
  const changesIcon = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="M12 7.5v5M9.5 10h5M9.5 16h5"/></svg>';
  /** The Changes card under a reply: how many files that task changed, each file's added and removed lines, Undo and View changes. */
  function changesCard(changes) {
    const total = key => changes.reduce((sum, change) => sum + change[key], 0);
    const counts = (added, removed) => [node('span', 'diff-count add', '+' + added), node('span', 'diff-count del', '−' + removed)];
    const verb = changes.every(change => change.status === 'created') ? 'Created ' : changes.every(change => change.status === 'deleted') ? 'Deleted ' : 'Edited ';
    const card = node('section', 'changes-card');
    card.setAttribute('aria-label', 'Changes');
    const head = node('div', 'changes-card-head');
    const icon = node('span', 'changes-card-icon');
    icon.innerHTML = changesIcon;
    const heading = node('div', 'changes-card-title');
    const totals = node('span', 'changes-card-counts');
    totals.append(...counts(total('added'), total('removed')));
    heading.append(node('strong', '', verb + changes.length + (changes.length === 1 ? ' file' : ' files')), totals);
    const undo = node('button', 'changes-card-undo', 'Undo ↩');
    undo.type = 'button';
    undo.title = 'Put these files back as they were before this task';
    undo.setAttribute('aria-label', 'Undo these file changes');
    undo.addEventListener('click', () => void undoLastTask());
    const view = node('button', 'subtle changes-card-view', 'View changes');
    view.type = 'button';
    view.addEventListener('click', () => void showChanges());
    head.append(icon, heading, undo, view);
    const list = node('ul', 'changes-card-files');
    const rows = changes.map(change => {
      const row = node('li');
      const open = node('button', 'changes-card-file');
      open.type = 'button';
      open.title = change.path;
      const name = node('span', 'changes-card-path');
      const slash = Math.max(change.path.lastIndexOf('/'), change.path.lastIndexOf('\\')) + 1;
      name.append(node('span', 'changes-card-folder', change.path.slice(0, slash)), node('span', 'changes-card-name', change.path.slice(slash)));
      open.append(name);
      if (change.status !== 'modified') open.append(node('span', 'file-change-status ' + change.status, change.status === 'created' ? 'new' : 'deleted'));
      if (change.note) open.append(node('span', 'changes-card-folder', 'no diff'));
      else open.append(...counts(change.added, change.removed));
      open.addEventListener('click', () => void showChanges(change.path));
      row.append(open);
      return row;
    });
    list.append(...rows);
    card.append(head, list);
    const extra = rows.slice(CHANGES_SHOWN);
    if (extra.length) {
      const more = node('button', 'changes-card-more');
      more.type = 'button';
      const fold = folded => {
        for (const row of extra) row.hidden = folded;
        more.textContent = folded ? 'Show ' + extra.length + ' more file' + (extra.length === 1 ? '' : 's') : 'Show fewer files';
        more.setAttribute('aria-expanded', String(!folded));
      };
      more.addEventListener('click', () => fold(!extra[0].hidden));
      fold(true);
      card.append(more);
    }
    return card;
  }
  /**
   * Only the chat's last task keeps the earlier copies of its files, so only its card can undo or open diffs.
   * Cards from earlier tasks stay as a record of what changed.
   */
  function syncChangeCards() {
    const entries = [...get('messages').querySelectorAll('.message')];
    const lastUser = entries.findLastIndex(article => article.classList.contains('user'));
    const latest = saved.undoCount ? entries.slice(lastUser + 1).findLast(article => article.querySelector('.changes-card')) : null;
    for (const card of get('messages').querySelectorAll('.changes-card')) {
      const current = Boolean(latest?.contains(card));
      card.querySelector('.changes-card-undo').hidden = !current;
      card.querySelector('.changes-card-undo').disabled = busy || loadingPage;
      card.querySelector('.changes-card-view').hidden = !current;
      for (const row of card.querySelectorAll('.changes-card-file')) row.disabled = !current;
    }
  }
  /** Open the Output tab on the last task's diffs, at one file when a path is given. */
  async function showChanges(path) {
    showTab('preview');
    await refreshChanges();
    const files = [...get('changes-content').querySelectorAll('.file-change')];
    const target = path ? files.find(entry => entry.dataset.path === path) : null;
    if (target) target.open = true;
    (target ?? get('changes-content')).scrollIntoView({ block: 'start' });
  }

  function node(tag, className, value) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (value !== undefined) element.textContent = value;
    return element;
  }

  function feedbackBar(meta) {
    const bar = node('div', 'message-actions');
    const buttons = [];
    for (const [rating, label, title] of [['up', '👍', 'Good answer: keep for training'], ['down', '👎', 'Bad answer: exclude from training and forget this run']]) {
      const button = node('button', 'icon-button', label);
      button.type = 'button';
      button.title = title;
      button.setAttribute('aria-label', title);
      button.setAttribute('aria-pressed', meta.rating === rating);
      button.addEventListener('click', async () => {
        const next = meta.rating === rating ? null : rating;
        try {
          meta.rating = await api.rate(meta.runId, next);
          refreshAgentDashboard();
          for (const other of buttons) other.setAttribute('aria-pressed', other === button && next !== null);
        } catch (error) { button.title = error.message; }
      });
      buttons.push(button);
    }
    const learn = node('button', 'subtle small', 'Save as skill');
    learn.type = 'button';
    learn.title = 'Draft a reusable skill from how Gemma did this task';
    learn.addEventListener('click', async () => {
      learn.disabled = true;
      learn.textContent = 'Drafting skill…';
      try {
        const draft = await api.draftSkill(meta.runId);
        get('edit-skill').value = '';
        get('skill-name').value = draft.name;
        get('skill-body').value = draft.content;
        get('skill-status').textContent = 'Draft written by Gemma from this run. Review and edit it, then save.';
        showTab('skills');
        get('skill-name').focus();
      } catch (error) {
        get('chat-state').textContent = error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
      } finally {
        learn.disabled = false;
        learn.textContent = 'Save as skill';
      }
    });
    bar.append(...buttons, learn);
    return bar;
  }

  const copyIcon = '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/></svg>';
  const checkIcon = '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  /** Copy a message as written (Markdown source for Gemma's replies), with a brief check mark when done. */
  function copyButton(text) {
    const button = node('button', 'icon-button copy-button');
    button.type = 'button';
    button.title = 'Copy message';
    button.setAttribute('aria-label', 'Copy message');
    button.innerHTML = copyIcon;
    button.addEventListener('click', async () => {
      try {
        await api.copyText(text);
        button.innerHTML = checkIcon;
        button.title = 'Copied';
        setTimeout(() => { button.innerHTML = copyIcon; button.title = 'Copy message'; }, 1500);
      } catch (error) { button.title = cleanError(error); }
    });
    return button;
  }

  const editIcon = '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/></svg>';
  const regenIcon = '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5"/></svg>';
  /**
   * Edit (on your last message) puts it back in the message box; sending replaces it and Gemma's reply.
   * Regenerate (on Gemma's last reply) asks the same message again. Only the latest turn shows them.
   */
  function redoButton(kind, content = '') {
    const label = kind === 'edit' ? 'Edit message' : 'Regenerate reply';
    const button = node('button', 'icon-button redo-button');
    button.type = 'button';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.innerHTML = kind === 'edit' ? editIcon : regenIcon;
    button.addEventListener('click', () => {
      if (busy || loadingPage) return;
      const last = [...(saved.messages ?? [])].reverse().find(entry => entry.role === 'user');
      if (!last) return;
      redo = kind;
      get('prompt').value = (last.skill ? '/' + last.skill + ' ' : '') + (kind === 'edit' ? content || last.content : last.content);
      if (kind === 'regenerate') { get('composer').requestSubmit(); return; }
      get('chat-state').textContent = 'Editing your last message. Send to replace it and the reply after it, or press Esc to cancel.';
      get('prompt').focus();
    });
    return button;
  }
  /** True when the newest message on screen from you was sent with images. */
  function lastUserHadImages() {
    const users = get('messages').querySelectorAll('.message.user');
    return Boolean(users[users.length - 1]?.dataset.images);
  }
  /** Only the latest message and reply offer Edit and Regenerate. */
  function markLatestTurn() {
    const all = [...get('messages').querySelectorAll('.message')];
    for (const article of all) article.classList.remove('latest-turn');
    const lastUser = all.findLastIndex(article => article.classList.contains('user'));
    if (lastUser < 0) return;
    for (const article of all.slice(lastUser)) article.classList.add('latest-turn');
  }
  /** Take the last message and everything after it off the screen, before it is sent again. */
  function removeLastTurn() {
    const all = [...get('messages').querySelectorAll('.message')];
    const lastUser = all.findLast(article => article.classList.contains('user'));
    if (!lastUser) return;
    let next = lastUser;
    while (next) { const after = next.nextElementSibling; next.remove(); next = after; }
  }

  /** What Gemma thought and which tools it used for a saved reply, folded away under the reply's name. */
  function workDetails(meta) {
    const details = node('details', 'thinking work-done');
    const tools = meta.tools ?? [];
    const failed = tools.filter(tool => !tool.ok).length;
    const label = [meta.thinking ? 'Thought' : '', tools.length ? 'used ' + tools.length + (tools.length === 1 ? ' tool' : ' tools') + (failed ? ' (' + failed + ' failed)' : '') : '']
      .filter(Boolean).join(' · ');
    details.append(node('summary', '', label.charAt(0).toUpperCase() + label.slice(1)));
    if (tools.length) {
      const list = node('ul', 'work-tools');
      for (const tool of tools) list.append(node('li', tool.ok ? '' : 'failed', (labels[tool.name] || tool.name) + (tool.target ? ': ' + tool.target : '') + (tool.ok ? '' : ' ✗')));
      details.append(list);
    }
    if (meta.thinking) details.append(node('pre', 'thought', meta.thinking));
    return details;
  }

  /** Output shows its note only when it has neither changed files nor code blocks. */
  function updateOutputEmpty(blocks = get('preview-content').children.length) {
    get('preview-empty').hidden = Boolean(blocks || get('changes-content').children.length || get('chat-download-list').children.length);
  }

  /**
   * The Output tab's "files changed" view: each file the chat's last task changed, with a GitHub-style diff (removed
   * lines red, added green, old and new line numbers). Files Gemma created show as all added.
   */
  function renderChanges(list) {
    const box = get('changes-content');
    box.replaceChildren();
    get('changes-count').hidden = !list.length;
    get('changes-count').textContent = list.length;
    if (list.length) {
      const added = list.reduce((sum, change) => sum + change.added, 0);
      const removed = list.reduce((sum, change) => sum + change.removed, 0);
      const title = node('div', 'changes-title');
      title.append(node('h3', '', list.length + (list.length === 1 ? ' file' : ' files') + ' changed in the last task'),
        node('span', 'diff-count add', '+' + added), node('span', 'diff-count del', '−' + removed));
      box.append(title);
    }
    for (const change of list) {
      const details = node('details', 'file-change');
      details.dataset.path = change.path;
      details.open = list.length <= 6;
      const summary = node('summary');
      summary.append(node('span', 'file-change-path', change.path),
        node('span', 'file-change-status ' + change.status, { created: 'new', deleted: 'deleted', modified: 'changed' }[change.status]),
        node('span', 'diff-count add', '+' + change.added), node('span', 'diff-count del', '−' + change.removed));
      summary.title = change.path;
      if(change.status!=='deleted'&&markdownDocumentLink(change.path)){const open=node('button','subtle','Open in Margin');open.type='button';open.onclick=event=>{event.preventDefault();event.stopPropagation();void margin.openLink(change.path);};summary.append(open);}
      else if(change.status!=='deleted'&&pdfDocumentLink(change.path)){const open=node('button','subtle','Open in Margin PDF');open.type='button';open.onclick=event=>{event.preventDefault();event.stopPropagation();showTab('pdf');void api.pdfOpenLink({target:change.path,chatId:saved.id}).then(()=>pdf.refresh()).catch(e=>{get('chat-state').textContent=e.message;});};summary.append(open);}
      else if(change.status!=='deleted'&&photoshootDocumentLink(change.path)){const open=node('button','subtle','Open in Photoshoot');open.type='button';open.onclick=event=>{event.preventDefault();event.stopPropagation();showTab('photoshoot');void photoshootReady.then(()=>api.photoshootOpenLink({target:change.path,chatId:saved.id})).catch(e=>{get('chat-state').textContent=e.message;});};summary.append(open);}
      else if(change.status!=='deleted'){const open=node('button','subtle','Open in Code');open.type='button';open.onclick=event=>{event.preventDefault();event.stopPropagation();showTab('code');void codeExplorer.openFile(change.path);};summary.append(open);}
      details.append(summary);
      if (change.note) details.append(node('p', 'empty-small', change.note));
      const diff = node('div', 'diff');
      for (const hunk of change.hunks) {
        diff.append(node('div', 'diff-hunk', '@@ -' + hunk.oldStart + ',' + hunk.oldLines + ' +' + hunk.newStart + ',' + hunk.newLines + ' @@'));
        for (const line of hunk.lines) {
          const row = node('div', 'diff-line ' + (line.type === '+' ? 'add' : line.type === '-' ? 'del' : 'same'));
          row.append(node('span', 'diff-no', line.old ?? ''), node('span', 'diff-no', line.new ?? ''),
            node('span', 'diff-sign', line.type === ' ' ? '' : line.type === '-' ? '−' : '+'), node('span', 'diff-text', line.text));
          diff.append(row);
        }
      }
      if (change.hunks.length) details.append(diff);
      if (change.truncated) details.append(node('p', 'empty-small', 'This diff is long, so only its first part is shown.'));
      box.append(details);
    }
    updateOutputEmpty();
  }
  let changesRequest = 0;
  async function refreshChanges() {
    const id = ++changesRequest;
    try {
      const list = await api.changedFiles();
      if (id === changesRequest) renderChanges(list);
      await refreshChatDownloads();
    } catch { /* the view keeps what it showed */ }
  }
  let changesTimer = null;
  /** While Gemma writes files, the view follows along, at most a few times a second. */
  function refreshChangesSoon() {
    clearTimeout(changesTimer);
    changesTimer = setTimeout(() => void refreshChanges(), 300);
  }

  /** A Copy button on each code block in a reply, copying just that block's code. */
  function addCodeCopy(container) {
    for (const pre of container.querySelectorAll('pre')) {
      const code = pre.querySelector('code') ?? pre;
      const button = node('button', 'icon-button code-copy');
      button.type = 'button';
      button.title = 'Copy code';
      button.setAttribute('aria-label', 'Copy code');
      button.innerHTML = copyIcon;
      button.addEventListener('click', async () => {
        try {
          await api.copyText(code.textContent.replace(/\n$/, ''));
          button.innerHTML = checkIcon;
          button.title = 'Copied';
          setTimeout(() => { button.innerHTML = copyIcon; button.title = 'Copy code'; }, 1500);
        } catch (error) { button.title = cleanError(error); }
      });
      pre.classList.add('has-copy');
      pre.append(button);
    }
  }

  function speakButton(copy) {
    const button = node('button', 'icon-button speak-button', '🔊');
    button.type = 'button';
    button.title = 'Read this reply aloud';
    button.setAttribute('aria-label', 'Read this reply aloud');
    button.setAttribute('aria-pressed', 'false');
    button.addEventListener('click', () => {
      if (button.getAttribute('aria-pressed') === 'true') { stopSpeaking?.(); return; }
      readAloud(copy, button);
    });
    return button;
  }
  function readAloud(copy, button) {
    stopSpeaking?.();
    stopDocumentReaders();
    for (const other of document.querySelectorAll('.speak-button[aria-pressed="true"]')) other.setAttribute('aria-pressed', 'false');
    button?.setAttribute('aria-pressed', 'true');
    const text = window.gemmaVoice.speakableText(copy);
    if (!text) { button?.setAttribute('aria-pressed', 'false'); return; }
    const settings = saved?.settings || {};
    const onEnd = () => { button?.setAttribute('aria-pressed', 'false'); stopSpeaking = null; };
    if (settings.ttsEngine === 'kokoro' && typeof window.gemmaVoice.speakNeural === 'function') {
      stopSpeaking = window.gemmaVoice.speakNeural(text, {
        synthesize: payload => api.ttsSynthesize(payload),
        voice: settings.ttsVoice || 'af_heart',
        speed: settings.ttsSpeed ?? 1,
        dtype: settings.ttsQuality || 'fp32',
        fallbackVoice: settings.ttsSystemVoice || '',
        onEnd
      });
    } else {
      stopSpeaking = window.gemmaVoice.speak(text, {
        voiceName: settings.ttsSystemVoice || '',
        speed: settings.ttsSpeed ?? 1,
        onEnd
      });
    }
  }

  /** Cards for images Gemma generated, loaded from the app's image folder. */
  function imageGallery(chatId, images) {
    const gallery = node('div', 'generated-images');
    for (const item of images) {
      const figure = node('figure', 'generated-image');
      const image = node('img');
      image.alt = item.prompt;
      image.width = item.width;
      image.height = item.height;
      image.loading = 'lazy';
      api.imageData(chatId, item.name).then(url => { image.src = url; }).catch(() => { figure.classList.add('missing'); image.alt = 'Image no longer available'; });
      const caption = node('figcaption');
      const details = node('details');
      details.append(node('summary', '', item.width + '×' + item.height + (Number.isSafeInteger(item.seed) ? ' · seed ' + item.seed : '') + (item.seconds ? ' · ' + item.seconds + ' s' : '') + (item.generator ? ' · ' + item.generator : '')), node('p', 'image-prompt', item.prompt));
      // A 3D result is shown in an interactive viewer (the cut-out it was built from is its placeholder); Open and Save act on its .glb.
      const target = item.model || item.name;
      const stage = item.model ? modelStage(chatId, item, image) : image;
      const open = node('button', 'subtle small', item.model ? 'Open 3D model' : 'Open');
      open.type = 'button';
      open.addEventListener('click', () => api.openImage(chatId, target).catch(error => { get('chat-state').textContent = cleanError(error); }));
      const keep = node('button', 'subtle small', item.model ? 'Save model as…' : 'Save as…');
      keep.type = 'button';
      keep.addEventListener('click', async () => {
        try {
          const file = await api.saveImage(chatId, target);
          if (file) get('chat-state').textContent = 'Saved to ' + file;
        } catch (error) { get('chat-state').textContent = cleanError(error); }
      });
      caption.append(details, open, keep);
      if (stage.spinButton) caption.append(stage.spinButton);
      figure.append(stage.element ?? stage, caption);
      gallery.append(figure);
    }
    return gallery;
  }
  // 3D viewer for a generated model. It mounts while the card is on screen (or near it) and is released when the card
  // scrolls well away, so a long chat never holds more WebGL contexts than are visible. It turns slowly by default.
  function modelStage(chatId, item, poster) {
    const element = node('div', 'model-stage');
    const hint = node('span', 'model-hint', 'Drag to spin · click, then scroll to zoom');
    element.append(poster, hint);
    const spinButton = node('button', 'subtle small', 'Pause spin');
    spinButton.type = 'button';
    let spin = true;
    let viewer = null;
    let loading = null;
    spinButton.addEventListener('click', () => {
      spin = !spin;
      viewer?.setSpin(spin);
      spinButton.textContent = spin ? 'Pause spin' : 'Spin';
    });
    let failed = false;
    const mount = () => {
      if (viewer || loading || failed) return;
      const controller = new AbortController();
      loading = controller;
      element.classList.add('loading');
      import('./model-viewer.mjs')
        .then(({ mountModelViewer }) => mountModelViewer(element, () => api.modelData(chatId, item.model), { spin, signal: controller.signal }))
        .then(made => { if (made && loading === controller) { viewer = made; element.classList.add('live'); } })
        .catch(error => { if (!controller.signal.aborted) { failed = true; element.classList.add('failed'); hint.textContent = '3D preview unavailable: ' + cleanError(error); } })
        .finally(() => { if (loading === controller) loading = null; element.classList.remove('loading'); });
    };
    const unmount = () => {
      loading?.abort();
      loading = null;
      viewer?.dispose();
      viewer = null;
      element.classList.remove('live');
    };
    new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting) mount();
        else unmount(); // also fires when the card leaves the page (chat switched)
      }
    }, { rootMargin: '400px 0px' }).observe(element);
    return { element, spinButton };
  }
  function cleanError(error) { return String(error?.message ?? error).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); }
  function downloadableFile(file,ref){const card=node('div','downloadable-file');card.append(node('strong','',file.name));const row=node('div','message-actions');const actions=[['Save as…',()=>api.fileSave(ref)],['Show on PC',()=>api.fileReveal(ref)]];if(/\.pdf$/i.test(file.name))actions.unshift(['Open in Margin PDF',()=>{showTab('pdf');return pdf.openRef(ref);}]);for(const [label,action] of actions){const button=node('button','subtle small',label);button.type='button';button.onclick=async()=>{button.disabled=true;try{await action();}catch(error){get('chat-state').textContent=cleanError(error);}finally{button.disabled=false;}};row.append(button);}card.append(row);return card;}
  async function refreshChatDownloads(){const id=saved.id;try{const list=await api.chatFiles(id);if(saved.id!==id)return;const root=get('chat-download-list');root.replaceChildren();for(const file of list)root.append(downloadableFile(file,file.ref));get('chat-downloads').hidden=!list.length;updateOutputEmpty();}catch{}}
  get('chat-download-refresh').onclick=refreshChatDownloads;

  function messageTime(at){const time=node('time','message-time');const value=at?new Date(at):null;if(value&&!Number.isNaN(value.valueOf())){time.dateTime=value.toISOString();time.textContent=new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'}).format(value);time.title=value.toLocaleString();}else time.textContent='Earlier message · date not recorded';return time;}
  function enhanceMarginLinks(container, chatId) {
    const links = [...container.querySelectorAll('a[href]')];
    if (!links.length) return;
    const seenImages = new Set();
    let gallery = null;
    for (const a of links) {
      const href = a.getAttribute('href') || '';
      const kind = pdfDocumentLink(href) ? 'pdf' : photoshootDocumentLink(href) ? 'photoshoot' : markdownDocumentLink(href) ? 'markdown' : null;
      if (!kind) continue;
      a.classList.add('margin-file-chip');
      a.dataset.marginApp = kind;
      if (!a.querySelector('.margin-file-badge')) {
        const badge = node('span', 'margin-file-badge', kind === 'pdf' ? 'PDF' : kind === 'photoshoot' ? 'Photoshoot' : 'Margin');
        badge.setAttribute('aria-hidden', 'true');
        a.append(badge);
      }
      if (kind === 'photoshoot' && !seenImages.has(href) && seenImages.size < 4 && api.chatImagePreview) {
        seenImages.add(href);
        if (!gallery) {
          gallery = node('div', 'chat-file-previews');
          container.append(gallery);
        }
        const hostGallery = gallery;
        void api.chatImagePreview({ target: href, chatId }).then(preview => {
          if (!preview?.dataUrl) return;
          const btn = node('button', 'chat-file-thumb');
          btn.type = 'button';
          btn.title = 'Open ' + preview.name + ' in Margin Photoshoot';
          const img = document.createElement('img');
          img.src = preview.dataUrl;
          img.alt = preview.name;
          img.loading = 'lazy';
          const cap = node('span', 'chat-file-thumb-caption', preview.name + ' · Open in Photoshoot');
          btn.append(img, cap);
          btn.onclick = () => {
            showTab('photoshoot');
            void photoshootReady.then(() => api.photoshootOpenLink({ target: href, chatId })).catch(e => { get('chat-state').textContent = e.message; });
          };
          hostGallery.append(btn);
        }).catch(() => {});
      }
    }
  }
  function message(role, content, meta = {}) {
    get('welcome').hidden = true;
    const article = node('article', 'message ' + role);
    if (role === 'user' && meta.attachments) article.dataset.images = String(meta.attachments);
    const copy = role === 'assistant' ? node('div', 'message-copy markdown-copy') : node('p', 'message-copy', content);
    if (role === 'assistant') {
      copy.innerHTML = markdown.render(content);
      addCodeCopy(copy);
      enhanceMarginLinks(copy, meta.chatId || saved.id);
    }
    article.append(node('p', 'message-role', role === 'user' ? 'You' : /^PC assistant/.test(meta.model||'') ? 'PC assistant \u00b7 CPU' : /qwen/i.test(meta.model || 'gemma') ? 'Qwen' : /gemma/i.test(meta.model || 'gemma') ? 'Gemma' : 'Assistant'));
    if (meta.telemetry?.outcome) {
      const badge = node('span','agent-outcome',meta.telemetry.outcome);
      badge.dataset.outcome = meta.telemetry.outcome;
      badge.title = [meta.telemetry.reason,meta.telemetry.toolCalls+' tool calls',Math.round(meta.telemetry.wallTimeMs/1000)+'s'].filter(Boolean).join(' · ');
      article.append(badge);
    }
    article.append(messageTime(meta.at??(meta.historical?null:Date.now())));
    if (role === 'assistant' && (meta.thinking || meta.tools?.length)) article.append(workDetails(meta));
    article.append(copy);
    if (role === 'user' && meta.skill) article.append(node('p', 'attachment-note skill-note', '/' + meta.skill));
    if (role === 'user' && meta.imageMode) article.append(node('p', 'attachment-note', meta.imageDirect ? 'Image mode · direct' : 'Image mode'));
    if (role === 'user' && meta.files?.length) article.append(node('p', 'attachment-note', '📄 ' + meta.files.join(', ')));
    if(role==='user')for(const file of meta.uploadedFiles||[])article.append(downloadableFile(file,{kind:'upload',id:file.id}));
    if (role === 'user' && meta.attachments) article.append(node('p', 'attachment-note', '📎 ' + meta.attachments + (meta.attachments === 1 ? ' image attached' : ' images attached')));
    if (role === 'assistant' && meta.fileChanges?.length) article.append(changesCard(meta.fileChanges));
    if (role === 'assistant' && meta.generated?.length) article.append(imageGallery(meta.chatId || saved.id, meta.generated));
    if (role === 'assistant') {
      const bar = meta.runId ? feedbackBar(meta) : node('div', 'message-actions');
      if (window.gemmaVoice) bar.prepend(speakButton(copy));
      bar.prepend(copyButton(content));
      // A reply to a message sent with images can't be asked again without them, since images aren't kept.
      if (!meta.noRedo && !lastUserHadImages()) bar.append(redoButton('regenerate'));
      article.append(bar);
    } else {
      const bar = node('div', 'message-actions user-actions');
      bar.append(copyButton(content));
      // Images aren't kept with a message, so one sent with images can't be redone without them.
      if (!meta.attachments) bar.append(redoButton('edit', content));
      article.append(bar);
    }
    get('messages').append(article);
    markLatestTurn();
    syncChangeCards();
    article.scrollIntoView({ block: 'end' });
    if (role === 'assistant') {
      const blocks = [...content.matchAll(/\x60\x60\x60([^\n]*)\n([\s\S]*?)\x60\x60\x60/g)];
      get('preview-content').replaceChildren();
      updateOutputEmpty(blocks.length);
      for (const [, language, code] of blocks) {
        const card = node('div', 'receipt');
        card.append(node('h3', 'artifact-title', language.trim() || 'Text'), node('pre', '', code.trimEnd()));
        if (/^(markdown|md|text)?$/i.test(language.trim())) {
          const draft = node('button', 'subtle', 'Edit as skill draft');
          draft.type = 'button';
          draft.addEventListener('click', () => {
            get('edit-skill').value = '';
            get('skill-name').value = '';
            get('skill-body').value = code.trim().slice(0, 12000);
            get('skill-status').textContent = 'Review the draft and name it before saving.';
            showTab('skills');
            get('skill-name').focus();
          });
          card.append(draft);
        }
        get('preview-content').append(card);
      }
    }
  }

  let layoutFrame = 0;
  let lastBrowserBox = '__unset__', lastOfficeBox = '__unset__', lastWalletBox = '__unset__';
  const boxKey = b => (b ? `${b.x},${b.y},${b.width},${b.height}` : 'null');
  function applyLayoutNow() {
    layoutFrame = 0;
    const sendBrowser = b => { const k = boxKey(b); if (k !== lastBrowserBox) { lastBrowserBox = k; void api.layout(b); } };
    const sendOffice = b => { const k = boxKey(b); if (k !== lastOfficeBox) { lastOfficeBox = k; void api.officeLayout(b); } };
    const sendWallet = b => { const k = boxKey(b); if (k !== lastWalletBox) { lastWalletBox = k; void api.walletLayout(b); } };
    if (panelResizer?.dragging || advancedLayout?.dragging()) { sendBrowser(null); sendOffice(null); sendWallet(null); return; }
    const showing = name => advancedLayout?.enabled() ? advancedLayout.visible(name) : dockOpen && tab === name;
    computerUse.visible(showing('computer-use'));
    const ownerWaiting = walletOwnerCards.size > 0;
    get('wallet-empty').hidden = walletLoaded || ownerWaiting;
    if (overlayOpen() || !showing('wallet') || !walletLoaded) sendWallet(null);
    else {
      const box = get('wallet-surface').getBoundingClientRect();
      sendWallet(Object.fromEntries(['x', 'y', 'width', 'height'].map(key => [key, Math.round(box[key])])));
    }
    get('office-empty').hidden = officeLoaded;
    if (overlayOpen() || !showing('office') || !officeLoaded) sendOffice(null);
    else {
      const box = get('office-surface').getBoundingClientRect();
      sendOffice(Object.fromEntries(['x', 'y', 'width', 'height'].map(key => [key, Math.round(box[key])])));
    }
    get('web-surface').querySelector('.empty').hidden = Boolean(pageUrl);
    if (overlayOpen() || !showing('browser') || !pageUrl) {
      sendBrowser(null);
      return;
    }
    const rectangle = get('web-surface').getBoundingClientRect();
    sendBrowser(Object.fromEntries(['x', 'y', 'width', 'height'].map(key => [key, Math.round(rectangle[key])])));
  }
  function layout() {
    if (layoutFrame) return;
    layoutFrame = requestAnimationFrame(applyLayoutNow);
  }

  function showTab(name) {
    const appId={margin:'margin-markdown',pdf:'margin-pdf',photoshoot:'margin-photoshoot',video:'margin-video',word:'margin-word',ebooks:'margin-ebooks'}[name];
    if(appId&&availableApps&&!availableApps[appId]){openSettingsAt('addons');return;}
    tab = name;
    dockOpen = true;
    if (name === 'browser') browserOpen = true;
    if (name === 'pdf') pdfOpen = true;
    updateDock();
    if (advancedLayout?.enabled()) {
      if(name==='commands')detailTools.commands();
      if(name==='git')void detailTools.refreshGit();
      if(name==='memory')void renderLearned();
      if(name==='dashboard')dashboard?.activate();
      return;
    }
    get('memory').hidden = name !== 'memory';
    get('browser').hidden = name !== 'browser';
    get('computer-use').hidden = name !== 'computer-use';
    get('code').hidden = name !== 'code';
    get('dashboard').hidden = name !== 'dashboard';
    get('office').hidden = name !== 'office';
    get('margin').hidden = name !== 'margin';
    get('pdf').hidden = name !== 'pdf';
    get('photoshoot').hidden = name !== 'photoshoot';
    get('video').hidden = name !== 'video';
    get('word').hidden = name !== 'word';
    get('ebooks').hidden = name !== 'ebooks';
    get('sdk-app').hidden = name !== 'sdk-app';
    get('wallet').hidden = name !== 'wallet';
    get('inspector-tabs').hidden = APP_TABS.has(name);
    for (const button of document.querySelectorAll('[data-tab]')) {
      const active = button.dataset.tab === name;
      button.setAttribute('aria-pressed', active);
      get(button.dataset.tab).hidden = !active;
    }
    layout();
    if(name==='commands')detailTools.commands();
    if(name==='git')void detailTools.refreshGit();
    if(name==='memory')void renderLearned();
    if(name==='dashboard')dashboard?.activate();
  }

  function syncAppIndicators() {
    const running = {
      'toggle-browser': browserOpen || (dockOpen && tab === 'browser'),
      'toggle-code': codeExplorer.isOpen() || (dockOpen && tab === 'code'),
      'toggle-office': officeLoaded || (dockOpen && tab === 'office'),
      'toggle-wallet': walletLoaded || (dockOpen && tab === 'wallet'),
      'toggle-margin': margin.isOpen() || (dockOpen && tab === 'margin'),
      'toggle-pdf': pdfOpen || pdf.hasTabs() || (dockOpen && tab === 'pdf'),
      'toggle-photoshoot': Boolean(photoshoot?.isOpen()) || (dockOpen && tab === 'photoshoot'),
      'toggle-video': Boolean(video?.isOpen()) || (dockOpen && tab === 'video'),
      'toggle-word': Boolean(word?.isOpen()) || (dockOpen && tab === 'word'),
      'toggle-ebooks': Boolean(ebooks?.isOpen()) || (dockOpen && tab === 'ebooks')
    };
    for (const [id, on] of Object.entries(running)) get(id)?.toggleAttribute('data-running', on);
  }

  function updateDock() {
    const main = document.querySelector('main');
    const isApp = APP_TABS.has(tab);
    main.classList.toggle('dock-closed', !dockOpen);
    main.dataset.workView = isApp ? tab : 'details';
    const title = { notebook: 'Session notes', advanced: 'Work inspector' }[document.documentElement.dataset.workspaceStyle] || 'Details';
    get('work-title').textContent = { 'computer-use': 'Computer use', browser: 'Browser', code: 'Code', dashboard: 'Dashboard', office: 'Agent Office', wallet: 'Agent Wallet', margin: 'Margin', photoshoot: 'Photoshoot', video: 'Margin Videoshoot', word: 'Margin Word', ebooks: 'Margin E-Books', 'sdk-app':'Apps' }[tab] || title;
    get('toggle-dock').textContent = title;
    get('toggle-dock').setAttribute('aria-pressed', dockOpen && !isApp);
    get('toggle-wallet').setAttribute('aria-pressed', dockOpen && tab === 'wallet');
    get('wallet-refresh').hidden = tab !== 'wallet';
    // Office and Wallet keep their own refresh buttons; Margin and PDF are editors and have none.
    const refresh = { browser: 'Reload page', code: 'Refresh explorer', dashboard: 'Refresh dashboard', 'sdk-app': 'Reload app' }[tab];
    get('panel-refresh').hidden = !refresh;
    if (refresh) { get('panel-refresh').title = refresh; get('panel-refresh').setAttribute('aria-label', refresh); }
    get('minimize-dock').hidden = !isApp;
    get('close-dock').title = isApp ? 'Close app (unloads it)' : 'Close';
    get('toggle-browser').setAttribute('aria-pressed', dockOpen && tab === 'browser');
    get('toggle-computer-use').setAttribute('aria-pressed', dockOpen && tab === 'computer-use');
    get('toggle-code').setAttribute('aria-pressed', dockOpen && tab === 'code');
    get('toggle-dashboard').setAttribute('aria-pressed', dockOpen && tab === 'dashboard');
    get('toggle-office').setAttribute('aria-pressed', dockOpen && tab === 'office');
    get('toggle-margin').setAttribute('aria-pressed', dockOpen && tab === 'margin');
    get('toggle-pdf').setAttribute('aria-pressed', dockOpen && tab === 'pdf');
    get('toggle-photoshoot').setAttribute('aria-pressed', dockOpen && tab === 'photoshoot');
    get('toggle-video').setAttribute('aria-pressed', dockOpen && tab === 'video');
    get('toggle-word').setAttribute('aria-pressed', dockOpen && tab === 'word');
    get('toggle-ebooks').setAttribute('aria-pressed', dockOpen && tab === 'ebooks');
    syncAppIndicators();
    sdkApps.sync(dockOpen && tab === 'sdk-app');
    document.querySelector('.work').hidden = !dockOpen;
    if (!dockOpen) panelCollapse?.dockClosed();
    panelResizer?.refresh();
    advancedLayout?.sync(tab,dockOpen);
    layout();
  }

  // Collapse controls live on the Chats sidebar and the chat itself (they replace Office's Saved chats / Expand Office).
  panelCollapse=initializePanelCollapse({onChange:()=>{panelResizer?.refresh();layout();}});

  function renderChats() {
    get('chat-title').textContent = saved.title;
    const filter = get('chat-filter').value.trim().toLowerCase();
    get('chat-list').replaceChildren();
    for (const chat of saved.chats.filter(item => (item.title + ' ' + item.folder).toLowerCase().includes(filter))) {
      const button = node('button', 'chat-link', chat.title);
      button.type = 'button';
      button.title = chat.folder || chat.title;
      button.setAttribute('aria-current', chat.id === saved.id ? 'true' : 'false');
      // Other chats stay open to read while Gemma works; the one it is working in is marked.
      button.disabled = loadingPage;
      if (busy && chat.id === runChat) {
        button.classList.add('chat-running');
        button.title = 'Gemma is working here · ' + button.title;
      }
      button.addEventListener('click', () => updateWorkspace(() => api.switchChat(chat.id), true, { duringRun: true }));
      const remove = node('button', 'chat-delete', '×');
      remove.type = 'button';
      remove.title = 'Delete chat';
      remove.setAttribute('aria-label', 'Delete chat: ' + chat.title);
      remove.disabled = loadingPage || (busy && chat.id === runChat);
      remove.addEventListener('click', () => updateWorkspace(() => api.deleteChat(chat.id), true, { duringRun: true }));
      const row = node('div', 'chat-row');
      row.append(button, remove);
      get('chat-list').append(row);
    }
  }

  /** " · 42 tokens/s · 1.8 s to read the prompt" for the last model call, when Ollama reported it. */
  function speedNote(speed) {
    if (!speed?.tokensPerSecond) return '';
    return ' Last reply: ' + speed.tokensPerSecond + ' tokens/s' + (Number.isFinite(speed.promptSeconds) ? ', ' + speed.promptSeconds.toFixed(1) + ' s to read the prompt' : '') + '.';
  }

  function renderContext(context = saved.context) {
    const estimate = context?.estimate || saved.estimate;
    const measured = Number.isFinite(context?.actual) ? context.actual : null;
    const categories = Object.entries(estimate);
    const subtotal = categories.reduce((total, [, amount]) => total + amount, 0);
    if (measured !== null && measured > subtotal) categories.push(['Tools and runtime', measured - subtotal]);
    const used = measured ?? subtotal;
    const limit = saved.contextLimit;
    get('context-usage').textContent = (measured === null ? '≈ ' : '') + used.toLocaleString() + ' / ' + limit.toLocaleString();
    get('context-note').textContent = measured === null
      ? 'Estimated tokens before the next run. Tool output can add to this total.'
      : 'Total from Ollama for the last model call. Category sizes are estimates.' + speedNote(context?.speed);
    get('context-breakdown').replaceChildren();
    get('context-segments').replaceChildren();
    for (const [label, amount] of [...categories, ['Available', Math.max(0, limit - used)]]) {
      const swatch = 'context-' + label.split(' ')[0].toLowerCase();
      const item = node('div', 'context-row ' + swatch);
      item.append(node('dt', '', label), node('dd', '', amount.toLocaleString()));
      get('context-breakdown').append(item);
      if (label !== 'Available' && amount) {
        const segment = node('span', swatch);
        segment.style.width = Math.min(100, amount / limit * 100) + '%';
        get('context-segments').append(segment);
      }
    }
  }

  function renderTerminalFolder() { terminals.refresh(); }

  function renderEnvironment() {
    void refreshChanges();
    const workspaceLabel = get('chat-workspace');
    workspaceLabel.textContent = saved.folder;
    workspaceLabel.title = saved.folder;
    workspaceLabel.hidden = !saved.folder;
    get('context-folder').textContent = saved.folder || 'No folder selected';
    const folderButton = get('choose-folder');
    const folderAction = saved.folder ? 'Change folder' : 'Choose folder';
    folderButton.setAttribute('aria-label', folderAction);
    folderButton.title = saved.folder ? folderAction + ': ' + saved.folder : folderAction;
    get('remove-folder').hidden = !saved.folder;
    renderTerminalFolder();
    void codeExplorer?.syncFolder();
    get('memory-text').value = saved.memory;
    renderContext();
    renderUndo();
    renderWorktreeBar(saved.pendingWorktree);
    renderCodingModes();
  }

  function renderTodos(items) {
    const strip = get('todo-strip');
    if (!strip) return;
    if (!Array.isArray(items) || !items.length) {
      strip.hidden = true;
      strip.open = false;
      get('todo-summary').replaceChildren();
      get('todo-items').replaceChildren();
      return;
    }
    strip.hidden = false;
    const completed = items.filter(item => item.status === 'completed').length;
    const current = items.find(item => item.status === 'in_progress') || items.find(item => item.status !== 'completed');
    get('todo-summary').replaceChildren(node('span', 'todo-progress', 'Tasks · ' + completed + '/' + items.length + ' done'), node('span', 'todo-current', current?.text || 'All tasks complete'));
    get('todo-summary').title = current?.text || 'All tasks complete';
    get('todo-items').replaceChildren(...items.map(item => {
      const mark = item.status === 'completed' ? '✓' : item.status === 'in_progress' ? '▶' : '○';
      const el = node('li', 'todo-item todo-' + (item.status || 'pending'));
      el.setAttribute('aria-label', (item.status === 'completed' ? 'Completed' : item.status === 'in_progress' ? 'In progress' : 'Pending') + ': ' + item.text);
      const icon = node('span', '', mark); icon.setAttribute('aria-hidden', 'true');
      el.append(icon, node('span', '', item.text));
      return el;
    }));
  }

  function renderWorktreeBar(wt) {
    const bar = get('worktree-bar');
    if (!bar) return;
    if (!wt) {
      bar.hidden = true;
      return;
    }
    bar.hidden = false;
    const files = Array.isArray(wt.changedFiles) ? wt.changedFiles.length : 0;
    get('worktree-summary').textContent = 'Isolated worktree ' + wt.branch + ' · ' + files + ' changed file' + (files === 1 ? '' : 's');
    get('worktree-summary').title = wt.diffStat || (wt.changedFiles || []).join('\n');
  }

  function renderCodingModes() {
    if (!saved.folder) worktreeMode = false;
    const mode = get('task-mode');
    mode.hidden = imageMode;
    mode.value = planMode ? 'plan' : worktreeMode ? 'worktree' : 'work';
    mode.querySelector('[value="worktree"]').disabled = !saved.folder;
    mode.title = planMode ? 'Plan only: inspect and propose changes without editing files.'
      : worktreeMode ? 'Isolated worktree: make edits in a separate branch for review.'
        : 'Work normally: carry out the requested task with the available tools.';
  }

  /** duringRun: chat navigation (open, new, delete) that is allowed while Gemma works in another chat. */
  async function updateWorkspace(action, resetChat = false, { duringRun = false, force = false } = {}) {
    if ((busy && !duringRun) || loadingPage) return;
    loadingPage = true;
    controls();
    try {
      const previous = saved;
      saved = await action();
      if (saved.id !== previous.id) { get('job-input').value = ''; refreshAgentDashboard(); }
      // The office follows the chat's folder while its tab is open.
      if (dockOpen && tab === 'office' && officeLoaded && saved.folder !== previous.folder) void api.officeShow().catch(() => {});
      if (resetChat && (saved.id !== previous.id || force)) {
        pageUrl = saved.url;
        navigation = saved.navigation;
        get('url').value = pageUrl;
        get('prompt').value = '';
        terminals.refresh();
        get('work-state').textContent = 'Ready';
        // Approval cards belong to the chat they were asked in, so they go with its messages. The running task's bubble
        // is only set aside, so its text so far comes back with its chat. An edit in progress belongs to the old chat.
        live?.article.remove();
        if (redo) { redo = null; get('chat-state').textContent = ''; }
        for (const entry of get('messages').querySelectorAll('.message, .approval')) entry.remove();
        get('pending-approvals').replaceChildren();
        get('pending-approvals').hidden = true;
        get('welcome').hidden = false;
        get('preview-content').replaceChildren();
        updateOutputEmpty(0);
        clearReceipts();
        renderTodos([]);
        for (const entry of saved.messages) message(entry.role, entry.content, {...entry,historical:true});
        for (const event of saved.events) receipt(event);
        // Back in the chat Gemma is working in: show it is still working, and any card waiting for an answer.
        if (busy && saved.id === runChat) {
          liveBubble();
          for (const event of saved.pendingApprovals ?? []) approvalCard(event);
        } else if (!busy) get('chat-state').textContent = '';
      }
      if (previous.folder !== saved.folder && previous.id === saved.id) {
        terminals.refresh(true);
      }
      if(previous.folder!==saved.folder||previous.id!==saved.id){detailTools.reset();if(tab==='git')void detailTools.refreshGit();}
      options(saved.activeSkill);
      detailTools.commands();
      renderEnvironment();
      layout();
    } catch (error) {
      get('chat-state').textContent = error.message;
    } finally {
      loadingPage = false;
      controls();
    }
  }

  function toggleTerminal(open) {
    get('terminal-panel').hidden = !open;
    advancedLayout?.terminal(open);
    panelResizer?.refresh();
    get('toggle-terminal').setAttribute('aria-pressed', open);
    if (open) { terminals.refresh(); terminals.focus(); }
  }

  function options(active, editing) {
    const selected = editing ?? get('edit-skill').value;
    const names = Object.keys(library).sort();
    get('edit-skill').replaceChildren(new Option('New skill', ''), ...names.map(name => new Option(name, name)));
    get('edit-skill').value = selected;
  }

  function receipt(event) {
    count++;
    get('count').textContent = count;
    get('no-activity').hidden = true;
    const details = node('details', 'receipt');
    const description = labels[event.name] || event.name;
    const status = event.result.ok ? ' · OK' : ' · Error';
    details.append(
      node('summary', '', description + status),
      node('pre', '', JSON.stringify({ arguments: event.args, ...event.result }, null, 2))
    );
    get('receipts').append(details);
    const recent = get('recent-receipts');
    const entry = node('li', '');
    entry.append(node('span', '', description), node('span', 'context-note', event.result.ok ? 'Done' : 'Failed'));
    recent.prepend(entry);
    if (recent.children.length > 4) recent.lastElementChild.remove();
    get('recent-activity').hidden = false;
    get('work-state').textContent = description + status;
  }

  function clearReceipts() {
    count = 0;
    get('count').textContent = '0';
    get('no-activity').hidden = false;
    get('receipts').replaceChildren();
    get('recent-receipts').replaceChildren();
    get('recent-activity').hidden = true;
  }

  function controls() {
    for (const id of ['open', 'url', 'ask']) get(id).disabled = busy || loadingPage;
    get('ask').disabled=busy||loadingPage||!!attachmentUpload;
    get('new-chat').disabled = loadingPage;
    if (elsewhere()) get('chat-state').textContent = 'Gemma is working in “' + (saved.chats.find(chat => chat.id === runChat)?.title || 'another chat') + '”. You can read this chat; sending waits until that task finishes.';
    get('back').disabled = busy || loadingPage || navigation.loading || !navigation.back;
    get('forward').disabled = busy || loadingPage || navigation.loading || !navigation.forward;
    get('reload').disabled = busy || loadingPage || navigation.loading || !pageUrl;
    for (const id of ['choose-folder', 'remove-folder', 'save-memory', 'save-settings', 'save-media', 'import-workflow', 'undo-changes', 'clear-browser', 'worktree-apply', 'worktree-discard']) {
      const el = get(id);
      if (el) el.disabled = busy || loadingPage;
    }
    syncChangeCards();
    get('attach').disabled = busy || !!attachmentUpload;
    for (const id of ['use-smart', 'use-fast', 'use-qwen']) get(id).disabled = busy || modelLoading;
    get('request-opinion').disabled = busy || modelLoading;
    if (presenceBusy && !busy) presence.finish();
    presenceBusy = busy;
    presence.activity({ source: 'task', model: saved.model, state: busy ? 'working' : 'idle' });
    terminals.controls();
    get('stop').hidden = !busy;
    renderChats();
  }

  async function navigate(url) {
    if (busy || loadingPage) return;
    loadingPage = true;
    controls();
    get('browser-error').hidden = true;
    get('work-state').textContent = 'Opening page…';
    try {
      pageUrl = await api.navigate(url);
      get('url').value = pageUrl;
      get('work-state').textContent = 'Page ready';
    } catch (error) {
      get('browser-error').textContent = error.message;
      get('browser-error').hidden = false;
      get('work-state').textContent = 'Page unavailable';
    } finally {
      loadingPage = false;
      controls();
      layout();
    }
  }

  if (dockOpen) showTab('context');
  else updateDock();
  get('model').textContent = saved.model;
  renderEnvironment();
  renderSettings();
  renderGuidance();
  renderPermissions();
  renderMcp();
  get('mcp-config').value = saved.mcpConfig;
  options(saved.activeSkill, '');
  for (const entry of saved.messages) message(entry.role, entry.content, {...entry,historical:true});
  detailTools.commands();
  for (const event of saved.events) receipt(event);
  for (const tool of saved.tools) {
    const article = node('article', 'tool');
    article.append(node('h3', '', tool.name), node('p', '', tool.description));
    get('tool-list').append(article);
  }
  // A message sent from the phone streams here too, as if typed on the PC; when it ends, the chat is redrawn from
  // what was saved. Changes made on the phone (another chat, model, Undo) redraw the PC the same way.
  let phoneRun = false;
  const redrawFromSaved = () => updateWorkspace(() => api.load(), true, { duringRun: true, force: true });
  renderPcState(saved.pcAssistant);
  api.onEvent(event => {
    if(event.type==='approval'&&event.scope==='assistant')return;
    if(event.type==='pc-assistant-state')renderPcState(event);
    if(event.type==='pc-assistant-route'){pcRouting=event.active;if(pcRouting)liveBubble().article?.querySelector('.message-role')?.replaceChildren(document.createTextNode('PC assistant \u00b7 CPU'));}

    if (event.type === 'model-activity') presence.activity(event);
    dashboard?.onEvent(event);
    if (event.type === 'phone') renderPhone(event.status);
    if (event.type === 'telemetry' || event.type === 'queue-changed') refreshAgentDashboard();
    if (event.type === 'run' && ['phone','queue'].includes(event.source)) {
      if (event.phase === 'start' && !busy) {
        phoneRun = true;
        busy = true;
        runChat = event.chatId;
        if (event.chatId === saved.id) {
          clearReceipts();
          message('user', event.prompt, { attachments: event.options.attachments, imageMode: event.options.image, imageDirect: event.options.direct, skill: event.options.skill || undefined });
          liveBubble();
        }
        get('chat-state').textContent = event.source === 'queue' ? 'Working on a queued task…' : 'Gemma is answering a message from your phone…';
        controls();
      } else if (event.phase === 'end' && phoneRun) {
        phoneRun = false;
        endLive();
        busy = false;
        runChat = null;
        get('chat-state').textContent = '';
        controls();
        void redrawFromSaved();
      }
      return;
    }
    if (event.type === 'sync' && event.source === 'phone') {
      if (!busy || phoneRun) void redrawFromSaved();
      return;
    }
    // While another chat is on screen, the running task's streamed text still goes into its (hidden) bubble, which
    // comes back with its chat; cards, receipts and the context meter wait until then.
    const away = elsewhere();
    if (away && event.type === 'approval' && !event.office) {
      get('chat-state').textContent = 'Gemma is waiting for your approval in “' + (saved.chats.find(chat => chat.id === runChat)?.title || 'another chat') + '”.';
      return;
    }
    if (away && ['context', 'image', 'index'].includes(event.type)) return;
    if (event.type === 'tool') {
      if (!away) receipt(event);
      if (!away && /^workspace_(write|edit)$/.test(event.name)) refreshChangesSoon();
      if (busy) liveBubble().status.textContent = (labels[event.name] || event.name) + (event.result.ok ? ' ✓' : ' ✗ ' + (event.result.error || '').slice(0, 120));
    }
    if (event.type === 'delta' && busy) {
      const wasNear = !away && nearBottom();
      const bubble = liveBubble();
      if (event.thinking) {
        bubble.thinking.hidden = false;
        bubble.thought.textContent += event.thinking;
        bubble.status.textContent = 'Thinking…';
      }
      if (event.content) {
        bubble.source += event.content;
        scheduleMarkdown(bubble, wasNear);
        bubble.status.textContent = 'Writing…';
      }
      stick(wasNear);
    }
    if (event.type === 'retry' && busy && live?.mark) {
      // A retried request streams again from the start, so drop what the failed attempt streamed.
      live.source = live.source.slice(0, live.mark.source);
      live.thought.textContent = live.thought.textContent.slice(0, live.mark.thought);
      scheduleMarkdown(live, nearBottom());
    }
    if (event.type === 'step' && busy) {
      const bubble = liveBubble();
      if (event.step > 0 && bubble.source && !bubble.source.endsWith('\n\n')) bubble.source += '\n\n';
      bubble.mark = { source: bubble.source.length, thought: bubble.thought.textContent.length };
      bubble.thinking.querySelector('summary').textContent = 'Thinking · step ' + (event.step + 1) + ' of ' + event.maxSteps;
    }
    if (event.type === 'model-pull') setupProgress(event);
    if (event.type === 'setup-progress') setupJobProgress(event);
    if (event.type === 'tts-progress') renderTtsProgress(event);
    if (event.type === 'ollama') void checkSetup();
    if (event.type === 'office-show') showOffice();
    if (event.type === 'office-badge') {
      const badge = get('office-badge');
      badge.hidden = !event.count;
      badge.textContent = event.count > 9 ? '9+' : String(event.count);
      get('toggle-office').title = event.count ? 'Agent Office needs you:\n' + event.items.slice(0, 8).map(item => '• ' + item.text).join('\n') : 'Agent Office';
      get('toggle-office').setAttribute('aria-label', event.count ? 'Agent Office, ' + event.count + ' waiting for you' : 'Agent Office');
    }
    if (event.type === 'addon-note') {
      get('wallet-addon-note').textContent = event.note;
      if (tab === 'wallet') get('work-state').textContent = event.note;
    }
    if (event.type === 'wallet-state') {
      walletLoaded = Boolean(event.loaded);
      walletReady = Boolean(event.ready);
      get('wallet-empty-text').textContent = walletReady ? 'Loading the Agent Wallet…' : 'The Agent Wallet is not running. Start it again, or check Settings, Add-ons.';
      syncAppIndicators();
      layout();
    }
    if (event.type === 'wallet-dapp-request') walletOwnerCard(event.card);
    if (event.type === 'wallet-dapp-closed') {
      walletOwnerCards.get(event.requestId)?.remove(); walletOwnerCards.delete(event.requestId);
      get('wallet-dapp-requests').hidden = walletOwnerCards.size === 0; layout();
    }
    if (event.type === 'office-state') {
      officeLoaded = Boolean(event.loaded);
      if (event.error) {
        officeMessage('Agent Office is not answering', event.error + '. Start it again, or check that nothing else uses port 4317.');
        get('office-tab-state').textContent = 'Not answering';
      }
      syncAppIndicators();
      layout();
    }
    if (event.type === 'skills') {
      library = event.skills;
      saved.bundledSkills = event.bundledSkills;
      saved.skillOrigins = event.skillOrigins;
      options();
    }
    if (event.type === 'office-result') {
      if (event.chatId === saved.id) message('assistant', event.content);
      else get('chat-state').textContent = 'Agent Office finished a task for “' + event.title + '”. Open that chat to see the report.';
    }
    if (event.type === 'approval') approvalCard(event);
    if (event.type === 'approval-closed') {closeApproval(event.id);if(event.command&&event.chatId===saved.id){saved.commandHistory=[...(saved.commandHistory||[]).filter(c=>c.id!==event.command.id),event.command].slice(-200);detailTools.commands();}}
    if (event.type === 'mcp') {
      computerUse.connectionsChanged();
      renderMcp(event.servers);
      if (!get('office-card').closest('[data-settings-pane]').hidden) {
        void api.officeStatus().then(renderOffice).catch(() => {});
        void api.funesStatus?.().then(renderFunes).catch(() => {});
      }
      if (!get('wallet-card').closest('[data-settings-pane]').hidden) void api.walletStatus().then(renderWallet).catch(() => {});
    }
    if (event.type === 'funes-progress' && get('funes-status')) {
      get('funes-status').textContent = event.message || 'Installing Funes…';
    }
    if (event.type === 'computer-control') computerUse.controlChanged(event.phase);
    if (event.type === 'status' && busy && event.scope !== 'office') liveBubble().status.textContent = event.text;
    if (event.type === 'todos' && busy && !elsewhere()) renderTodos(event.items);
    if (event.type === 'worktree' && !elsewhere()) renderWorktreeBar(event.worktree);
    if (event.type === 'index' && busy) liveBubble().status.textContent = 'Indexing workspace for semantic search… ' + event.done + ' / ' + event.total;
    if (event.type === 'context') renderContext(event.context);
    if (event.type === 'runtime') renderRuntime(event.state);
    if (event.type === 'image' && busy && event.chatId === saved.id) {
      const wasNear = nearBottom();
      const bubble = liveBubble();
      bubble.images ??= bubble.article.insertBefore(node('div', 'live-images'), bubble.status);
      bubble.images.append(imageGallery(event.chatId, [event]));
      stick(wasNear);
    }
    if (event.type === 'terminal') terminals.event(event);
    if (event.type === 'address-pointer') {
      get('address-pointer').animate([
        { opacity: 0, transform: 'translate(26px, 14px) scale(.9)' },
        { opacity: 1, transform: 'translate(0, 0) scale(1)', offset: .36 },
        { opacity: 1, transform: 'translate(0, 0) scale(1.35)', offset: .64 },
        { opacity: 0, transform: 'translate(0, 0) scale(1)' }
      ], { duration: 650, easing: 'ease-out' });
    }
      if (event.type === 'browser-extensions') {
        renderBrowserExtensions(event.extensions || []);
      }
      if (event.type === 'page') {
      navigation = event;
      if (event.url !== pageUrl) {
        pageUrl = event.url;
        get('url').value = pageUrl;
      }
      renderBrowserTabs(event);
      if (/^https?:/i.test(pageUrl)) browserOpen = true;
      else if (!pageUrl && !(dockOpen && tab === 'browser') && !(event.tabs?.length > 1)) browserOpen = false;
      syncAppIndicators();
      controls();
      layout();
    }
  });
  controls();
  for (const action of ['back', 'forward', 'reload']) {
    get(action).addEventListener('click', async () => {
      get('browser-error').hidden = true;
      try {
        navigation = await api.history(action);
        controls();
      } catch (error) {
        get('browser-error').textContent = error.message;
        get('browser-error').hidden = false;
      }
    });
  }
  panelResizer=initializePanelResize({api,preferences:saved.panelPreferences,active:()=>tab,onResize:layout});
  advancedLayout=initializeAdvancedLayout({select:showTab,current:()=>({tab,dockOpen}),onChange:layout,control:(panel,action)=>api.panelControl(panel,action)});
  // Any app can open a modal while native views are visible in another dock region.
  new MutationObserver(changes=>{
    if(changes.some(change=>change.attributeName==='open'||[...change.addedNodes,...change.removedNodes].some(node=>node.nodeType===1&&(node.matches('dialog')||node.querySelector('dialog')))))layout();
  }).observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['open']});
  const observer = new ResizeObserver(layout);
  observer.observe(get('office-surface'));observer.observe(get('wallet-surface'));
  observer.observe(get('web-surface'));
  // The open panel's header is exactly as tall as the chat's header beside it, whatever the chat shows under its
  // title (the folder, a status line), so the two dividers meet in one straight line.
  const chatHeading = document.querySelector('.chat-heading');
  new ResizeObserver(() => {
    const height = chatHeading.offsetHeight;
    const main = document.querySelector('main');
    if (height) main.style.setProperty('--chat-heading-height', height + 'px');
    else main.style.removeProperty('--chat-heading-height');
    layout();
  }).observe(chatHeading);
  window.addEventListener('resize', layout);
  for (const button of document.querySelectorAll('[data-tab]')) {
    button.addEventListener('click', () => showTab(button.dataset.tab));
  }
  get('address-form').addEventListener('submit', event => {
    event.preventDefault();
    void navigate(get('url').value.trim());
  });

  // ── Browser Tabs, Highlighting, Visual Annotator, and Chrome Extensions ──
  let annotActive = false;
  let annotTool = 'box';
  let annotColor = '#ef4444';
  let annotStatusTimer = null;

  function showBrowserAnnotStatus(text) {
    const el = get('browser-annot-status');
    if (!el) return;
    clearTimeout(annotStatusTimer);
    if (!text) { el.hidden = true; el.textContent = ''; layout(); return; }
    el.textContent = text;
    el.hidden = false;
    layout();
    annotStatusTimer = setTimeout(() => { el.hidden = true; el.textContent = ''; layout(); }, 4500);
  }

  function renderBrowserTabs(nav) {
    const host = get('browser-tabs');
    if (!host) return;
    const list = Array.isArray(nav?.tabs) && nav.tabs.length
      ? nav.tabs
      : [{ id: 'tab-1', title: pageUrl ? (nav?.title || pageUrl) : 'New tab', url: pageUrl || '', active: true, annotationCount: 0 }];
    host.replaceChildren(...list.map(item => {
      const wrap = node('div', 'browser-tab' + (item.active ? ' is-active' : ''));
      const btn = node('button', 'browser-tab-btn', item.title || 'New tab');
      btn.type = 'button';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', String(Boolean(item.active)));
      btn.title = item.url || item.title || 'New tab';
      btn.addEventListener('click', async () => {
        if (item.active) return;
        try {
          const next = await api.browserSwitchTab(item.id);
          navigation = next;
          pageUrl = next.url || '';
          get('url').value = pageUrl;
          renderBrowserTabs(next);
          controls();
          layout();
        } catch (error) { showBrowserAnnotStatus(cleanError(error)); }
      });
      wrap.addEventListener('auxclick', e => {
        if (e.button === 1) { e.preventDefault(); void closeBrowserTab(item.id); }
      });
      wrap.append(btn);
      if (item.annotationCount > 0) {
        const badge = node('span', 'browser-tab-badge', String(item.annotationCount));
        badge.title = `${item.annotationCount} highlight(s)/annotation(s)`;
        wrap.append(badge);
      }
      const closeBtn = node('button', 'browser-tab-close', '×');
      closeBtn.type = 'button';
      closeBtn.title = 'Close tab';
      closeBtn.setAttribute('aria-label', 'Close ' + (item.title || 'tab'));
      closeBtn.addEventListener('click', e => { e.stopPropagation(); void closeBrowserTab(item.id); });
      wrap.append(closeBtn);
      return wrap;
    }));
  }

  async function closeBrowserTab(tabId) {
    try {
      const next = await api.browserCloseTab(tabId);
      navigation = next;
      pageUrl = next.url || '';
      get('url').value = pageUrl;
      renderBrowserTabs(next);
      controls();
      layout();
    } catch (error) { showBrowserAnnotStatus(cleanError(error)); }
  }

  async function syncAnnotateMode(nextActive = annotActive) {
    annotActive = Boolean(nextActive);
    const bar = get('browser-annot-bar');
    const toggleBtn = get('browser-annotate-btn');
    if (bar) bar.hidden = !annotActive;
    if (toggleBtn) toggleBtn.setAttribute('aria-pressed', String(annotActive));
    layout();
    if (!pageUrl) return;
    try {
      await api.browserAnnotateMode({
        active: annotActive,
        tool: annotTool,
        color: annotColor,
        note: get('browser-annot-note')?.value || ''
      });
    } catch (error) { showBrowserAnnotStatus(cleanError(error)); }
  }

  async function sendAnnotatedBrowserToChat() {
    if (!pageUrl) { showBrowserAnnotStatus('Open a web page first.'); return; }
    try {
      if (annotActive) await syncAnnotateMode(false);
      showBrowserAnnotStatus('Capturing annotated page for chat…');
      const snap = await api.browserCaptureAnnotated();
      const raw = atob(snap.imageBase64);
      const bytes = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
      const file = new File([bytes], 'annotated-page.png', { type: 'image/png' });
      await addAttachments([file]);
      const box = get('prompt');
      const header = `Looking at ${snap.title ? `"${snap.title}" (${snap.url})` : snap.url}` +
        (snap.summary ? `\n\nMy highlights & annotations:\n${snap.summary}` : '') +
        '\n\n';
      box.value = box.value.trim() ? header + box.value : header;
      box.focus();
      showBrowserAnnotStatus('Attached annotated screenshot & notes to chat.');
    } catch (error) {
      showBrowserAnnotStatus(cleanError(error));
    }
  }

  get('browser-new-tab')?.addEventListener('click', async () => {
    try {
      const next = await api.browserNewTab('');
      navigation = next;
      pageUrl = next.url || '';
      get('url').value = pageUrl;
      renderBrowserTabs(next);
      controls();
      layout();
      get('url').focus();
    } catch (error) { showBrowserAnnotStatus(cleanError(error)); }
  });

  get('browser-highlight-btn')?.addEventListener('click', async () => {
    if (!pageUrl) { showBrowserAnnotStatus('Open a page and select text to highlight.'); return; }
    try {
      const res = await api.browserHighlightSelection({
        color: annotColor === '#ef4444' ? '#fde047' : annotColor,
        note: get('browser-annot-note')?.value.trim() || ''
      });
      if (res?.error) showBrowserAnnotStatus(res.error);
      else showBrowserAnnotStatus(`Highlighted text for AI (${res.count} mark${res.count === 1 ? '' : 's'} on page).`);
    } catch (error) { showBrowserAnnotStatus(cleanError(error)); }
  });

  get('browser-annotate-btn')?.addEventListener('click', () => {
    if (!pageUrl && !annotActive) { showBrowserAnnotStatus('Open a web page first to annotate it.'); return; }
    void syncAnnotateMode(!annotActive);
  });
  get('browser-annot-done')?.addEventListener('click', () => { void syncAnnotateMode(false); });
  get('browser-ask-ai-btn')?.addEventListener('click', () => { void sendAnnotatedBrowserToChat(); });
  get('browser-annot-ask')?.addEventListener('click', () => { void sendAnnotatedBrowserToChat(); });
  get('browser-annot-undo')?.addEventListener('click', async () => {
    try {
      const res = await api.browserAnnotateUndo();
      showBrowserAnnotStatus(`Undid last mark (${res.count} remaining).`);
    } catch (error) { showBrowserAnnotStatus(cleanError(error)); }
  });
  get('browser-annot-clear')?.addEventListener('click', async () => {
    try {
      await api.browserAnnotateClear();
      showBrowserAnnotStatus('Cleared page highlights and annotations.');
    } catch (error) { showBrowserAnnotStatus(cleanError(error)); }
  });
  for (const btn of document.querySelectorAll('[data-annot-tool]')) {
    btn.addEventListener('click', () => {
      annotTool = btn.dataset.annotTool;
      for (const other of document.querySelectorAll('[data-annot-tool]')) {
        other.setAttribute('aria-pressed', String(other === btn));
      }
      if (annotActive) void syncAnnotateMode(true);
    });
  }
  for (const sw of document.querySelectorAll('[data-annot-color]')) {
    sw.addEventListener('click', () => {
      annotColor = sw.dataset.annotColor;
      for (const other of document.querySelectorAll('[data-annot-color]')) {
        other.setAttribute('aria-pressed', String(other === sw));
      }
      if (annotActive) void syncAnnotateMode(true);
    });
  }
  get('browser-annot-note')?.addEventListener('input', () => {
    if (annotActive) void syncAnnotateMode(true);
  });
  get('browser-ext-manage')?.addEventListener('click', () => openSettingsAt('browser-data'));

  function renderBrowserExtensions(list) {
    const extensions = Array.isArray(list) ? list : [];
    const toolbar = get('browser-ext-bar');
    if (toolbar) {
      toolbar.replaceChildren(...extensions.filter(e => e.enabled && e.loaded && e.popupPath).map(ext => {
        const btn = node('button', 'subtle browser-ext-btn');
        btn.type = 'button';
        btn.title = `${ext.name} (${ext.version})`;
        btn.setAttribute('aria-label', ext.name);
        if (ext.iconDataUrl) {
          const img = document.createElement('img');
          img.src = ext.iconDataUrl;
          img.alt = '';
          btn.append(img);
        } else {
          btn.textContent = ext.name.slice(0, 1).toUpperCase();
        }
        btn.addEventListener('click', () => {
          const r = btn.getBoundingClientRect();
          void api.browserExtPopup(ext.id, { x: Math.round(r.right), y: Math.round(r.bottom) }).catch(err => showBrowserAnnotStatus(cleanError(err)));
        });
        return btn;
      }));
    }
    const badge = get('browser-ext-count');
    if (badge) badge.textContent = `${extensions.length} installed`;
    const listEl = get('browser-ext-list');
    if (!listEl) return;
    if (!extensions.length) {
      listEl.replaceChildren(node('p', 'empty-small', 'No Chrome extensions loaded yet.'));
      return;
    }
    listEl.replaceChildren(...extensions.map(ext => {
      const row = node('div', 'browser-ext-row');
      if (ext.iconDataUrl) {
        const img = document.createElement('img');
        img.className = 'browser-ext-icon';
        img.src = ext.iconDataUrl;
        img.alt = '';
        row.append(img);
      }
      const info = node('div', 'browser-ext-info');
      info.append(node('strong', '', `${ext.name} · v${ext.version}`));
      const detail = ext.error ? `Error: ${ext.error}`
        : ext.loaded ? `Loaded (${ext.source})`
        : ext.enabled ? 'Pending load' : 'Disabled';
      info.append(node('p', '', (ext.description ? ext.description + ' · ' : '') + detail));
      const actions = node('div', 'browser-ext-actions');
      if (ext.loaded && ext.popupPath) {
        const pop = node('button', 'subtle small', 'Popup');
        pop.type = 'button';
        pop.addEventListener('click', () => void api.browserExtPopup(ext.id).catch(err => { get('browser-ext-status').textContent = cleanError(err); }));
        actions.append(pop);
      }
      const toggle = node('button', 'subtle small', ext.enabled ? 'Disable' : 'Enable');
      toggle.type = 'button';
      toggle.addEventListener('click', async () => {
        toggle.disabled = true;
        try { renderBrowserExtensions(await api.browserExtToggle(ext.id, !ext.enabled)); }
        catch (err) { get('browser-ext-status').textContent = cleanError(err); }
        finally { toggle.disabled = false; }
      });
      const remove = node('button', 'subtle small', 'Remove');
      remove.type = 'button';
      remove.addEventListener('click', async () => {
        remove.disabled = true;
        try { renderBrowserExtensions(await api.browserExtRemove(ext.id)); get('browser-ext-status').textContent = `Removed ${ext.name}.`; }
        catch (err) { get('browser-ext-status').textContent = cleanError(err); }
      });
      actions.append(toggle, remove);
      row.append(info, actions);
      return row;
    }));
  }

  get('browser-ext-load-folder')?.addEventListener('click', async () => {
    get('browser-ext-status').textContent = 'Loading extension…';
    try {
      const list = await api.browserExtInstallFolder();
      renderBrowserExtensions(list);
      get('browser-ext-status').textContent = 'Extension list updated.';
    } catch (error) { get('browser-ext-status').textContent = cleanError(error); }
  });
  get('browser-ext-load-archive')?.addEventListener('click', async () => {
    get('browser-ext-status').textContent = 'Unpacking and loading archive…';
    try {
      const list = await api.browserExtInstallArchive();
      renderBrowserExtensions(list);
      get('browser-ext-status').textContent = 'Extension installed.';
    } catch (error) { get('browser-ext-status').textContent = cleanError(error); }
  });
  get('browser-ext-scan')?.addEventListener('click', async () => {
    const box = get('browser-ext-discovered');
    get('browser-ext-status').textContent = 'Scanning installed Chrome, Brave, and Edge extensions…';
    try {
      const found = await api.browserExtDiscover();
      if (!found.length) {
        box.hidden = true;
        get('browser-ext-status').textContent = 'No extensions found in Chrome, Brave, or Edge default profiles.';
        return;
      }
      get('browser-ext-status').textContent = `Found ${found.length} extension${found.length === 1 ? '' : 's'} — click Import to copy into Nebula.`;
      box.hidden = false;
      box.replaceChildren(...found.map(ext => {
        const row = node('div', 'browser-ext-row');
        if (ext.iconDataUrl) {
          const img = document.createElement('img');
          img.className = 'browser-ext-icon';
          img.src = ext.iconDataUrl;
          img.alt = '';
          row.append(img);
        }
        const info = node('div', 'browser-ext-info');
        info.append(node('strong', '', `${ext.name} · v${ext.version}`), node('p', '', `From ${ext.browser}${ext.description ? ' · ' + ext.description : ''}`));
        const imp = node('button', 'primary small', 'Import');
        imp.type = 'button';
        imp.addEventListener('click', async () => {
          imp.disabled = true;
          imp.textContent = 'Importing…';
          try {
            const list = await api.browserExtImportDir(ext.dir, ext.browser.toLowerCase());
            renderBrowserExtensions(list);
            imp.textContent = 'Imported';
            get('browser-ext-status').textContent = `Imported ${ext.name}.`;
          } catch (err) {
            imp.disabled = false;
            imp.textContent = 'Import';
            get('browser-ext-status').textContent = cleanError(err);
          }
        });
        row.append(info, imp);
        return row;
      }));
    } catch (error) { get('browser-ext-status').textContent = cleanError(error); }
  });

  renderBrowserTabs(navigation);
  renderBrowserExtensions(saved.browserExtensions || []);
  get('edit-skill').addEventListener('change', event => {
    const name = event.target.value;
    get('skill-name').value = name;
    get('skill-body').value = library[name] || '';
    const origin = { claude: 'your Claude skills folder', codex: 'your Codex skills folder', app: 'Nebula' }[saved.skillOrigins?.[name]];
    get('skill-status').textContent = saved.bundledSkills.includes(name)
      ? 'From ' + (origin ?? 'Nebula') + '. Save a copy under a new name to edit it here.' : '';
  });
  get('save-skill').addEventListener('click', async () => {
    const name = get('skill-name').value.trim();
    const status = get('skill-status');
    try {
      library = await api.saveSkill(name, get('skill-body').value);
      options(undefined, name);
      status.textContent = 'Saved. Select it in chat to use it.';
    } catch (error) {
      status.textContent = error.message;
    }
  });
  get('messages').addEventListener('click', event => {
    const link = event.target.closest('.markdown-copy a[href]');
    if (!link) return;
    event.preventDefault();
    const target=link.getAttribute('href');
    if(pdfDocumentLink(target)){showTab('pdf');void api.pdfOpenLink({target,chatId:saved.id}).then(()=>pdf.refresh()).catch(e=>{get('chat-state').textContent=e.message;});return;}
    if(photoshootDocumentLink(target)){showTab('photoshoot');void photoshootReady.then(()=>api.photoshootOpenLink({target,chatId:saved.id})).catch(e=>{get('chat-state').textContent=e.message;});return;}
    if(markdownDocumentLink(target)){void margin.openLink(target);return;}
    if (busy || loadingPage) return;
    showTab('browser');
    void navigate(link.href);
  });
  get('new-chat').addEventListener('click', () => updateWorkspace(api.newChat, true, { duringRun: true }));
  get('chat-filter').addEventListener('input', renderChats);
  get('choose-folder').addEventListener('click', () => updateWorkspace(api.chooseFolder));
  get('remove-folder').addEventListener('click', () => updateWorkspace(api.clearFolder));
  function toggleUtility(view) {
    if (dockOpen && tab === view) {
      dockOpen = false;
      updateDock();
    } else {
      showTab(view);
    }
  }
  const settingsDialog = get('settings-dialog');
  function showSettings(section) {
    for (const button of settingsDialog.querySelectorAll('[data-settings-tab]')) {
      const selected = button.dataset.settingsTab === section;
      button.setAttribute('aria-pressed', selected);
    }
    for (const panel of settingsDialog.querySelectorAll('[data-settings-pane]')) {
      panel.hidden = panel.dataset.settingsPane !== section;
    }
    settingsDialog.querySelector('.settings-content').scrollTop = 0;
    if (section === 'connections') {
      void api.officeStatus().then(renderOffice).catch(() => {});
      void api.funesStatus?.().then(renderFunes).catch(() => {});
    }
    if (section === 'browser-data') {
      void api.browserExtList?.().then(renderBrowserExtensions).catch(() => {});
    }
    if (section === 'programs') { void loadSetup(); void refreshModelOptions(); }
    if (section === 'programs') {
      const pane=document.querySelector('[data-settings-pane="'+section+'"]');
      if (pane) pane.prepend(get('setup-job'));
    }
    if (section === 'updates') void updatesUi.refresh();
    if (section === 'phone') void api.phoneStatus().then(renderPhone).catch(() => {});
    if (section === 'addons') { get('wallet-confirm').hidden = true;void nebulaAppsUi.refresh(); void api.walletStatus().then(renderWallet).catch(() => {}); }
  }
  // Settings → Phone: turn phone access on, pair a phone with a QR code, and remove paired phones.
  let phoneQrTimer = null;
  function renderPhone(status) {
    if (!status) return;
    get('phone-enabled').checked = status.enabled;
    get('phone-awake').checked = status.keepAwake;
    get('phone-pair').disabled = !status.running;
    get('phone-state').textContent = !status.enabled ? 'Phone access is off.'
      : status.problem ? status.problem
      : status.running ? 'On. Your phone reaches this PC at ' + status.address + ' (Tailscale).' : 'Starting…';
    if (!status.pairing) hidePhoneQr();
    const list = get('phone-devices');
    list.replaceChildren();
    if (!status.devices.length) list.append(node('p', 'context-note', 'No phones paired yet.'));
    for (const device of status.devices) {
      const row = node('div', 'phone-device');
      const seen = device.online ? 'Connected now' : device.lastSeen ? 'Last used ' + new Date(device.lastSeen).toLocaleString() : 'Paired';
      row.append(node('strong', '', device.name), node('span', 'context-note', seen));
      const remove = node('button', 'subtle', 'Remove');
      remove.type = 'button';
      remove.addEventListener('click', async () => {
        if (!confirm('Remove “' + device.name + '”? It will need a new QR code to connect again.')) return;
        renderPhone(await api.phoneRemove(device.id));
      });
      row.append(remove);
      list.append(row);
    }
  }
  function hidePhoneQr() {
    clearInterval(phoneQrTimer);
    get('phone-qr').hidden = true;
    get('phone-qr-image').replaceChildren();
  }
  get('phone-enabled').addEventListener('change', async event => {
    get('phone-state').textContent = event.target.checked ? 'Starting…' : 'Turning off…';
    try { renderPhone(await api.phoneEnable(event.target.checked)); } catch (error) { get('phone-state').textContent = error.message; }
  });
  get('phone-awake').addEventListener('change', async event => renderPhone(await api.phoneKeepAwake(event.target.checked)));
  get('phone-tailscale').addEventListener('click', () => void api.openTailscale());
  get('phone-pair-cancel').addEventListener('click', async () => { hidePhoneQr(); renderPhone(await api.phonePairCancel()); });
  get('phone-pair').addEventListener('click', async () => {
    try {
      const pairing = await api.phonePair();
      // The QR is SVG made on the PC from the pairing link; it is parsed as an image, so nothing in it can run.
      const image = new Image();
      image.alt = 'Pairing QR code';
      image.src = 'data:image/svg+xml;base64,' + btoa(pairing.qr);
      get('phone-qr-image').replaceChildren(image);
      get('phone-qr').hidden = false;
      clearInterval(phoneQrTimer);
      const tick = () => {
        const left = Math.max(0, Math.round((pairing.expires - Date.now()) / 1000));
        get('phone-qr-expires').textContent = left ? 'in ' + Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0') : 'now';
        if (!left) hidePhoneQr();
      };
      tick();
      phoneQrTimer = setInterval(tick, 1000);
    } catch (error) { get('phone-state').textContent = error.message; }
  });
  for (const button of settingsDialog.querySelectorAll('[data-settings-tab]')) {
    button.addEventListener('click', () => showSettings(button.dataset.settingsTab));
  }
  const openSettingsDialog = () => {
    showSettings('appearance');
    settingsDialog.showModal();
    layout();
    settingsDialog.querySelector('[data-settings-tab="appearance"]').focus();
  };
  get('open-settings').removeEventListener('click', queueOpenSettings);
  get('open-settings').addEventListener('click', openSettingsDialog);
  if (openSettingsQueued) { openSettingsQueued = false; openSettingsDialog(); }
  settingsDialog.addEventListener('close', updateDock);
  settingsDialog.addEventListener('click', event => {
    if (event.target !== settingsDialog) return;
    const rect = settingsDialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right ||
        event.clientY < rect.top || event.clientY > rect.bottom) settingsDialog.close();
  });
  get('toggle-browser').addEventListener('click', () => toggleUtility('browser'));
  get('toggle-computer-use').addEventListener('click', () => toggleUtility('computer-use'));
  get('toggle-code').addEventListener('click', () => {
    if (dockOpen && tab === 'code') { dockOpen = false; updateDock(); }
    else { showTab('code'); void codeExplorer.open(); }
  });
  get('toggle-dashboard').addEventListener('click', () => toggleUtility('dashboard'));
  /** Open the Dashboard at a view: overview, models (library and downloads) or model-settings. */
  function openDashboard(view) {
    if (settingsDialog.open) settingsDialog.close();
    showTab('dashboard');
    if (view && view !== dashboard.view()) dashboard.show(view);
  }
  for (const link of settingsDialog.querySelectorAll('[data-open-dashboard]')) link.addEventListener('click', () => openDashboard(link.dataset.openDashboard));
  // The model library and model settings used to be Settings → Models. Show them, with downloads and fit estimates fresh.
  let modelsShownAt = 0;
  function dashboardView(view, force = false) {
    if (view !== 'models' && view !== 'model-settings') return;
    get(view === 'models' ? 'dash-models' : 'dash-model-settings').prepend(get('setup-job'));
    renderTokenFits();
    if (!force && Date.now() - modelsShownAt < 15000) return;
    modelsShownAt = Date.now();
    void loadSetup();
    void refreshModelOptions();
    if (!setupInfo && !saved.hardware) void api.setupState().then(info => { setupInfo = info; renderTokenFits(); }).catch(() => {});
  }

  // Agent Office tab: starts the office if needed, connects Gemma to it, and shows the office's own page.
  function officeMessage(title, text, { start = true, pick = false } = {}) {
    get('office-empty-title').textContent = title;
    get('office-empty-text').textContent = text;
    get('office-start').hidden = !start;
    get('office-pick').hidden = !pick;
  }
  async function openOffice() {
    if (officeLoaded) return;
    officeOpening ??= (async () => {
      officeMessage('Starting Agent Office…', 'This takes a few seconds the first time.', { start: false });
      get('office-tab-state').textContent = 'Starting…';
      try {
        const result = await api.officeShow();
        if (result.initial) applyOfficeConnector(result.initial);
        if (result.missing) {
          officeMessage('Agent Office was not found', 'Choose the agent-office folder if you have it somewhere else.', { start: false, pick: true });
          get('office-tab-state').textContent = 'Not found';
        } else if (!result.ok) {
          officeMessage('Agent Office did not start', result.error, { start: true });
          get('office-tab-state').textContent = 'Stopped';
        } else {
          get('office-tab-state').textContent = (result.status?.bundled ? 'Running (built-in copy)' : 'Running') + (result.connected ? ' · Gemma connected' : '');
        }
      } catch (error) {
        officeMessage('Agent Office did not start', cleanError(error), { start: true });
        get('office-tab-state').textContent = 'Stopped';
      }
    })().finally(() => { officeOpening = null; });
    return officeOpening;
  }
  function showOffice() {
    showTab('office');
    void openOffice();
  }
  // Settings → Add-ons → Agent Wallet, and its tab.
  function renderWallet(status) {
    if (!status) return;
    get('toggle-wallet').hidden = !status.installed;
    if (!status.installed && tab === 'wallet') { dockOpen = false; updateDock(); }
    const chip = get('wallet-chip');
    const state = status.problem ? ['needs reinstall', 'chip-error'] : !status.installed ? ['not installed', 'chip-disconnected']
      : status.connected ? ['running', 'chip-connected'] : ['installed, not running', 'chip-disconnected'];
    chip.textContent = state[0];
    chip.className = 'chip ' + state[1];
    get('wallet-detail').textContent = status.problem ? status.problem
      : !status.keyPinned ? 'This version of Nebula has no Agent Wallet signing key yet, so it cannot install the add-on.'
      : status.installed ? 'Version ' + status.version + (status.connectorError && !status.connected ? ' · ' + status.connectorError : '')
      : 'Choose the signed release folder. Nebula checks its signature before installing.';
    get('wallet-install').textContent = status.installed ? 'Update from folder…' : 'Install from folder…';
    get('wallet-install-file').disabled = !status.keyPinned;
    get('wallet-install').disabled = !status.keyPinned;
    get('wallet-open').hidden = !status.installed;
    get('wallet-uninstall').hidden = !status.installed && !status.problem;
  }
  async function walletAction(button, run, busyText) {
    const status = get('wallet-status-text');
    button.disabled = true;
    status.textContent = busyText;
    try {
      const result = await run();
      if (result?.initial) applyOfficeConnector(result.initial);
      if (result?.note) get('wallet-addon-note').textContent = result.note;
      if (result?.needsConfirmation) {
        get('wallet-confirm-text').textContent = result.reason;
        get('wallet-confirm-check').checked = false;
        get('wallet-delete').disabled = true;
        get('wallet-confirm').hidden = false;
        status.textContent = '';
      } else {
        get('wallet-confirm').hidden = true;
        status.textContent = result?.removed ? (result.dataKept ? 'Uninstalled. The wallet\'s files were kept.' : 'Uninstalled.') : result?.wallet?.installed ? 'Installed version ' + result.wallet.version + '.' : '';
      }
      renderWallet(result?.wallet ?? await api.walletStatus());
    } catch (error) { status.textContent = cleanError(error); }
    finally { button.disabled = false; }
  }
  function showWallet() {
    showTab('wallet');
    void api.walletShow().then(result => { if (!result?.ok) get('wallet-empty-text').textContent = 'The Agent Wallet add-on is not installed. Add it in Settings, Add-ons.'; })
      .catch(error => { get('wallet-empty-text').textContent = cleanError(error); });
  }
  get('toggle-wallet').addEventListener('click', () => {
    if (dockOpen && tab === 'wallet') { dockOpen = false; updateDock(); }
    else showWallet();
  });
  get('wallet-refresh').addEventListener('click', () => {
    const button = get('wallet-refresh');
    button.disabled = true;
    get('work-state').textContent = 'Refreshing the Agent Wallet…';
    void api.walletRefresh().then(result => { get('work-state').textContent = result?.note || 'Refreshed.'; })
      .catch(error => { get('work-state').textContent = cleanError(error); })
      .finally(() => { button.disabled = false; });
  });
  get('wallet-retry').addEventListener('click', () => { get('wallet-empty-text').textContent = 'Starting the Agent Wallet…'; void api.walletReload().catch(error => { get('wallet-empty-text').textContent = cleanError(error); }); });
  get('wallet-install').addEventListener('click', () => walletAction(get('wallet-install'), api.walletInstall, 'Checking the signature…'));
  get('wallet-install-file').addEventListener('click', () => walletAction(get('wallet-install-file'), api.walletInstallFile, 'Checking the signature…'));
  get('wallet-open-addons').addEventListener('click', () => { void api.walletOpenAddons().catch(error => { get('wallet-addon-note').textContent = cleanError(error); }); });
  get('wallet-open').addEventListener('click', () => { settingsDialog.close(); showWallet(); });
  get('wallet-uninstall').addEventListener('click', () => {
    if (!confirm('Uninstall the Agent Wallet add-on? Its tab and connection are removed. A wallet that may hold funds is never deleted without asking.')) return;
    void walletAction(get('wallet-uninstall'), () => api.walletUninstall('check'), 'Checking the wallet…');
  });
  get('wallet-confirm-check').addEventListener('change', () => { get('wallet-delete').disabled = !get('wallet-confirm-check').checked; });
  get('wallet-delete').addEventListener('click', () => walletAction(get('wallet-delete'), () => api.walletUninstall('confirmed'), 'Uninstalling…'));
  get('wallet-keep').addEventListener('click', () => walletAction(get('wallet-keep'), () => api.walletUninstall('keep-data'), 'Uninstalling…'));
  get('wallet-cancel').addEventListener('click', () => { get('wallet-confirm').hidden = true; });
  void api.walletStatus().then(renderWallet).catch(() => {});
  get('toggle-office').addEventListener('click', () => {
    if (dockOpen && tab === 'office') { dockOpen = false; updateDock(); }
    else showOffice();
  });
  get('office-start').addEventListener('click', () => void openOffice());
  get('office-pick').addEventListener('click', async () => {
    try {
      const status = await api.chooseOffice();
      if (status?.dir) void openOffice();
    } catch (error) { get('office-empty-text').textContent = cleanError(error); }
  });
  get('office-reload').addEventListener('click', async () => {
    officeLoaded = false;
    layout();
    try { await api.officeReload(); } catch (error) { officeMessage('Agent Office did not start', cleanError(error)); }
  });
  get('office-stop').addEventListener('click', async () => {
    if (!confirm('Stop Agent Office? Any agent that is working stops too.')) return;
    officeLoaded = false;
    layout();
    try {
      const result = await api.officeStop();
      officeMessage('Agent Office is stopped', result.stopped ? 'Start it again whenever you need it. Gemma also starts it when it delegates.' : 'It was not running.');
      get('office-tab-state').textContent = 'Stopped';
    } catch (error) { get('office-empty-text').textContent = cleanError(error); }
  });
  get('toggle-dock').addEventListener('click', () => {
    if(advancedLayout?.enabled()) {
      if(advancedLayout.visible('details')&&!APP_TABS.has(tab)){dockOpen=false;updateDock();}
      else showTab('context');
      return;
    }
    if (dockOpen && tab !== 'browser') {
      dockOpen = false;
      updateDock();
    } else showTab('context');
  });
  function minimizeDock() {
    dockOpen = false;
    updateDock();
  }
  let closingDock = false;
  async function closeDock() {
    if (closingDock) return;
    if (!APP_TABS.has(tab)) {
      dockOpen = false;
      updateDock();
      return;
    }
    closingDock = true;
    const closingName=tab;
    try {
      if (closingName === 'margin') {
        margin.close();
      } else if (closingName === 'pdf') {
        if (!await pdf.closeAll()) return;
        pdfOpen = false;
      } else if (closingName === 'photoshoot') {
        (photoshoot ?? await photoshootReady).close();
      } else if (closingName === 'video') {
        (video ?? await videoReady).close();
      } else if (closingName === 'word') {
        (word ?? await wordReady).close();
      } else if (closingName === 'ebooks') {
        (ebooks ?? await ebooksReady).close();
      } else if (closingName === 'sdk-app') {
        sdkApps.close();
      } else if (closingName === 'code') {
        if (!codeExplorer.close()) return;
      } else if (closingName === 'browser') {
        const result = await api.browserClose().catch(() => ({ closed: false }));
        if (result?.closed) {
          browserOpen = false;
          pageUrl = '';
          navigation = { url: '', back: false, forward: false, loading: false };
          get('url').value = '';
          controls();
        }
      } else if (closingName === 'office') {
        officeLoaded = false;
        await api.officeClose().catch(() => {});
      } else if (closingName === 'wallet') {
        walletLoaded = false;
        await api.walletClose().catch(() => {});
      }
      advancedLayout?.dismiss(closingName);
      if(tab===closingName){dockOpen = false;updateDock();}
      else {syncAppIndicators();layout();}
    } finally {
      closingDock = false;
    }
  }
  get('minimize-dock').addEventListener('click', minimizeDock);
  get('close-dock').addEventListener('click', () => void closeDock());
  get('panel-refresh').addEventListener('click', () => {
    if (tab === 'dashboard') { dashboard.refresh(); if (dashboard.view() !== 'overview') dashboardView(dashboard.view(), true); }
    else if (tab === 'code') void codeExplorer.refresh();
    else get(tab === 'browser' ? 'reload' : 'sdk-reload').click();
  });
  get('toggle-terminal').addEventListener('click', () => toggleTerminal(get('terminal-panel').hidden));
  get('close-terminal').addEventListener('click', () => toggleTerminal(false));
  get('learned-filter').addEventListener('input', showLearned);
  get('add-learned').addEventListener('submit', async event => {
    event.preventDefault();
    const text = get('learned-input').value.trim();
    if (!text) return;
    try {
      await api.memoryAdd(text);
      get('learned-input').value = '';
      get('learned-status').textContent = 'Saved';
      await renderLearned();
    } catch (error) { get('learned-status').textContent = error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); }
  });
  get('transcript-search-form')?.addEventListener('submit', event => {
    event.preventDefault();
    void searchTranscripts(get('transcript-search-input').value);
  });
  get('transcript-reindex')?.addEventListener('click', async () => {
    const btn = get('transcript-reindex');
    btn.disabled = true;
    get('transcript-status').textContent = 'Re-indexing past Nebula sessions…';
    try {
      const res = await api.transcriptReindex();
      await renderTranscriptStats();
      get('transcript-status').textContent = `Indexed ${res.stats.runs} run${res.stats.runs === 1 ? '' : 's'} (${res.stats.exchanges} exchanges).`;
      if (get('transcript-search-input').value.trim().length >= 2) {
        await searchTranscripts(get('transcript-search-input').value);
      }
    } catch (error) {
      get('transcript-status').textContent = cleanError(error);
    } finally {
      btn.disabled = false;
    }
  });
  get('save-memory').addEventListener('click', async () => {
    try {
      saved = await api.saveMemory(get('memory-text').value);
      renderEnvironment();
      get('memory-status').textContent = 'Saved';
    } catch (error) { get('memory-status').textContent = error.message; }
  });
  get('stop').addEventListener('click', () => void api.cancel());
  get('clear-browser').addEventListener('click', async () => {
    if (!confirm('Sign out of every site and clear all browser cookies, storage, and cache?')) return;
    try {
      saved = await api.clearBrowserData();
      pageUrl = saved.url;
      get('url').value = '';
      layout();
      get('browser-data-status').textContent = 'Browsing data cleared';
    } catch (error) { get('browser-data-status').textContent = error.message; }
  });
  get('undo-changes').addEventListener('click', () => void undoLastTask());
  get('save-guidance').addEventListener('click', async () => {
    try {
      saved = await api.saveGuidance(get('guidance-text').value);
      renderGuidance();
      get('guidance-status').textContent = 'Saved';
    } catch (error) { get('guidance-status').textContent = error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); }
  });
  get('export-training').addEventListener('click', async () => {
    try {
      const result = await api.exportTraining();
      if (result) get('guidance-status').textContent = 'Exported ' + result.runs + ' runs (' + result.rated + ' rated 👍) to ' + result.file;
    } catch (error) { get('guidance-status').textContent = error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); }
  });
  for (const spec of Object.values(tokenControls)) {
    get(spec.select).addEventListener('change', () => { syncTokenCustom(spec); renderTokenFits(); });
    get(spec.input).addEventListener('input', renderTokenFits);
  }
  for (const id of ['setting-model', 'setting-cpu-model']) get(id).addEventListener('input', renderTokenFits);
  for (const id of ['setting-long-context', 'setting-cpu-paging']) get(id).addEventListener('change', renderTokenFits);
  get('setting-quality').addEventListener('change', renderQualityGroupState);
  for (const kind of ['images', 'files', 'legacyFiles', 'legacyImages', 'comfy']) {
    get('output-open-' + kind).addEventListener('click', async () => {
      try { await api.openOutputFolder(kind); }
      catch (error) { get('output-folder-status').textContent = cleanError(error); }
    });
  }
  get('output-choose-files').addEventListener('click', async () => {
    try { saved = await api.chooseOutputFiles(); renderSettings(); }
    catch (error) { get('output-folder-status').textContent = cleanError(error); }
  });
  get('dual-model-profile').addEventListener('click', async () => {
    try {
      saved = await api.saveSettings({ ...(saved.settings.inferenceBackend === 'unsloth' ? {} : { model: 'gemma4:12b' }), numCtx: 65536, numGpu: 999, useFast: false, useCpuModel: false,
        ollamaLongContext: true, swarmWorkers: 0, cpuAdvisor: true, qualityMode: true, numPredict: 16384,
        qwenContext: 65536, qwenOutput: 24576, qwenReasoningEffort: 'xhigh', thinkingEffort: 'full', temperature: null,
        cpuModel: saved.settings.cpuModel, cpuContext: 8192, cpuAllowPaging: saved.settings.cpuAllowPaging });
      renderSettings();
      renderEnvironment();
      get('settings-status').textContent = 'Quality profile applied. Second opinions switch models and restore the main model.';
    } catch (error) { get('settings-status').textContent = cleanError(error); }
  });
  get('save-settings').addEventListener('click', async () => {
    try {
      for (const spec of Object.values(tokenControls)) {
        if (get(spec.select).value === 'custom' && !get(spec.input).reportValidity()) return;
      }
      saved = await api.saveSettings({
        inferenceBackend: get('setting-backend').value,
        unslothUrl: get('setting-unsloth-url').value.trim(),
        unslothAutoStart: get('setting-studio-start').checked,
        assistantModel: ollamaAssistantDraft,
        unslothAssistantModel: get('setting-unsloth-assistant').value.trim(),
        unslothEmbeddingModel: get('setting-unsloth-embedding').value.trim(),
        ...(get('setting-unsloth-key').value.trim() ? { unslothApiKey: get('setting-unsloth-key').value.trim() } : {}),
        numGpu: get('setting-placement').value === 'auto' ? null : Number(get('setting-placement').value),
        cpuAdvisor: get('setting-cpu-advisor').checked,
        qualityMode: get('setting-quality').checked, qwenContext: readTokenControl(tokenControls.qwenContext),
        qwenOutput: readTokenControl(tokenControls.qwenOutput), qwenReasoningEffort: get('setting-qwen-effort').value,
        cpuContext: readTokenControl(tokenControls.cpuContext), cpuOllamaPath: get('setting-cpu-path').value.trim(), cpuAllowPaging: get('setting-cpu-paging').checked,
        ...modelSettingsPatch(), numCtx: readTokenControl(tokenControls.smartContext), fastContext: Number(get('setting-fast-context').value),
        fastNumGpu: get('setting-fast-placement').value === 'inherit' ? null : Number(get('setting-fast-placement').value),
        keepModelsWarm: get('setting-keep-warm').checked, preloadOnStart: get('setting-preload-start').checked, compactChatContext: get('setting-compact-chat').checked,
        maxSteps: Number(get('setting-steps').value), thinkingEffort: get('setting-thinking').value, ollamaLongContext: get('setting-long-context').checked, ollamaUrl: get('setting-ollama-url').value.trim(), swarmWorkers: Number(get('setting-swarm').value)
      });
      renderSettings();
      renderEnvironment();
      get('settings-status').textContent = 'Applied';
      get('backend-status').textContent = 'Applied';
      get('setup-models-note').textContent = 'Applied';
      void checkSetup();
    } catch (error) { get('settings-status').textContent = error.message; get('setup-models-note').textContent = error.message; }
  });
  get('apply-backend').addEventListener('click', () => { get('save-settings').click(); });
  get('setting-backend').addEventListener('change', () => {
    captureModelDraft();
    showModelDraft(get('setting-backend').value);
    renderBackendControls();
    void refreshModelOptions();
    if (setupInfo) renderModelRows();
  });
  for (const id of ['setting-model','setting-fast-model','setting-cpu-model','setting-unsloth-assistant']) get(id).addEventListener('change',()=>{captureModelDraft();if(setupInfo)renderModelRows();});
  get('refresh-models').addEventListener('click', () => void refreshModelOptions());
  get('unsloth-check').addEventListener('click', async () => {
    const button = get('unsloth-check'); button.disabled = true;
    get('unsloth-status').textContent = 'Checking Unsloth…';
    try {
      const ok = await refreshModelOptions();
      if (!ok) get('unsloth-status').textContent = get('model-options-status').textContent;
    } finally { button.disabled = false; }
  });
  get('unsloth-open').addEventListener('click', async () => {
    try { await api.openUnsloth(get('setting-unsloth-url').value.trim()); } catch (error) { get('unsloth-status').textContent = cleanError(error); }
  });
  get('unsloth-download').addEventListener('click', () => void api.downloadUnsloth());
  get('unsloth-clear-key').addEventListener('click', async () => {
    try { saved = await api.saveSettings({ unslothApiKey: '' }); renderSettings(); get('unsloth-status').textContent = 'Saved key removed.'; }
    catch (error) { get('unsloth-status').textContent = cleanError(error); }
  });
  get('unsloth-export-training').addEventListener('click', async () => {
    try {
      const result = await api.exportTraining({ curated: true });
      if (result) get('unsloth-status').textContent = 'Exported ' + result.runs + ' positively rated runs to ' + result.file + '. Review the file before importing it into Unsloth.';
    } catch (error) { get('unsloth-status').textContent = cleanError(error); }
  });
  get('setting-agent-wsl').addEventListener('change', async event => {
    const input = event.target, value = input.value;
    if (value === 'full' && !confirm('Give the agent full Linux access?\n\nGemma and Qwen will run WSL commands without asking, anywhere Linux can reach, including your Windows drives under /mnt. Mistakes or instructions hidden in web pages or files could change or delete your files.')) {
      input.value = saved.settings.agentWsl || 'off';
      return;
    }
    input.disabled = true;
    try {
      saved = await api.saveSettings({ agentWsl: value });
      const msg = { off: 'Agent Linux access turned off and saved.', ask: 'Agent Linux access set to ask before each command and saved.', full: 'Agent full Linux access enabled and saved.' }[saved.settings.agentWsl];
      get('settings-status').textContent = msg;
      if (get('setting-agent-wsl-status')) get('setting-agent-wsl-status').textContent = msg;
    } catch (error) {
      const msg = cleanError(error);
      get('settings-status').textContent = msg;
      if (get('setting-agent-wsl-status')) get('setting-agent-wsl-status').textContent = msg;
    } finally {
      input.value = saved.settings.agentWsl || 'off';
      input.disabled = false;
    }
  });
  get('setting-cpu-advisor').addEventListener('change', async event => {
    const input = event.target;
    input.disabled = true;
    try {
      saved = await api.saveSettings({ cpuAdvisor: input.checked });
      get('settings-status').textContent = input.checked ? 'Second opinions enabled and saved.' : 'Second opinions disabled and saved.';
    } catch (error) {
      input.checked = saved.settings.cpuAdvisor;
      get('settings-status').textContent = cleanError(error);
    } finally { input.disabled = false; }
  });
  get('office-connect').addEventListener('click', () => officeAction(get('office-connect'), api.connectOffice, 'Connecting…'));
  get('office-open').addEventListener('click', () => officeAction(get('office-open'), api.openOffice, 'Opening…'));
  get('office-choose').addEventListener('click', () => officeAction(get('office-choose'), api.chooseOffice, 'Choosing…'));
  get('funes-install')?.addEventListener('click', () => funesAction(get('funes-install'), api.installFunes, 'Installing Funes…', r => r?.funes?.connected ? 'Installed and connected.' : 'Installed.'));
  get('funes-connect')?.addEventListener('click', () => funesAction(get('funes-connect'), api.connectFunes, 'Connecting Funes…', 'Connected.'));
  get('funes-disconnect')?.addEventListener('click', () => funesAction(get('funes-disconnect'), api.disconnectFunes, 'Disconnecting…', 'Disconnected.'));
  get('funes-index')?.addEventListener('click', () => funesAction(get('funes-index'), api.indexFunes, 'Indexing sessions…', r => r?.output || 'Indexed.'));
  get('funes-choose')?.addEventListener('click', () => funesAction(get('funes-choose'), api.chooseFunes, 'Choosing…', ''));
  get('save-mcp').addEventListener('click', async () => {
    get('mcp-status').textContent = 'Saving…';
    try {
      saved = await api.saveMcp(get('mcp-config').value);
      renderMcp();
      get('mcp-status').textContent = 'Saved';
    } catch (error) { get('mcp-status').textContent = error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); }
  });
  const resizeHandle = get('composer-resize');
  const prompt = get('prompt');
  let composerDrag;
  function resizePrompt(height = prompt.offsetHeight) {
    const style = getComputedStyle(prompt);
    const min = Math.ceil(parseFloat(style.minHeight));
    const max = Math.max(min, Math.floor(Math.min(innerHeight * .45, 360)));
    const next = Math.max(min, Math.min(max, Math.round(height)));
    const pinned = nearBottom();
    prompt.style.height = next + 'px';
    resizeHandle.setAttribute('aria-valuemin', min);
    resizeHandle.setAttribute('aria-valuemax', max);
    resizeHandle.setAttribute('aria-valuenow', next);
    stick(pinned);
  }
  resizePrompt();
  window.addEventListener('resize', () => resizePrompt());
  resizeHandle.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !event.isPrimary) return;
    composerDrag = { y: event.clientY, height: prompt.offsetHeight };
    resizeHandle.setPointerCapture(event.pointerId);
  });
  resizeHandle.addEventListener('pointermove', event => {
    if (composerDrag && resizeHandle.hasPointerCapture(event.pointerId)) {
      resizePrompt(composerDrag.height + composerDrag.y - event.clientY);
    }
  });
  resizeHandle.addEventListener('lostpointercapture', () => { composerDrag = undefined; });
  resizeHandle.addEventListener('keydown', event => {
    const increment = { ArrowUp: 16, ArrowDown: -16 }[event.key];
    if (!increment) return;
    event.preventDefault();
    resizePrompt(prompt.offsetHeight + increment);
  });
  get('prompt').addEventListener('keydown', event => {
    if (slashKey(event)) return;
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') get('composer').requestSubmit();
    if (event.key === 'Escape' && redo === 'edit') { redo = null; get('prompt').value = ''; get('chat-state').textContent = ''; }
  });
  // Reference images: picker, paste and drop. Large images are scaled to 1536 px JPEG before sending.
  // Text and code files can be attached too: Gemma gets their contents with the message.
  async function addAttachments(selected) {
    if(attachmentUpload)return;
    const chatId=saved.id;attachmentUpload=new AbortController();controls();renderAttachments();
    try{for(const file of [...selected]){
      if(attachedFiles.length+attachments.length>=8)throw Error('Attach up to 8 files.');
      const result=await uploadFile(file,{api,scope:'chat',chatId,signal:attachmentUpload.signal,onProgress:(n,total)=>{get('chat-state').textContent='Uploading '+file.name+' · '+Math.round(n/Math.max(total,1)*100)+'%';}});
      if(saved.id!==chatId)throw Error('The chat changed. Your uploaded file is available in its original chat.');
      if(/^image\/(png|jpeg|webp)$/.test(result.mime))attachments.push({...result,url:URL.createObjectURL(file)});
      else attachedFiles.push(result);
      renderAttachments();
    }get('chat-state').textContent='Files uploaded. Originals are saved on your PC.';}
    catch(error){get('chat-state').textContent=error.name==='AbortError'?'Upload cancelled.':cleanError(error);}
    finally{attachmentUpload=null;controls();renderAttachments();}
  }
  function renderAttachments() {
    const list = get('attachments');
    list.hidden = !attachments.length && !attachedFiles.length && !attachmentUpload;
    const fileEntries = attachedFiles.map((item, index) => {
      const entry = node('li', 'attachment attachment-file');
      const remove = node('button', 'icon-button', '×');
      remove.type = 'button';
      remove.setAttribute('aria-label', 'Remove ' + item.name);
      remove.addEventListener('click', () => { attachedFiles.splice(index, 1); renderAttachments(); });
      entry.append(node('span', 'attachment-icon', '📄'), node('span', '', item.name), remove);
      entry.title = item.name + ' · ' + (item.size || 0).toLocaleString() + ' bytes';
      return entry;
    });
    list.replaceChildren(...fileEntries, ...attachments.map((item, index) => {
      const entry = node('li', 'attachment');
      const thumb = node('img');
      thumb.src = item.url;
      thumb.alt = '';
      const remove = node('button', 'icon-button', '×');
      remove.type = 'button';
      remove.setAttribute('aria-label', 'Remove ' + item.name);
      remove.addEventListener('click', () => { if(item.url?.startsWith('blob:'))URL.revokeObjectURL(item.url);attachments.splice(index, 1); renderAttachments(); });
      entry.append(thumb, node('span', '', item.name), remove);
      return entry;
    }));
    if(attachmentUpload){const item=node('li','attachment'),cancel=node('button','subtle','Cancel upload');cancel.type='button';cancel.onclick=()=>attachmentUpload?.abort();item.append(cancel);list.append(item);}
  }
  get('attach').addEventListener('click', () => get('attach-input').click());
  get('attach-input').addEventListener('change', async event => { await addAttachments(event.target.files); event.target.value = ''; });
  prompt.addEventListener('paste', event => {
    const files = [...(event.clipboardData?.files ?? [])].filter(file => file.type.startsWith('image/'));
    if (files.length) { event.preventDefault(); void addAttachments(files); }
  });
  get('composer').addEventListener('dragover', event => { if ([...event.dataTransfer.types].includes('Files')) event.preventDefault(); });
  get('composer').addEventListener('drop', event => {
    if (!event.dataTransfer.files.length) return;
    event.preventDefault();
    void addAttachments(event.dataTransfer.files);
  });

  // Voice input: record, transcribe with Gemma, and put the text in the message box to review.
  const voiceButton = get('voice');
  function voiceState(state, text = '') {
    voiceButton.dataset.state = state;
    voiceButton.setAttribute('aria-pressed', state === 'recording');
    voiceButton.setAttribute('aria-label', state === 'recording' ? 'Stop recording and transcribe' : 'Record voice message');
    voiceButton.disabled = state === 'transcribing';
    get('voice-status').textContent = text;
  }
  async function toggleVoice() {
    if (!window.gemmaVoice?.supported) { get('voice-status').textContent = 'Voice input is not available.'; return; }
    if (recorder?.recording) { await finishVoice(); return; }
    if (voiceButton.dataset.state === 'transcribing') return;
    stopSpeaking?.();
    stopDocumentReaders();
    recorder = new window.gemmaVoice.VoiceRecorder({
      onLevel: (value, seconds) => {
        voiceButton.style.setProperty('--voice-level', value.toFixed(2));
        get('voice-status').textContent = 'Listening… ' + Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
      },
      onLimit: () => void finishVoice()
    });
    try {
      await recorder.start();
      voiceState('recording', 'Listening…');
    } catch (error) {
      recorder = null;
      voiceState('idle', /denied|permission|NotAllowed/i.test(error.name + error.message) ? 'Microphone access was blocked.' : 'Could not start the microphone: ' + error.message);
    }
  }
  async function finishVoice() {
    const active = recorder;
    recorder = null;
    voiceState('transcribing', 'Transcribing…');
    try {
      const clip = await active.stop();
      if (clip.seconds < 0.4) { voiceState('idle', 'Recording too short.'); return; }
      const result = await api.transcribe(clip.wav);
      if (!result.text) { voiceState('idle', result.note || 'No speech was heard.'); return; }
      const box = get('prompt');
      const before = box.value.slice(0, box.selectionStart);
      const after = box.value.slice(box.selectionEnd);
      const spacer = before && !/\s$/.test(before) ? ' ' : '';
      box.value = before + spacer + result.text + after;
      box.selectionStart = box.selectionEnd = (before + spacer + result.text).length;
      box.focus();
      voiceState('idle', 'Transcribed ' + result.seconds + ' s with ' + result.model + '. Review, then send.');
    } catch (error) {
      voiceState('idle', 'Transcription failed: ' + cleanError(error));
    } finally {
      voiceButton.style.removeProperty('--voice-level');
    }
  }
  voiceButton.addEventListener('click', () => void toggleVoice());
  document.addEventListener('keydown', event => {
    if (event.ctrlKey && event.shiftKey && event.code === 'Space') { event.preventDefault(); void toggleVoice(); }
    if (event.key === 'Escape' && recorder?.recording) { recorder.cancel(); recorder = null; voiceState('idle', 'Recording discarded.'); }
  });
  voiceState('idle');

  // Images & voice settings.
  async function checkComfy() {
    get('comfy-status').textContent = 'Checking…';
    try {
      const status = await api.comfyStatus();
      get('stop-comfy').hidden = !status.background;
      get('start-comfy').hidden = status.ok;
      get('comfy-status').textContent = !status.ok
        ? (status.install && saved.settings.comfyAutoStart
          ? 'Not running. Your ComfyUI Desktop install will start in the background when an image is requested (about a minute).'
          : status.error)
        : (status.background ? 'Running in the background. ' : '') + 'Connected: ComfyUI ' + status.version + ' on ' + (status.device || 'unknown device').replace(/^cuda:\d+\s*/, '').replace(/\s*:\s*\w+$/, '') +
          (status.vram ? ' · ' + (status.freeVram / 2 ** 30).toFixed(1) + ' of ' + (status.vram / 2 ** 30).toFixed(1) + ' GB free' : '') +
          (status.models.length ? ' · models: ' + status.models.join(', ') : '') +
          (status.referenceModel === true ? ' · reference images: ready (FLUX.2 Klein)' : status.referenceModel === false ? ' · reference images: FLUX.2 Klein 4B not installed' : '');
    } catch (error) { get('comfy-status').textContent = cleanError(error); }
  }
  get('check-comfy').addEventListener('click', () => void checkComfy());
  get('start-comfy').addEventListener('click', async () => {
    get('start-comfy').disabled = true;
    get('comfy-status').textContent = 'Starting ComfyUI in the background (about a minute)…';
    try {
      await api.startComfy();
    } catch (error) { get('comfy-status').textContent = cleanError(error); return; }
    finally { get('start-comfy').disabled = false; }
    void checkComfy();
  });
  get('stop-comfy').addEventListener('click', async () => {
    await api.stopComfy().catch(() => {});
    void checkComfy();
  });
  // Read Aloud / Kokoro-82M voice controls in Settings → Images & voice.
  function populateTtsVoices(engine, selected) {
    const select = get('setting-tts-voice');
    select.replaceChildren();
    if (engine === 'kokoro') {
      const groups = [
        ['US Female', v => v.accent === 'US' && v.gender === 'Female'],
        ['US Male', v => v.accent === 'US' && v.gender === 'Male'],
        ['UK Female', v => v.accent === 'UK' && v.gender === 'Female'],
        ['UK Male', v => v.accent === 'UK' && v.gender === 'Male']
      ];
      for (const [label, match] of groups) {
        const group = document.createElement('optgroup');
        group.label = label;
        for (const v of KOKORO_VOICES.filter(match)) {
          const opt = document.createElement('option');
          opt.value = v.id;
          opt.textContent = v.name + (v.featured ? ' ★' : '') + ' (' + v.accent + ' ' + v.gender + ')';
          group.append(opt);
        }
        select.append(group);
      }
      select.value = KOKORO_VOICES.some(v => v.id === selected) ? selected : 'af_heart';
    } else {
      const def = document.createElement('option');
      def.value = '';
      def.textContent = 'Windows default English voice';
      select.append(def);
      const voices = window.gemmaVoice?.listSystemVoices?.() || [];
      for (const v of voices) {
        const opt = document.createElement('option');
        opt.value = v.name;
        opt.textContent = v.name + (v.lang ? ' (' + v.lang + ')' : '');
        select.append(opt);
      }
      select.value = voices.some(v => v.name === selected) ? selected : '';
    }
  }
  function syncTtsControlsVisibility() {
    const isKokoro = get('setting-tts-engine').value === 'kokoro';
    get('setting-tts-quality').hidden = !isKokoro;
    get('tts-quality-label').hidden = !isKokoro;
    const quality = get('setting-tts-quality').value === 'q8' ? 'q8' : 'fp32';
    const ready = Boolean(ttsStatusCache?.packageInstalled && (quality === 'q8' ? ttsStatusCache?.q8Ready : ttsStatusCache?.fp32Ready));
    get('tts-download').hidden = !isKokoro || ready || Boolean(ttsStatusCache?.installing);
    get('tts-download').textContent = quality === 'q8' ? 'Download Kokoro-82M (~86 MB)' : 'Download Kokoro-82M (~310 MB)';
    get('tts-open-folder').hidden = !ttsStatusCache?.installed;
    get('tts-uninstall').hidden = !ttsStatusCache?.installed && !ttsStatusCache?.packageInstalled;
  }
  function renderTtsStatus(status) {
    if (!status) return;
    ttsStatusCache = status;
    const quality = get('setting-tts-quality').value === 'q8' ? 'q8' : 'fp32';
    const ready = Boolean(status.packageInstalled && (quality === 'q8' ? status.q8Ready : status.fp32Ready));
    const mb = status.diskBytes ? (status.diskBytes / (1024 * 1024)).toFixed(0) + ' MB on disk' : '';
    get('tts-status-text').textContent = status.installing
      ? (status.progress?.message || 'Downloading Kokoro-82M…')
      : status.error
        ? status.error
        : ready
          ? `Kokoro-82M (${quality}) ready · runs on CPU (0 GB VRAM)${mb ? ' · ' + mb : ''}`
          : status.installed
            ? `Kokoro-82M installed (${status.fp32Ready ? 'fp32' : 'q8'}), ${quality} not downloaded yet.`
            : 'Kokoro-82M is not downloaded yet. Runs locally on CPU (0 GB VRAM).';
    get('tts-status-text').classList.toggle('error', Boolean(!status.installing && status.error));
    get('tts-progress').hidden = !status.installing;
    get('tts-cancel').hidden = !status.installing;
    get('tts-download').disabled = Boolean(status.installing);
    get('tts-uninstall').disabled = Boolean(status.installing);
    syncTtsControlsVisibility();
  }
  function renderTtsProgress(event) {
    if (!event) return;
    if (event.stage === 'done' || event.stage === 'error') {
      get('tts-progress').hidden = true;
      get('tts-cancel').hidden = true;
      get('tts-status-text').textContent = event.message || '';
      void refreshTtsStatus();
      return;
    }
    get('tts-progress').hidden = false;
    get('tts-cancel').hidden = false;
    const pct = Number.isFinite(event.percent) ? event.percent : 15;
    get('tts-progress-bar').style.width = Math.max(3, Math.min(100, pct)) + '%';
    get('tts-progress-text').textContent = event.message || 'Downloading Kokoro-82M…';
    get('tts-status-text').textContent = event.message || 'Downloading Kokoro-82M…';
  }
  async function refreshTtsStatus() {
    try { renderTtsStatus(await api.ttsStatus()); } catch (error) { get('tts-status-text').textContent = cleanError(error); }
  }
  async function saveTtsSettingsImmediate() {
    try {
      const engine = get('setting-tts-engine').value === 'kokoro' ? 'kokoro' : 'system';
      const selectedVoice = get('setting-tts-voice').value;
      saved = await api.ttsSaveSettings({
        readAloud: get('setting-read-aloud').checked,
        ttsEngine: engine,
        ...(engine === 'kokoro' ? { ttsVoice: selectedVoice } : { ttsSystemVoice: selectedVoice }),
        ttsSpeed: Number(get('setting-tts-speed').value) || 1,
        ttsQuality: get('setting-tts-quality').value === 'q8' ? 'q8' : 'fp32'
      });
      get('media-status').textContent = 'Voice settings saved.';
      syncDocumentReaders();
    } catch (error) {
      get('media-status').textContent = cleanError(error);
    }
  }
  get('setting-read-aloud').addEventListener('change', () => { void saveTtsSettingsImmediate(); });
  get('setting-tts-engine').addEventListener('change', () => {
    const engine = get('setting-tts-engine').value;
    populateTtsVoices(engine, engine === 'kokoro' ? saved.settings.ttsVoice : saved.settings.ttsSystemVoice);
    syncTtsControlsVisibility();
    if (ttsStatusCache) renderTtsStatus(ttsStatusCache);
    void saveTtsSettingsImmediate();
  });
  get('setting-tts-voice').addEventListener('change', () => { void saveTtsSettingsImmediate(); });
  get('setting-tts-quality').addEventListener('change', () => {
    if (ttsStatusCache) renderTtsStatus(ttsStatusCache);
    else syncTtsControlsVisibility();
    void saveTtsSettingsImmediate();
  });
  get('setting-tts-speed').addEventListener('input', () => {
    get('tts-speed-label').textContent = Number(get('setting-tts-speed').value).toFixed(2) + '×';
  });
  get('setting-tts-speed').addEventListener('change', () => { void saveTtsSettingsImmediate(); });
  if (typeof speechSynthesis !== 'undefined') {
    speechSynthesis.addEventListener?.('voiceschanged', () => {
      if (get('setting-tts-engine').value === 'system') populateTtsVoices('system', get('setting-tts-voice').value || saved.settings.ttsSystemVoice);
    });
  }
  get('tts-download').addEventListener('click', async () => {
    const quality = get('setting-tts-quality').value === 'q8' ? 'q8' : 'fp32';
    get('tts-download').disabled = true;
    get('tts-progress').hidden = false;
    get('tts-cancel').hidden = false;
    get('tts-progress-bar').style.width = '5%';
    get('tts-status-text').textContent = 'Starting Kokoro-82M download…';
    try {
      const result = await api.ttsInstall(quality);
      if (result?.initial) { saved = result.initial; renderSettings(); }
      if (result?.status) renderTtsStatus(result.status);
      get('media-status').textContent = 'Kokoro-82M ready and selected.';
    } catch (error) {
      const msg = cleanError(error);
      await refreshTtsStatus();
      get('tts-status-text').textContent = msg;
      get('tts-status-text').classList.add('error');
    } finally {
      get('tts-download').disabled = false;
    }
  });
  get('tts-cancel').addEventListener('click', () => { void api.ttsInstallCancel(); });
  get('tts-open-folder').addEventListener('click', () => { void api.ttsOpenFolder(); });
  get('tts-uninstall').addEventListener('click', async () => {
    if (!confirm('Remove the local Kokoro-82M voice runtime and downloaded models?')) return;
    try {
      const result = await api.ttsUninstall();
      if (result?.initial) { saved = result.initial; renderSettings(); }
      if (result?.status) renderTtsStatus(result.status);
      get('media-status').textContent = 'Kokoro-82M removed.';
    } catch (error) { get('tts-status-text').textContent = cleanError(error); }
  });
  get('tts-test').addEventListener('click', () => {
    const btn = get('tts-test');
    if (stopTtsPreview) { stopTtsPreview(); return; }
    stopSpeaking?.();
    stopDocumentReaders();
    const engine = get('setting-tts-engine').value;
    const voiceSelect = get('setting-tts-voice');
    const voice = voiceSelect.value;
    const voiceLabel = voiceSelect.selectedOptions?.[0]?.textContent || voice || 'selected voice';
    const speed = Number(get('setting-tts-speed').value) || 1;
    const quality = get('setting-tts-quality').value === 'q8' ? 'q8' : 'fp32';
    const sample = 'Hello! This is Nebula speaking with your selected voice. How does this pacing sound?';
    const done = () => { stopTtsPreview = null; btn.textContent = 'Test voice'; };
    if (engine === 'kokoro' && typeof window.gemmaVoice?.speakNeural === 'function') {
      if (!ttsStatusCache?.installed) {
        get('tts-status-text').textContent = `Download Kokoro-82M first to preview ${voiceLabel}, or switch Speech engine to Windows System Voices.`;
        get('tts-status-text').classList.add('error');
        get('media-status').textContent = 'Download Kokoro-82M first to preview this voice.';
        return;
      }
      get('media-status').textContent = `Generating ${voiceLabel} preview…`;
      btn.textContent = 'Generating…';
      stopTtsPreview = window.gemmaVoice.speakNeural(sample, {
        synthesize: payload => api.ttsSynthesize(payload),
        voice: voice || 'af_heart',
        speed,
        dtype: quality,
        allowFallback: false,
        onPlaying: () => {
          btn.textContent = 'Stop preview';
          get('media-status').textContent = `Playing ${voiceLabel}…`;
        },
        onError: error => {
          const msg = cleanError(error);
          get('tts-status-text').textContent = msg;
          get('tts-status-text').classList.add('error');
          get('media-status').textContent = msg;
        },
        onEnd: () => {
          if (get('media-status').textContent.startsWith('Playing ') || get('media-status').textContent.startsWith('Generating ')) {
            get('media-status').textContent = '';
          }
          done();
        }
      });
    } else if (window.gemmaVoice) {
      btn.textContent = 'Stop preview';
      get('media-status').textContent = `Playing ${voiceLabel}…`;
      stopTtsPreview = window.gemmaVoice.speak(sample, {
        voiceName: voice,
        speed,
        onEnd: () => { get('media-status').textContent = ''; done(); }
      });
    } else {
      done();
    }
  });
  for (const button of settingsDialog.querySelectorAll('[data-settings-tab="media"]')) button.addEventListener('click', () => { void checkComfy(); void refreshTtsStatus(); });
  get('save-media').addEventListener('click', async () => {
    try {
      const engine = get('setting-tts-engine').value === 'kokoro' ? 'kokoro' : 'system';
      const selectedVoice = get('setting-tts-voice').value;
      saved = await api.saveSettings({
        comfyUrl: get('setting-comfy-url').value.trim(), freeGpuForImages: get('setting-free-gpu').checked,
        comfyAutoStart: get('setting-comfy-autostart').checked, useReferenceModel: get('setting-use-reference').checked, comfyIdleMinutes: Number(get('setting-comfy-idle').value),
        voiceModel: get('setting-voice-model').value.trim(), readAloud: get('setting-read-aloud').checked,
        ttsEngine: engine,
        ...(engine === 'kokoro' ? { ttsVoice: selectedVoice } : { ttsSystemVoice: selectedVoice }),
        ttsSpeed: Number(get('setting-tts-speed').value) || 1,
        ttsQuality: get('setting-tts-quality').value === 'q8' ? 'q8' : 'fp32'
      });
      renderSettings();
      get('media-status').textContent = 'Applied';
      void checkComfy();
      void refreshTtsStatus();
    } catch (error) { get('media-status').textContent = cleanError(error); }
  });
  get('import-workflow').addEventListener('click', async () => {
    try {
      saved = await api.importWorkflow();
      renderSettings();
    } catch (error) { get('workflow-status').textContent = cleanError(error); }
  });
  get('reset-workflow').addEventListener('click', async () => {
    try {
      saved = await api.saveSettings({ imageWorkflow: null });
      renderSettings();
    } catch (error) { get('workflow-status').textContent = cleanError(error); }
  });

  // Smart / Fast model switch: save the choice, then load that model so the next message starts at once.
  async function switchModel(fast) {
    if (busy || modelLoading || (fast === 'qwen' ? saved.settings.useCpuModel : !saved.settings.useCpuModel && saved.settings.useFast === fast)) return;
    try {
      saved = await api.useModel(fast);
      get('chat-state').textContent = '';
      renderSettings();
    } catch (error) { get('chat-state').textContent = cleanError(error); return; }
    modelLoading = true;
    controls();
    get('model-switch').dataset.loading = 'true';
    try {
      await api.preloadModel();
    } catch (error) {
      get('chat-state').textContent = cleanError(error);
    } finally {
      modelLoading = false;
      delete get('model-switch').dataset.loading;
      controls();
    }
  }
  get('use-smart').addEventListener('click', () => void switchModel(false));
  get('use-fast').addEventListener('click', () => void switchModel(true));
  get('use-qwen').addEventListener('click', () => void switchModel('qwen'));
  get('request-opinion').addEventListener('click', () => {
    const draft = get('prompt').value.trim();
    get('prompt').value = draft ? draft + '\n\nUse second_opinion to get an independent answer from the other model before comparing your answers.' : 'Get a second opinion on my previous question using the second_opinion tool. Give the peer the original question and relevant evidence without sharing your answer first. Then compare both answers and explain any disagreement.';
    get('prompt').focus();
    get('prompt').dispatchEvent(new Event('input', { bubbles: true }));
  });

  // Status strip: model and ComfyUI state with elapsed time against the learned estimate.
  let runtimeState = saved.runtime;
  let runtimeTimer = null;
  let lastAnnounced = '';
  function seconds(since) { return Math.max(0, Math.round((Date.now() - since) / 1000)); }
  function setItem(id, state, text, progress) {
    const item = get(id);
    item.dataset.state = state;
    get(id + '-text').textContent = text;
    const bar = item.querySelector('.rt-bar');
    bar.hidden = progress === null;
    if (progress !== null) bar.firstElementChild.style.width = Math.round(Math.min(1, Math.max(0.03, progress)) * 100) + '%';
  }
  function renderRuntime(next = runtimeState) {
    runtimeState = next;
    if (!runtimeState) return;
    const { model, comfy } = runtimeState;
    if (model.name) get('model').textContent = model.name;
    const elapsed = seconds(model.since);
    if (model.state === 'loading') setItem('rt-model', 'busy', (runtimeState.gpu?.state === 'reloading' ? 'Reloading after image… ' : 'Loading… ') + elapsed + ' s of ~' + model.estimate + ' s', elapsed / model.estimate);
    else if (model.state === 'ready') setItem('rt-model', 'ready', 'Ready', null);
    else if (model.state === 'unloaded') setItem('rt-model', 'paused', 'Unloaded for image', null);
    else if (model.state === 'idle') setItem('rt-model', 'idle', 'Loads when chat needs it (~' + model.estimate + ' s)', null);
    else setItem('rt-model', 'idle', 'Checking…', null);
    const started = seconds(comfy.since);
    if (comfy.state === 'starting') setItem('rt-comfy', 'busy', 'Starting… ' + started + ' s of ~' + comfy.estimate + ' s', started / comfy.estimate);
    else if (comfy.state === 'rendering') setItem('rt-comfy', 'busy', comfy.steps ? 'Rendering · step ' + comfy.step + ' of ' + comfy.steps : 'Rendering · loading models', comfy.steps ? comfy.step / comfy.steps : 0.05);
    else if (comfy.state === 'ready') {
      const minutes = comfy.stopAt ? Math.max(1, Math.ceil((comfy.stopAt - Date.now()) / 60000)) : 0;
      setItem('rt-comfy', 'ready', comfy.background ? (minutes ? 'Ready · stops in ' + minutes + ' min' : 'Ready (background)') : 'Ready', null);
    } else if (comfy.state === 'off') setItem('rt-comfy', 'idle', saved.settings.comfyAutoStart ? 'Auto' : 'Off', null);
    else setItem('rt-comfy', 'idle', 'Checking…', null);
    // Screen readers hear state changes, not the ticking timer.
    const summary = model.name + ' ' + model.state + ', ComfyUI ' + comfy.state;
    if (summary !== lastAnnounced) {
      lastAnnounced = summary;
      get('rt-announce').textContent = ({ loading: 'Loading ' + model.name, ready: model.name + ' ready', unloaded: model.name + ' unloaded for image' })[model.state] ?? '';
    }
    const ticking = model.state === 'loading' || comfy.state === 'starting' || (comfy.state === 'ready' && comfy.stopAt);
    if (ticking && !runtimeTimer) runtimeTimer = setInterval(() => renderRuntime(), 1000);
    if (!ticking && runtimeTimer) { clearInterval(runtimeTimer); runtimeTimer = null; }
  }
  function openSettingsAt(section) {
    if (section === 'model') { openDashboard('models'); return; }
    showSettings(section);
    settingsDialog.showModal();
    layout();
    if (section === 'media') void checkComfy();
  }
  initializeDesktopTools({api,open:openSettingsAt,pcEnabled:saved.settings.pcAssistantEnabled});
  initializeAssistant({api,layout,openSettings:openSettingsAt});
  get('pc-assistant-indicator').addEventListener('click',()=>openSettingsAt('desktop'));
  get('rt-model').addEventListener('click', () => openDashboard('overview'));
  get('rt-comfy').addEventListener('click', () => openSettingsAt('media'));
  renderRuntime();

  // First-run setup: tell a new user what is missing (Ollama, or the models) and download models in one click.
  const modelRoles = {
    smart: 'Smart chat model',
    fast: 'Fast chat model',
    embed: 'Skill and memory search (optional)'
  };
  let setupDismissed = false;
  let setupOpenedOnce = false;
  let downloading = '';
  function formatGb(bytes) { return (bytes / 1e9).toFixed(bytes >= 1e10 ? 0 : 1) + ' GB'; }
  async function checkSetup() {
    let result;
    try { result = await api.checkModels(); } catch { return; }
    const card = get('setup-card');
    const list = get('setup-models');
    list.replaceChildren();
    if (result.backend === 'unsloth') {
      const show = !result.ollama || result.missing.length > 0;
      get('setup-text').textContent = result.error || 'Select and load your configured models in Unsloth, then check the connection in Settings → Backend.';
      for (const model of result.missing) list.append(node('li', '', model.name + ' — select or download in Unsloth'));
      card.hidden = !show || setupDismissed;
      return;
    }
    if (!result.ollama) {
      get('setup-text').textContent = result.missingOllama
        ? 'Nebula runs Gemma on your own PC with Ollama, which is not installed (or not where the app looked). Click Set up… to install it for you or to choose your copy.'
        : 'Nebula runs Gemma with Ollama, and Ollama is not answering' + (result.error ? ': ' + result.error : '.') + ' Click Set up… to check it.';
      const item = node('li');
      const button = node('button', 'primary', 'Get Ollama');
      button.type = 'button';
      button.addEventListener('click', () => void api.openOllamaDownload());
      item.append(node('span', '', 'Ollama'), node('span', 'setup-note', 'free, from ollama.com'), button);
      list.append(item);
    } else if (result.missing.length) {
      get('setup-text').textContent = 'Ollama is running, but these models are not downloaded yet. Download them here; you can keep using the app meanwhile. The search model is optional.';
      for (const model of result.missing) {
        const label = modelRoles[model.role] ?? model.role;
        const size = model.size ?? '';
        const item = node('li');
        const button = node('button', model.role === 'embed' ? '' : 'primary', downloading === model.name ? 'Downloading…' : 'Download');
        button.type = 'button';
        button.disabled = Boolean(downloading);
        button.addEventListener('click', () => void downloadModel(model.name));
        item.append(node('span', '', label), node('code', '', model.name), node('span', 'setup-note', size), button);
        list.append(item);
      }
    }
    // The optional search model alone never brings the card up; it is only offered beside a missing chat model.
    const show = !result.ollama || result.missing.some(model => model.role !== 'embed');
    card.hidden = !show || (setupDismissed && !downloading);
    // A new install opens Programs & models once, so the user can pick their programs and models there.
    if (show && !saved.settings.setupDone && !setupOpenedOnce && !settingsDialog.open) {
      setupOpenedOnce = true;
      openSettingsAt('programs');
    }
  }
  async function downloadModel(name) {
    if (downloading) return;
    downloading = name;
    setupProgress({ name, status: 'starting', completed: 0, total: 0 });
    for (const button of get('setup-models').querySelectorAll('button')) button.disabled = true;
    try {
      const finished = await api.pullModel(name);
      get('setup-progress-text').textContent = finished ? name + ' is ready.' : 'Download cancelled.';
    } catch (error) {
      get('setup-progress-text').textContent = cleanError(error);
    } finally {
      downloading = '';
      get('setup-cancel').hidden = true;
      await checkSetup();
    }
  }
  function setupProgress(event) {
    get('setup-progress').hidden = false;
    get('setup-cancel').hidden = !downloading;
    const share = event.total ? Math.min(100, event.completed / event.total * 100) : 0;
    get('setup-bar').style.width = Math.max(3, share) + '%';
    get('setup-progress-text').textContent = event.status === 'success' ? event.name + ' is ready.'
      : event.name + ': ' + (event.total ? formatGb(event.completed) + ' of ' + formatGb(event.total) : event.status || 'starting');
  }
  get('setup-cancel').addEventListener('click', () => void api.cancelPull());
  get('setup-recheck').addEventListener('click', () => void checkSetup());
  get('setup-open').addEventListener('click', () => openSettingsAt('programs'));

  // Settings → Programs & models: Ollama, ComfyUI and image models (find, choose or install), and the Gemma picker.
  // (setupInfo is declared at the top of initialize.)
  let setupChoice = null;
  let importMainFile = null;
  let importProjFile = null;
  const gbText = bytes => bytes < 1e9 ? Math.round(bytes / 1e6) + ' MB' : (bytes / 1e9).toFixed(bytes >= 1e10 ? 0 : 1) + ' GB';
  const setupButtons = ['setup-ollama-find', 'setup-ollama-install', 'setup-ollama-auto', 'setup-comfy-find', 'setup-comfy-install', 'setup-comfy-auto', 'setup-models-apply', 'setup-models-suggested', 'manager-pull-btn', 'manager-import-btn', 'manager-import-pick', 'manager-import-proj-pick'];
  // While an install or download runs, the other setup buttons wait (the main process runs one job at a time).
  function setSetupBusy(busy) {
    for (const id of setupButtons) if (get(id)) get(id).disabled = busy;
    for (const button of get('setup-images').querySelectorAll('button')) if (busy) button.disabled = true;
    for (const button of get('manager-installed-rows').querySelectorAll('button')) if (busy) button.disabled = true;
    for (const button of document.querySelectorAll('#library-repairs button,#setup-model-rows button,#setup-cpu-model-rows button')) button.disabled=busy;
  }
  const fitText = { 'fits': 'Fits your graphics card', 'slower': 'Runs, slower', 'cpu': 'Runs on the processor (slow)', 'ram': 'Fits in RAM', 'paging': 'Needs SSD paging · slow', 'paging-disabled': 'Enable SSD paging', 'too-big': 'Too big for this PC' };
  async function loadSetup() {
    try { renderSetup(await api.setupState()); } catch (error) { get('setup-hardware').textContent = cleanError(error); }
  }
  async function setupCall(action) {
    get('setup-models-note').textContent = '';
    try {
      renderSetup(await action());
    } catch (error) {
      get('setup-job').hidden = false;
      get('setup-job-cancel').hidden = true;
      get('setup-job-text').textContent = cleanError(error);
      await loadSetup();
    }
  }
  function setStatus(id, ok, text) {
    const element = get(id);
    element.dataset.state = ok ? 'ok' : 'missing';
    element.textContent = text;
  }
  function updateApplyModelsButton() {
    if (!setupInfo || !setupChoice) return;
    const allEntries = setupInfo.models.rows.flatMap(row => [row, ...row.versions]);
    const pending = [...new Set([setupChoice.smart, setupChoice.fast, setupChoice.cpu])]
      .map(tag => allEntries.find(entry => entry.tag === tag))
      .filter(entry => entry && !entry.installed);
    const applyBtn = get('setup-models-apply');
    if (setupInfo.models.canCheck && pending.length) {
      const totalGb = pending.reduce((sum, entry) => sum + (Number(entry.gb) || 0), 0);
      applyBtn.textContent = 'Download & use models (' + (totalGb >= 10 ? totalGb.toFixed(0) : totalGb.toFixed(1)) + ' GB)';
      get('setup-models-note').textContent = 'Will download ' + pending.map(e => e.tag).join(', ') + ' when applied.';
    } else {
      applyBtn.textContent = 'Use these models';
    }
  }
  function renderModelManager(info) {
    const busy = Boolean(info.job);
    get('manager-models-dir').textContent = info.ollama?.modelsDir || 'Default Ollama folder';
    const installed = Array.isArray(info.installedModels) ? info.installedModels : [];
    const totalBytes = installed.reduce((sum, entry) => sum + (Number(entry.size) || 0), 0);
    get('manager-total-size').textContent = info.ollama?.running
      ? (installed.length ? gbText(totalBytes) + ' · ' + installed.length + ' model' + (installed.length === 1 ? '' : 's') : '0 models installed')
      : 'Local files';
    const body = get('manager-installed-rows');
    body.replaceChildren();
    if (!info.ollama?.running) {
      const row = node('tr');
      const cell = node('td', 'context-note', 'Ollama is not running. Start or install Ollama above to view, download, import, or delete models.');
      cell.colSpan = 4;
      row.append(cell);
      body.append(row);
      return;
    }
    if (!installed.length) {
      const row = node('tr');
      const cell = node('td', 'context-note', 'No models downloaded in Ollama yet. Pick models above, enter a tag below, or import a local .gguf file.');
      cell.colSpan = 4;
      row.append(cell);
      body.append(row);
      return;
    }
    const smartNow = saved.settings.model;
    const fastNow = saved.settings.fastModel;
    const qwenNow = saved.settings.cpuModel;
    const sameTag = (a, b) => a === b || a === b + ':latest' || a + ':latest' === b;
    for (const entry of installed) {
      const row = node('tr');
      const nameCell = node('td');
      const meta = [entry.parameterSize, entry.quantization, entry.family].filter(Boolean).join(' · ');
      nameCell.append(node('strong', 'model-name', entry.name), ...(meta ? [node('span', 'model-sub', meta)] : []));
      const sizeCell = node('td', 'model-size', entry.size ? gbText(entry.size) : '—');
      const roleCell = node('td');
      const roles = node('div', 'manager-roles');
      if (sameTag(entry.name, smartNow)) { const b = node('span', 'settings-scope-badge', 'Smart'); b.dataset.state = 'active'; roles.append(b); }
      if (sameTag(entry.name, fastNow)) { const b = node('span', 'settings-scope-badge', 'Fast'); b.dataset.state = 'active'; roles.append(b); }
      if (sameTag(entry.name, qwenNow)) { const b = node('span', 'settings-scope-badge', 'Qwen'); b.dataset.state = 'active'; roles.append(b); }
      if (/^embeddinggemma(?::|$)/i.test(entry.name)) roles.append(node('span', 'settings-scope-badge', 'Search'));
      if (!roles.childNodes.length) roles.append(node('span', 'context-note', '—'));
      roleCell.append(roles);
      const actionsCell = node('td');
      const actions = node('div', 'manager-actions');
      const isEmbed = /^embeddinggemma(?::|$)/i.test(entry.name);
      if (!isEmbed) {
        const useSmart = node('button', 'subtle', 'Use Smart');
        useSmart.type = 'button';
        useSmart.disabled = busy || sameTag(entry.name, smartNow);
        useSmart.addEventListener('click', () => void setupCall(async () => {
          const result = await api.setupUseModel({ role: 'smart', name: entry.name });
          saved = await api.load();
          renderSettings(); renderEnvironment();
          return result;
        }));
        const useQwen = node('button', 'subtle', 'Use Qwen');
        useQwen.type = 'button';
        useQwen.disabled = busy || sameTag(entry.name, qwenNow);
        useQwen.addEventListener('click', () => void setupCall(async () => {
          const result = await api.setupUseModel({ role: 'qwen', name: entry.name });
          saved = await api.load();
          renderSettings(); renderEnvironment();
          return result;
        }));
        actions.append(useSmart, useQwen);
      }
      const del = node('button', 'subtle danger', 'Delete');
      del.type = 'button';
      del.disabled = busy;
      del.addEventListener('click', () => {
        const sizeLabel = entry.size ? ' (' + gbText(entry.size) + ')' : '';
        if (!confirm('Delete ' + entry.name + sizeLabel + ' from Ollama?\n\nThis removes the model from disk. You can download or import it again later.')) return;
        void setupCall(async () => {
          const result = await api.setupDeleteModel(entry.name);
          await checkSetup();
          return result;
        });
      });
      actions.append(del);
      actionsCell.append(actions);
      row.append(nameCell, sizeCell, roleCell, actionsCell);
      body.append(row);
    }
  }
  function renderSetup(info) {
    setupInfo = info;
    const { gpu, ram } = info.hardware;
    // Memory sizes as Windows shows them (16 GB, not 17.1 billion bytes).
    const memoryText = bytes => Math.round(bytes / 2 ** 30) + ' GB';
    get('setup-hardware').textContent = (gpu ? gpu.name + ' · ' + memoryText(gpu.vram) + ' graphics memory' : 'No graphics card found (models run on the processor)') + ' · ' + memoryText(ram) + ' system memory';
    const busy = Boolean(info.job);
    const { ollama, comfy } = info;
    setStatus('setup-ollama-status', ollama.running || Boolean(ollama.path),
      ollama.running ? 'Running' + (ollama.path ? ' · ' + ollama.path : '') + (ollama.inApp ? ' (installed by the app)' : '')
        : ollama.path ? 'Found, not running · ' + ollama.path : 'Not found on this PC. Install it here, or choose your ollama.exe.');
    get('setup-ollama-install').textContent = ollama.inApp ? 'Reinstall (update)' : 'Install for me';
    get('setup-ollama-auto').hidden = !ollama.chosen;
    get('setup-ollama-autostart').checked = ollama.autoStart;
    setStatus('setup-comfy-status', Boolean(comfy),
      comfy ? (comfy.kind === 'desktop' ? 'ComfyUI Desktop' : comfy.kind === 'portable' ? 'ComfyUI portable' : 'ComfyUI') + (comfy.inApp ? ' (installed by the app)' : '') + ' · ' + comfy.folder + (comfy.running ? ' · running' : ' · starts when an image is requested')
        : 'Not found. Images need ComfyUI: install it here, or choose your ComfyUI folder. You can skip this if you do not want images.');
    get('setup-comfy-install').textContent = comfy?.inApp ? 'Reinstall (update)' : 'Install for me';
    get('setup-comfy-auto').hidden = !comfy?.chosen;
    const images = get('setup-images');
    images.replaceChildren();
    for (const model of info.images) {
      const item = node('li');
      const button = node('button', 'subtle', model.ready ? 'Ready' : 'Download');
      button.type = 'button';
      button.disabled = model.ready || !comfy || busy;
      button.addEventListener('click', () => void setupCall(() => api.setupInstall('image:' + model.id)));
      item.append(node('strong', '', model.label), node('span', 'setup-note', model.purpose + (model.ready ? '' : ' · ' + model.missingGb.toFixed(1) + ' GB to download')), button);
      images.append(item);
    }
    const { rows, suggested, smart, fast, cpu } = info.models;
    const known = tag => rows.some(row => row.tag === tag || row.versions.some(version => version.tag === tag));
    setupChoice ??= { smart: known(smart) ? smart : suggested.smart, fast: known(fast) ? fast : suggested.fast, cpu };
    renderModelRows();
    renderModelManager(info);
    renderTokenFits();
    setSetupBusy(busy);
    const note = [];
    if (!known(smart)) note.push('Current Smart model ' + smart + ' is not in this list (see Model & download manager below).');
    if (!known(fast)) note.push('Current Fast model ' + fast + ' is not in this list.');

    if (note.length) get('setup-models-note').textContent = note.join(' ');

  }
  function renderModelRows() {
    const backend = get('setting-backend').value;
    const available = chatModels(modelCatalogs[backend] || []);
    const bare = name => name.replace(/^ollama\//, '').replace(/^.*[\\/]/, '').toLowerCase().replace(/:latest$/, '');
    const match = entry => {
      const hits = available.filter(model => [entry.tag, ...(entry.aliases || [])].some(tag => bare(tag) === bare(model.name)));
      return (backend === 'unsloth' && entry.family === 'muse' ? hits.find(model => !model.name.startsWith('ollama/')) : null) || hits[0];
    };
    const entries = setupInfo.models.rows.flatMap(row => [row, ...row.versions.map(version => ({ ...version, family: row.family, label: row.label + ' · ' + version.kind, aliases: [] }))]);
    const covered = new Set(entries.flatMap(entry => available.filter(model => [entry.tag, ...(entry.aliases || [])].some(tag => bare(tag) === bare(model.name)))).map(model => model.name));
    const seenBare = new Set(entries.map(match).filter(Boolean).map(model => bare(model.name)));
    for (const model of available) if (!covered.has(model.name) && !seenBare.has(bare(model.name))) { seenBare.add(bare(model.name)); entries.push({tag:model.name,label:model.name,family:/muse[-_]?glimmer/i.test(model.name)?'muse':/qwen/i.test(model.name)?'qwen':'gemma',gb:model.size?+(model.size/1e9).toFixed(1):null,fit:'unknown',cpuFit:'unknown'}); }
    get('setup-model-rows').replaceChildren(); get('setup-cpu-model-rows').replaceChildren();
    get('setup-downloaded-note').textContent = available.length + ' downloaded chat models. Fit estimates include context and overhead. Engine support varies.';
    const selected = { smart:get('setting-model').value, fast:get('setting-fast-model').value, cpu:get('setting-cpu-model').value, assistant:backend === 'unsloth'?get('setting-unsloth-assistant').value:ollamaAssistantDraft };
    entries.sort((a,b)=>Number(!!match(b))-Number(!!match(a)));
    const buildRow = (entry, installed, value, targetQuality) => {
      const row = node('tr'); row.dataset.installed = String(!!installed);
      const name = node('td'); name.append(node('strong','model-name',entry.label || entry.tag),node('span','model-sub',installed?.name || entry.tag));
      const bytes = installed?.size; const size = node('td','model-size', bytes ? gbText(bytes) : entry.gb ? entry.gb + ' GB' : 'Not reported');
      if (installed) { const check=node('span','download-check','✓');check.setAttribute('aria-label','Downloaded');size.append(check); }
      else {
        const external=(backend==='unsloth' && !sharedLibraryEnabled()) || entry.family==='muse' || entry.tag.startsWith('unsloth/');
        const download=node('button','subtle',external?'Download in Unsloth':'Download');
        download.type='button';
        download.addEventListener('click',()=>external ? api.openUnsloth(get('setting-unsloth-url').value.trim()) : updateLibrary(()=>api.setupPullModel(entry.tag)));
        size.append(download);
      }
      const fitCell=node('td');const fit=node('span','fit',fitText[entry.fit] || 'Fit not measured');fit.dataset.fit=entry.fit || 'unknown';if(targetQuality)fit.title='CPU: '+(fitText[entry.cpuFit] || 'Fit not measured');fitCell.append(fit);if(targetQuality)fitCell.append(node('span','model-sub','CPU: '+(fitText[entry.cpuFit] || 'Fit not measured')));row.append(name,size,fitCell);
      for(const role of targetQuality?['cpu','assistant']:['smart','fast']) {
        const cell=node('td'),input=node('input');input.type='radio';input.name='library-'+role;input.value=value;input.checked=selected[role]===value;
        input.disabled=!installed;input.setAttribute('aria-label',({cpu:'Quality',assistant:'CPU assistant',smart:'Smart',fast:'Fast'})[role]+': '+value);
        input.addEventListener('change',()=>{if(role==='assistant'){if(backend==='unsloth')get('setting-unsloth-assistant').value=value;else ollamaAssistantDraft=value;}else get({smart:'setting-model',fast:'setting-fast-model',cpu:'setting-cpu-model'}[role]).value=value;captureModelDraft();renderModelRows();renderTokenFits();});cell.append(input);row.append(cell);
      }
      return row;
    };
    for (const entry of entries) {
      const installed = match(entry), value = installed?.name || entry.tag;
      if (!get('setup-more-versions').checked && entry.kind && !installed && !Object.values(selected).includes(value)) continue;
      const muse = entry.family === 'muse' || /muse[-_]?glimmer/i.test(entry.tag);
      const qwen = entry.family === 'qwen' || /qwen/i.test(entry.tag);
      get(qwen || muse ? 'setup-cpu-model-rows' : 'setup-model-rows').append(buildRow(entry, installed, value, qwen || muse));
      if (muse && installed) get('setup-model-rows').append(buildRow(entry, installed, value, false));
    }
    get('setup-models-apply').textContent='Apply model settings';
  }
  function setupJobProgress(event) {
    const box = get('setup-job');
    box.hidden = false;
    const finished = ['done', 'error', 'cancelled'].includes(event.step);
    box.dataset.active = String(!finished);
    get('setup-job-cancel').hidden = finished;
    if (!finished) setSetupBusy(true);
    const share = event.total ? Math.min(100, event.completed / event.total * 100) : 0;
    const pct = event.total ? Math.round(share) + '% · ' : '';
    get('setup-job-bar').style.width = (finished ? 100 : Math.max(3, share)) + '%';
    get('setup-job-text').textContent = event.step === 'done' ? event.job + ': done.'
      : event.step === 'cancelled' ? event.job + ': cancelled. Starting again resumes the download.'
      : event.step === 'error' ? event.job + ': ' + event.error
      : event.step === 'unpack' ? event.job + ': unpacking ' + event.name + '…'
      : event.step === 'hash' ? event.job + ': hashing ' + event.name + ' · ' + pct + gbText(event.completed) + ' of ' + gbText(event.total)
      : event.step === 'upload' ? event.job + ': importing ' + event.name + ' · ' + pct + gbText(event.completed) + ' of ' + gbText(event.total)
      : event.step === 'create' ? event.job + ': ' + (event.status || 'registering model in Ollama…')
      : event.step === 'download' ? event.job + ': ' + (event.name ? event.name + ' · ' : '') + (event.total ? pct + gbText(event.completed) + ' of ' + gbText(event.total) : (event.status || 'starting…'))
      : event.job + ': starting…';
    if (finished) { void loadSetup(); void checkSetup(); void refreshModelOptions(); }
  }
  get('setup-job-cancel').addEventListener('click', () => void api.setupCancel());
  get('setup-ollama-find').addEventListener('click', () => void setupCall(() => api.setupChooseOllama()));
  get('setup-ollama-auto').addEventListener('click', () => void setupCall(() => api.setupClearOllama()));
  get('setup-ollama-install').addEventListener('click', () => void setupCall(() => api.setupInstall('ollama')));
  get('setup-ollama-autostart').addEventListener('change', event => void setupCall(() => api.setupOllamaAutoStart(event.target.checked)));
  get('setup-comfy-find').addEventListener('click', () => void setupCall(() => api.setupChooseComfy()));
  get('setup-comfy-auto').addEventListener('click', () => void setupCall(() => api.setupClearComfy()));
  get('setup-comfy-install').addEventListener('click', () => void setupCall(() => api.setupInstall('comfy')));
  get('setup-more-versions').addEventListener('change', () => { if (setupInfo) renderModelRows(); });
  get('setup-models-suggested').addEventListener('click', () => {
    const backend=get('setting-backend').value;
    const models=modelCatalogs[backend] || [];
    const gemma=models.filter(model=>/gemma/i.test(model.name));
    modelDrafts[backend]={...defaultModelRoles(gemma.length?gemma:models,{}),review:models.find(model=>/qwen/i.test(model.name))?.name || ''};
    showModelDraft(backend);if(setupInfo)renderModelRows();
  });
  get('setup-models-apply').addEventListener('click', () => get('save-settings').click());
  get('manager-open-dir').addEventListener('click', async () => {
    try { await api.setupOpenModelsFolder(); } catch (error) { get('manager-import-status').textContent = cleanError(error); }
  });
  get('manager-refresh').addEventListener('click', () => {void loadSetup();void refreshModelOptions();});
  const startPullByName = () => {
    const tag = get('manager-pull-name').value.trim();
    if (!tag) { get('manager-pull-name').focus(); return; }
    void setupCall(async () => {
      const result = await api.setupPullModel(tag);
      get('manager-pull-name').value = '';
      void refreshModelOptions();
      await checkSetup();
      return result;
    });
  };
  get('manager-pull-btn').addEventListener('click', startPullByName);
  get('manager-pull-name').addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); startPullByName(); } });
  get('manager-import-pick').addEventListener('click', async () => {
    try {
      const picked = await api.setupPickGguf('model');
      if (!picked) return;
      importMainFile = picked;
      get('manager-import-file').textContent = picked.path + ' (' + gbText(picked.size) + ')';
      if (!get('manager-import-name').value.trim()) get('manager-import-name').value = picked.suggestedName;
      get('manager-import-status').textContent = '';
    } catch (error) { get('manager-import-status').textContent = cleanError(error); }
  });
  get('manager-import-proj-pick').addEventListener('click', async () => {
    try {
      const picked = await api.setupPickGguf('projector');
      if (!picked) return;
      importProjFile = picked;
      get('manager-import-proj-file').textContent = picked.path + ' (' + gbText(picked.size) + ')';
      get('manager-import-proj-clear').hidden = false;
    } catch (error) { get('manager-import-status').textContent = cleanError(error); }
  });
  get('manager-import-proj-clear').addEventListener('click', () => {
    importProjFile = null;
    get('manager-import-proj-file').textContent = 'None';
    get('manager-import-proj-clear').hidden = true;
  });
  get('manager-import-btn').addEventListener('click', () => {
    const name = get('manager-import-name').value.trim();
    if (!importMainFile?.path) { get('manager-import-status').textContent = 'Choose a .gguf file first.'; return; }
    if (!name) { get('manager-import-status').textContent = 'Enter a model name (for example my-model:local).'; get('manager-import-name').focus(); return; }
    get('manager-import-status').textContent = '';
    void setupCall(async () => {
      const result = await api.setupImportGguf({
        name,
        ggufPath: importMainFile.path,
        projectorPath: importProjFile?.path || '',
        preset: get('manager-import-preset').value
      });
      get('manager-import-status').textContent = 'Imported ' + name + ' into the shared library.';
      void refreshModelOptions();
      await checkSetup();
      return result;
    });
  });
  get('setup-finish').addEventListener('click', async () => {
    await api.setupDone().catch(() => {});
    saved.settings.setupDone = true;
    settingsDialog.close();
  });
  get('setup-dismiss').addEventListener('click', () => { setupDismissed = true; get('setup-card').hidden = true; });
  void checkSetup();

  // Slash commands: "/name message" runs the message with that skill. Typing "/" lists the skills.
  let slashMatches = [];
  let slashIndex = 0;
  function skillDescription(name) {
    const text = String(library[name] ?? '');
    const match = /^description:\s*(.*)$/m.exec(text);
    if (!match) return '';
    let description = match[1].trim();
    if (/^[>|][-+]?$/.test(description)) {
      const rest = text.slice(match.index + match[0].length).split('\n').slice(1);
      description = rest.filter((line, index) => /^\s+\S/.test(line) && rest.slice(0, index).every(previous => /^\s+\S/.test(previous))).join(' ');
    }
    return description.replace(/^["']|["']$/g, '').replace(/\s+/g, ' ').trim();
  }
  function closeSlash() {
    slashMatches = [];
    get('slash-menu').hidden = true;
    get('prompt').removeAttribute('aria-activedescendant');
  }
  function renderSlash() {
    const match = /^\/([\w-]*)$/.exec(get('prompt').value);
    if (!match) { closeSlash(); return; }
    const query = match[1].toLowerCase();
    const names = Object.keys(library).sort();
    slashMatches = [...names.filter(name => name.startsWith(query)), ...names.filter(name => !name.startsWith(query) && name.includes(query))].slice(0, 8);
    if (!slashMatches.length) { closeSlash(); return; }
    slashIndex = Math.min(slashIndex, slashMatches.length - 1);
    get('slash-menu').replaceChildren(...slashMatches.map((name, index) => {
      const item = node('li', 'slash-item');
      item.id = 'slash-' + index;
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', index === slashIndex);
      item.append(node('span', 'slash-name', '/' + name), node('span', 'slash-description', skillDescription(name).slice(0, 120)));
      item.addEventListener('mousedown', event => { event.preventDefault(); chooseSlash(index); });
      return item;
    }));
    get('slash-menu').hidden = false;
    get('prompt').setAttribute('aria-activedescendant', 'slash-' + slashIndex);
  }
  function chooseSlash(index) {
    get('prompt').value = '/' + slashMatches[index] + ' ';
    closeSlash();
    get('prompt').focus();
  }
  function slashKey(event) {
    if (get('slash-menu').hidden) return false;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      slashIndex = (slashIndex + (event.key === 'ArrowDown' ? 1 : -1) + slashMatches.length) % slashMatches.length;
      renderSlash();
      return true;
    }
    if (event.key === 'Enter' || event.key === 'Tab') { event.preventDefault(); chooseSlash(slashIndex); return true; }
    if (event.key === 'Escape') { event.preventDefault(); closeSlash(); return true; }
    return false;
  }
  get('prompt').addEventListener('input', () => { slashIndex = 0; renderSlash(); });
  get('prompt').addEventListener('blur', () => setTimeout(closeSlash, 100));
  /** Split "/name message" into the skill and the message. Returns null and explains when it is invalid. */
  function parseSlash(text) {
    const match = /^\/([\w-]+)(?:\s+([\s\S]*))?$/.exec(text);
    if (!match) return { skill: '', task: text };
    if (!Object.hasOwn(library, match[1])) { get('chat-state').textContent = 'Unknown skill /' + match[1] + '. Type / to see the skills.'; return null; }
    if (!match[2]?.trim()) { get('chat-state').textContent = 'Add your message after /' + match[1] + '.'; return null; }
    return { skill: match[1], task: match[2].trim() };
  }

  // Image mode: every message is treated as an image request.
  function renderImageMode() {
    get('image-mode').setAttribute('aria-pressed', imageMode);
    get('composer').classList.toggle('image-mode', imageMode);
    const speaker = /qwen/i.test(saved.model) ? 'Qwen' : /gemma/i.test(saved.model) ? 'Gemma' : 'the assistant';
    get('prompt').placeholder = imageMode ? (imageDirect ? 'Describe the image exactly as the image model should get it…' : 'Describe the image…') : 'Message ' + speaker + '…';
    get('image-direct').hidden = !imageMode;
    get('image-direct').setAttribute('aria-pressed', imageDirect);
    renderCodingModes();
  }
  get('image-direct').addEventListener('click', () => {
    imageDirect = !imageDirect;
    try { localStorage.setItem('gemma-image-direct', imageDirect ? 'on' : 'off'); } catch {}
    renderImageMode();
    get('prompt').focus();
  });
  get('image-mode').addEventListener('click', () => {
    imageMode = !imageMode;
    try { localStorage.setItem('gemma-image-mode', imageMode ? 'on' : 'off'); } catch {}
    renderImageMode();
    get('prompt').focus();
  });
  get('task-mode').addEventListener('change', () => {
    planMode = get('task-mode').value === 'plan';
    worktreeMode = get('task-mode').value === 'worktree' && Boolean(saved.folder);
    renderCodingModes();
    get('prompt').focus();
  });
  get('worktree-apply')?.addEventListener('click', () => {
    void updateWorkspace(async () => {
      const next = await api.applyWorktree();
      const applied = next.messages.at(-1);
      message(applied.role, applied.content, applied);
      return next;
    }, false).catch(error => {
      get('chat-state').textContent = error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    });
  });
  get('worktree-discard')?.addEventListener('click', () => {
    void updateWorkspace(() => api.discardWorktree(), false).catch(error => {
      get('chat-state').textContent = error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    });
  });
  renderImageMode();

  get('composer').addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || loadingPage) return;
    const typed = get('prompt').value.trim();
    if (!typed || attachmentUpload) return;
    closeSlash();
    const parsed = parseSlash(typed);
    if (!parsed) return;
    const { skill: slashSkill, task } = parsed;
    const replacing = redo !== null;
    redo = null;
    const replaced = replacing ? [...(saved.messages ?? [])].reverse().find(entry => entry.role === 'user') : null;
    if (replacing) removeLastTurn();
    runChat = saved.id;
    busy = true;
    controls();
    renderTodos([]);
    get('chat-state').textContent = planMode ? 'Planning (read-only)…' : worktreeMode ? 'Running in isolated worktree…' : 'Running task…';
    get('work-state').textContent = 'Waiting for Gemma';
    clearReceipts();
    const sending = attachments;
    const sendingFiles = attachedFiles;
    attachments = [];
    attachedFiles = [];
    renderAttachments();
    message('user', task, { uploadedFiles:[...sendingFiles,...sending].filter(f=>f.id), files: sendingFiles.length ? sendingFiles.map(file => file.name) : replaced?.files, attachments: sending.length, imageMode, imageDirect: imageMode && imageDirect, skill: slashSkill });
    get('prompt').value = '';
    get('voice-status').textContent = '';
    liveBubble();
    try {
      const visibleEditors = ['margin','pdf','photoshoot','word','video'].filter(name=>advancedLayout?.enabled() ? advancedLayout.visible(name) : dockOpen && tab===name);
      const activeApp = visibleEditors.includes(tab) ? tab : visibleEditors.length===1 ? visibleEditors[0] : '';
      const result = await api.ask(task, get('github-enabled').checked, dockOpen && tab === 'browser', sending.filter(item=>item.data).map(item => item.data), { activeApp, adaptive:get('agent-adaptive').checked, image: imageMode, direct: imageMode && imageDirect, plan: planMode && !imageMode, worktree: worktreeMode && !planMode && !imageMode, skill: slashSkill, uploadIds:[...sendingFiles,...sending].filter(f=>f.id).map(f=>f.id), regenerate: replacing });
      endLive();
      // If another chat is on screen, the reply is saved with its own chat and shows when that chat is opened.
      const away = saved.id !== runChat;
      if (away) finishedElsewhere = saved.chats.find(chat => chat.id === runChat)?.title || 'another chat';
      else message('assistant', typeof result === 'string' ? result : result.answer, typeof result === 'string' ? { model: saved.model } : { model: result.model, runId: result.runId, telemetry: result.telemetry, generated: result.generated, thinking: result.thinking, tools: result.tools, fileChanges: result.fileChanges });
      if (!away && saved.settings.readAloud && window.gemmaVoice) {
        const last = [...document.querySelectorAll('.message.assistant')].at(-1);
        readAloud(last.querySelector('.message-copy'), last.querySelector('.speak-button'));
      }
      saved = await api.load();
      renderEnvironment();
      if (codeExplorer.isOpen()) void codeExplorer.refresh();
      get('work-state').textContent = count ? count + ' tool calls recorded' : 'No tools used';
    } catch (error) {
      endLive();
      if (saved.id === runChat) message('assistant', error.message, { model: saved.model });
      if(saved.id===runChat&&!attachments.length&&!attachedFiles.length){attachments=sending;attachedFiles=sendingFiles;renderAttachments();}
      get('work-state').textContent = 'Task failed';
      // The failed message is saved too, so Regenerate and Edit find it.
      saved = await api.load().catch(() => saved);
    } finally {
      for(const file of sending)if(!attachments.includes(file)&&file.url?.startsWith('blob:'))URL.revokeObjectURL(file.url);
      busy = false;
      runChat = null;
      controls();
      get('chat-state').textContent = finishedElsewhere ? 'Gemma finished in “' + finishedElsewhere + '”.' : '';
      finishedElsewhere = '';
      get('prompt').focus();
    }
  });
  if(saved.pdfOpenId||saved.pdfOpenRequest){showTab('pdf');panelCollapse?.setExpanded(true);if(saved.pdfOpenRequest)await pdf.openRequest(saved.pdfOpenRequest);else await pdf.activate(saved.pdfOpenId);}if(saved.pdfOpenError)get('chat-state').textContent=saved.pdfOpenError;
  // Restore only these owner cards after shell reload; phone/chat snapshots do not contain them.
  for (const card of await api.walletDappPending()) walletOwnerCard(card);
}
void initialize().catch(error => { document.getElementById('chat-state').textContent = error.message; });
