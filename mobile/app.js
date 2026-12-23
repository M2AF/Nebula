// Nebula on the phone. This page is served by the Harness on the PC (over Tailscale) and talks to it over one
// WebSocket: it signs in with this phone's secret, calls the same actions the PC window uses, and draws the events
// the PC sends (streamed replies, tool calls, approvals, images). The Android app around it adds the QR scanner,
// the microphone and saving pictures (window.GemmaNative); in a plain browser those buttons are hidden.
import { initializeTerminalTabs } from './terminal-tabs.mjs';
import { uploadFile, downloadFile, readFileBytes } from './file-transfer.mjs';
import { initializeSpelling } from './spelling-ui.mjs';
import { initializeWriting } from './writing-ui.mjs';
import { initializePdf } from './pdf-ui.mjs';
import { initializeAddonHosts } from './addon-hosts.mjs';
(() => {
  const get = id => document.getElementById(id);
  const native = window.GemmaNative ?? null;
  const spelling=initializeSpelling({check:word=>call('spell-word',word)});
  initializeWriting({review:payload=>call('writing-review',payload),cancel:id=>call('writing-cancel',id),targets:[{field:'#prompt'},{field:'#assistant-prompt'}]});
  const store = {
    read: () => { try { return JSON.parse(localStorage.getItem('gemma-device') ?? 'null'); } catch { return null; } },
    write: value => { try { localStorage.setItem('gemma-device', JSON.stringify(value)); } catch {} },
    clear: () => { try { localStorage.removeItem('gemma-device'); } catch {} }
  };
  const markdown = window.markdownit({ html: false, linkify: true, breaks: true });
  markdown.validateLink = value => { try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol); } catch { return false; } };
  markdown.renderer.rules.image = (tokens, index) => markdown.utils.escapeHtml(tokens[index].content);
  const linkOpen = markdown.renderer.rules.link_open ?? ((tokens, index, options, env, self) => self.renderToken(tokens, index, options));
  markdown.renderer.rules.link_open = (tokens, index, options, env, self) => {
    tokens[index].attrSet('target', '_blank');
    tokens[index].attrSet('rel', 'noopener noreferrer');
    return linkOpen(tokens, index, options, env, self);
  };

  let ws = null;
  let ready = false;
  let saved = null;
  let nextId = 1;
  const calls = new Map();
  let retryDelay = 1000;
  let retryTimer = null;
  let pingTimer = null;
  let live = null;
  let runChat = null;
  let imageMode = false;
  let direct = false;
  let skill = '';
  let attachments = [];
  let files = [];
  let recording = false;
  let terminals = null;
  let assistantState = null;
  let assistantRefreshing = false;
  let assistantAgain = false;
  let assistantSending = false;
  let chatUpload = null, assistantUpload = null;
  let assistantFiles = [];
  const transferApi = {uploadBegin:async(meta,signal)=>{await waitForConnection(signal);return call('file-upload-begin',meta);},uploadChunk:(id,offset,data)=>call('file-upload-chunk',id,offset,data),uploadFinish:id=>call('file-upload-finish',id),uploadAbort:id=>call('file-upload-abort',id),fileInfo:ref=>call('file-info',ref),fileRead:(ref,offset,version)=>call('file-read',ref,offset,version)};
  const pickPdfUpload=accept=>new Promise(resolve=>{const input=document.createElement('input');input.type='file';input.accept=accept;input.oncancel=()=>resolve(null);input.onchange=async()=>{try{if(!input.files[0])return resolve(null);const file=await uploadFile(input.files[0],{api:transferApi,scope:'assistant'});resolve({kind:'upload',id:file.id});}catch(e){toast(e.message);resolve(null);}};input.click();});
  const pdf=initializePdf({root:get('pdf'),mobile:true,api:{list:()=>call('pdf-list'),new:()=>call('pdf-new',null),action:p=>call('pdf-action',p),openRef:p=>call('pdf-open-ref',p),import:p=>call('pdf-import',p),exportFormat:p=>call('pdf-export-format',p),createFromFile:p=>call('pdf-create-from-file',p),compare:p=>call('pdf-compare',p)},pick:async()=>{const ref=await pickPdfUpload('.pdf');if(ref)await pdf.openRef(ref);return null;},upload:pickPdfUpload,download:ref=>downloadFile(ref,{api:transferApi,native}),close:()=>{get('pdf').hidden=true;},openExternal:url=>window.open(url,'_blank','noopener'),expand:()=>{},print:()=>toast('Download the PDF and choose Print on this phone.')});
  get('open-pdf').onclick=()=>{closeDrawer();get('pdf').hidden=false;void pdf.open().catch(e=>toast(e.message));};
  // Markdown, Photoshoot and official SDK apps: tiles follow what the PC has installed (state.nebulaApps).
  const addons=initializeAddonHosts({grid:document.querySelector('#drawer .tool-grid'),sheet:get('addon'),call,toast,chatId:()=>saved?.id,closeDrawer:()=>closeDrawer(),
    upload:file=>uploadFile(file,{api:transferApi,scope:'addon'}),download:ref=>downloadFile(ref,{api:transferApi,native}),readBytes:ref=>readFileBytes(ref,{api:transferApi})});

  // ---------- Connection ----------
  function toast(text, ms = 3500) {
    const box = get('toast');
    box.textContent = text;
    box.hidden = false;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { box.hidden = true; }, ms);
  }
  function linkState(text, bad = false) {
    get('link-state').textContent = text;
    get('link-state').classList.toggle('bad', bad);
  }
  function gate(title, text, { scan = false, retry = false } = {}) {
    get('gate').hidden = false;
    get('gate-title').textContent = title;
    get('gate-text').textContent = text;
    get('gate-scan').hidden = !(scan && native?.scan);
    get('gate-retry').hidden = !retry;
  }
  function pairingFromAddress() {
    const fragment = new URLSearchParams(location.hash.slice(1));
    const code = fragment.get('pair');
    if (code) history.replaceState(null, '', location.pathname);
    return code;
  }

  function connect() {
    clearTimeout(retryTimer);
    if (ws && ws.readyState <= 1) return;
    const pairCode = connect.pairCode;
    const device = store.read();
    if (!device && !pairCode) {
      gate('Connect to your PC', 'On your PC, open Nebula → Settings → Phone → Pair a phone, then scan the QR code with this app.', { scan: true });
      return;
    }
    linkState('Connecting…');
    const socket = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws');
    ws = socket;
    socket.onmessage = event => {
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      if (message.t === 'hello') {
        if (pairCode) socket.send(JSON.stringify({ t: 'pair', code: pairCode, device: deviceName() }));
        else socket.send(JSON.stringify({ t: 'auth', id: device.id, mac: window.gemmaSign(device.secret, message.nonce) }));
      } else if (message.t === 'paired') {
        store.write({ id: message.id, secret: message.secret, pc: message.pc });
        connect.pairCode = null;
        onReady(message.pc);
        toast('Paired with ' + message.pc + '.');
      } else if (message.t === 'ready') onReady(message.pc);
      else if (message.t === 'result') {
        const pending = calls.get(message.id);
        if (!pending) return;
        calls.delete(message.id);
        if (message.ok) pending.resolve(message.value); else pending.reject(new Error(message.error));
      } else if (message.t === 'event') onEvent(message.event);
    };
    socket.onclose = event => {
      if (ws !== socket) return;
      ready = false;
      clearInterval(pingTimer);
      controls();
      get('assistant-send').disabled = true;
      for (const pending of calls.values()) pending.reject(new Error('The connection to your PC dropped.'));
      calls.clear();
      if (event.code === 4003) {
        store.clear();
        gate('This phone is not paired', 'It was removed on the PC, or the PC was reset. Pair it again from Settings → Phone on your PC.', { scan: true });
        return;
      }
      if (event.code === 4002) {
        connect.pairCode = null;
        gate('Pairing did not work', event.reason || 'Show a new QR code on the PC and scan it again.', { scan: true });
        return;
      }
      linkState('Reconnecting…', true);
      retryTimer = setTimeout(connect, retryDelay);
      retryDelay = Math.min(retryDelay * 2, 15000);
    };
  }
  // Android scanning can navigate within this same page. A fragment change does not reload the script.
  window.addEventListener('hashchange', () => {
    const code = pairingFromAddress();
    if (!code) return;
    connect.pairCode = code;
    ready = false;
    clearTimeout(retryTimer);
    clearInterval(pingTimer);
    const previous = ws;
    ws = null;
    previous?.close();
    for (const pending of calls.values()) pending.reject(new Error('Pairing with your PC again.'));
    calls.clear();
    retryDelay = 1000;
    connect();
  });
  function deviceName() {
    const match = navigator.userAgent.match(/Android [\d.]+; ([^;)]+)/);
    return match ? match[1].trim() : 'Phone';
  }
  async function onReady(pc) {
    ready = true;
    document.dispatchEvent(new Event('nebula-connected'));
    spelling.refresh();
    retryDelay = 1000;
    get('gate').hidden = true;
    linkState('Connected to ' + pc);
    get('pc-name').textContent = pc;
    clearInterval(pingTimer);
    pingTimer = setInterval(() => { if (ws?.readyState === 1) ws.send(JSON.stringify({ t: 'ping' })); }, 25000);
    try { render(await call('load')); await refreshAssistant(); } catch (error) { toast(error.message); }
  }
  function call(name, ...args) {
    if (!ready || ws?.readyState !== 1) return Promise.reject(new Error('Not connected to your PC.'));
    const id = nextId++;
    return new Promise((resolve, reject) => {
      calls.set(id, { resolve, reject });
      ws.send(JSON.stringify({ t: 'call', id, name, args }));
    });
  }
  function waitForConnection(signal){
    signal?.throwIfAborted();if(ready&&ws?.readyState===1)return Promise.resolve();ready=false;
    return new Promise((resolve,reject)=>{
      const finish=error=>{clearTimeout(timer);document.removeEventListener('nebula-connected',connected);signal?.removeEventListener('abort',aborted);error?reject(error):resolve();};
      const connected=()=>finish(),aborted=()=>finish(signal.reason||new DOMException('Upload cancelled.','AbortError'));
      const timer=setTimeout(()=>finish(Error('Could not reconnect to your PC. Check Tailscale, then select the file again.')),20000);
      document.addEventListener('nebula-connected',connected,{once:true});signal?.addEventListener('abort',aborted,{once:true});connect();
    });
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && (!ws || ws.readyState > 1)) { retryDelay = 1000; connect(); }
  });
  window.addEventListener('online', () => { retryDelay = 1000; connect(); });

  // ---------- Drawing ----------
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  const fileSize=bytes=>bytes>=1048576?(bytes/1048576).toFixed(1)+' MB':Math.ceil((bytes||0)/1024)+' KB';
  async function saveFile(ref,button){button.disabled=true;const label=button.textContent;try{const result=await downloadFile(ref,{api:transferApi,native,onProgress:(n,total)=>{button.textContent=Math.round(n/Math.max(total,1)*100)+'%';}});toast(native?'Saved '+result.name+' to Downloads/Nebula.':'Downloaded '+result.name);}catch(error){toast(error.message,6000);}finally{button.disabled=false;button.textContent=label;}}
  async function refreshChatFiles(){if(!saved)return;const chatId=saved.id,root=get('chat-file-list');try{const list=await call('chat-files',chatId);if(saved.id!==chatId)return;root.replaceChildren();for(const file of list)root.append(fileCard(file,file.ref));if(!list.length)root.append(el('p','note','Uploads, generated images and linked output files will appear here.'));}catch(error){toast(error.message);}}
  function fileCard(file,ref){const card=el('div','file-card');card.append(el('strong','',file.name),el('span','note',file.size===undefined?'Saved on PC':fileSize(file.size)));const actions=el('div','actions'),download=el('button','',native?'Save to phone':'Download');download.type='button';download.onclick=()=>void saveFile(ref,download);const reveal=el('button','','Show on PC');reveal.type='button';reveal.onclick=()=>void call('file-reveal',ref).catch(e=>toast(e.message));actions.append(download,reveal);if(/\.pdf$/i.test(file.name)){const open=el('button','','Open in Margin PDF');open.type='button';open.onclick=()=>{get('pdf').hidden=false;void pdf.openRef(ref).catch(e=>toast(e.message));};actions.prepend(open);}card.append(actions);return card;}
  function theme(colors) {
    if (!colors) return;
    const root = document.documentElement.style;
    root.setProperty('--bg', colors.background);
    root.setProperty('--surface', colors.surface);
    root.setProperty('--accent', colors.accent);
    const light = luminance(colors.background) > 0.5;
    document.documentElement.toggleAttribute('data-light', light);
    root.setProperty('--on-accent', luminance(colors.accent) > 0.45 ? '#111' : '#fff');
    native?.setBarColor?.(colors.surface);
  }
  function luminance(hex) {
    const value = parseInt(String(hex).slice(1), 16);
    return (0.299 * (value >> 16 & 255) + 0.587 * (value >> 8 & 255) + 0.114 * (value & 255)) / 255;
  }
  const nearBottom = () => { const box = get('messages'); return box.scrollHeight - box.scrollTop - box.clientHeight < 120; };
  const toBottom = () => { const box = get('messages'); box.scrollTop = box.scrollHeight; };

  function render(state) {
    get('open-pdf').hidden=state.nebulaApps?.pdf===false;addons.render(state.nebulaApps);
    if(saved&&saved.id!==state.id){chatUpload?.abort();files=[];attachments=[];renderChips();}
    saved = state;
    theme(state.colors);
    get('chat-title').textContent = state.title || 'New chat';
    get('model').value = state.useCpuModel ? 'qwen' : state.useFast ? 'fast' : 'smart';
    get('model').title = state.model;
    for (const option of get('model').options) option.title = state.models?.[option.value] || option.text;
    if (!terminals) terminals = initializeTerminalTabs({
      state: () => saved, onResize: () => {}, separateSessions: true,
      api: { terminal: (command,mode,id) => call('terminal',command,mode,id,saved.id),
        stopTerminal: id => call('stop-terminal',id,saved.id), closeTerminalTab: id => call('close-terminal-tab',id,saved.id) }
    }); else terminals.refresh();
    get('folder').textContent = state.folder ? 'Folder: ' + state.folder : 'No folder yet. Gemma makes one for the first task.';
    get('undo').disabled = !state.undoCount;
    const box = get('messages');
    for (const node of box.querySelectorAll('.msg, .approval')) node.remove();
    live = null;
    get('empty').hidden = state.messages.length > 0;
    for (const entry of state.messages) box.append(messageNode(entry));
    runChat = state.running;
    if (state.running && state.running === state.id) {
      liveBubble();
      for (const card of state.pendingApprovals ?? []) approval(card);
    }
    renderChats();
    renderSkills();
    controls();
    toBottom();
  }
  function messageNode(entry) {
    const node = el('div', 'msg ' + (entry.role === 'user' ? 'user' : 'assistant'));
    if (entry.role === 'user') {
      node.textContent = (entry.skill ? '/' + entry.skill + ' ' : '') + entry.content;
      const notes = [entry.imageMode ? (entry.imageDirect ? 'Image · Direct' : 'Image') : '', entry.attachments ? entry.attachments + ' image' + (entry.attachments > 1 ? 's' : '') : '',
        ...(entry.files ?? [])].filter(Boolean);
      if (notes.length) node.append(el('div', 'meta', notes.join(' · ')));
      for(const file of entry.uploadedFiles||[])node.append(fileCard(file,{kind:'upload',id:file.id}));
      return node;
    }
    if (entry.thinking) {
      const details = el('details', 'thinking');
      details.append(el('summary', '', 'Thinking'), el('div', '', entry.thinking));
      node.append(details);
    }
    if (entry.tools?.length) {
      const tools = el('div', 'tools');
      for (const tool of entry.tools) tools.append(el('span', tool.ok ? '' : 'bad', tool.name + (tool.target ? ' · ' + tool.target : '')));
      node.append(tools);
    }
    const body = el('div', 'body');
    body.innerHTML = markdown.render(String(entry.content ?? ''));
    node.append(body);
    if (entry.generated?.length) node.append(images(saved?.id, entry.generated));
    return node;
  }
  function images(chatId, list) {
    const grid = el('div', 'images');
    for (const item of list) {
      const figure = el('figure');
      const image = el('img');
      image.alt = item.prompt ?? 'Generated image';
      figure.append(image);
      void call('image-data', chatId, item.name).then(data => { image.src = data; }).catch(() => { image.alt = 'Image unavailable'; });
      {
        const caption = el('figcaption');
        const save = el('button', '', native?'Save to phone':'Download');
        save.type = 'button';
        save.addEventListener('click', () => {
          void saveFile({kind:'image',chatId,name:item.name},save);
        });
        caption.append(save);
        figure.append(caption);
      }
      grid.append(figure);
    }
    return grid;
  }
  function liveBubble() {
    if (live) return live;
    const node = el('div', 'msg assistant live');
    const thinking = el('details', 'thinking');
    const thought = el('div');
    thinking.append(el('summary', '', 'Thinking'), thought);
    thinking.hidden = true;
    const tools = el('div', 'tools');
    const body = el('div', 'body');
    const status = el('div', 'status', 'Waiting for Gemma…');
    node.append(thinking, tools, body, status);
    get('messages').append(node);
    get('empty').hidden = true;
    live = { node, thinking, thought, tools, body, status, source: '', mark: null, timer: null };
    return live;
  }
  function paint(bubble) {
    if (bubble.timer) return;
    bubble.timer = setTimeout(() => {
      bubble.timer = null;
      const stick = nearBottom();
      bubble.body.innerHTML = markdown.render(bubble.source);
      if (stick) toBottom();
    }, 80);
  }
  function approval(card) {
    if (document.querySelector('.approval[data-id="' + CSS.escape(card.id) + '"]')) return;
    const node = el('div', 'approval');
    node.dataset.id = card.id;
    node.append(el('h4', '', card.title || ('Allow ' + card.name + '?')));
    if (card.detail) node.append(el('pre', '', String(card.detail).slice(0, 6000)));
    const row = el('div', 'row');
    const answer = decision => async () => {
      for (const button of row.querySelectorAll('button')) button.disabled = true;
      try { await call('approval-response', card.id, decision); } catch (error) { toast(error.message); for (const button of row.querySelectorAll('button')) button.disabled = false; }
    };
    const choices = card.office ? [['Allow', 'once', 'allow'], ['Deny', 'deny', '']] : [['Allow once', 'once', 'allow'], ...(!card.alwaysAsk ? [[card.alwaysLabel || 'Always allow', 'always', '']] : []), ['Deny', 'deny', '']];
    for (const [label, decision, className] of choices) {
      const button = el('button', className, label);
      button.type = 'button';
      button.addEventListener('click', answer(decision));
      row.append(button);
    }
    node.append(row);
    const stick = nearBottom();
    get('messages').insertBefore(node, live?.node ?? null);
    if (stick) toBottom();
    navigator.vibrate?.(60);
  }
  function renderChats() {
    const list = get('chat-list');
    list.replaceChildren();
    for (const chat of saved.chats) {
      const row = el('div', 'chat-item' + (chat.id === saved.id ? ' active' : ''));
      const open = el('button', '', chat.title || 'New chat');
      open.type = 'button';
      open.addEventListener('click', async () => {
        closeDrawer();
        if (chat.id === saved.id) return;
        try { render(await call('switch-chat', chat.id)); } catch (error) { toast(error.message); }
      });
      const remove = el('button', 'delete');
      remove.innerHTML = "<svg viewBox=\"0 0 24 24\" width=\"22\" height=\"22\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\" width=\"18\" height=\"18\"><path d=\"M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13\"/></svg>";
      remove.type = 'button';
      remove.setAttribute('aria-label', 'Delete ' + (chat.title || 'chat'));
      remove.addEventListener('click', async () => {
        if (!confirm('Delete “' + (chat.title || 'New chat') + '”? This cannot be undone.')) return;
        try { render(await call('delete-chat-confirmed', chat.id)); } catch (error) { toast(error.message); }
      });
      row.append(open, remove);
      list.append(row);
    }
  }
  function renderSkills() {
    const select = get('skill');
    const keep = skill;
    select.replaceChildren(new Option('Automatic', ''));
    for (const entry of saved.skills ?? []) select.append(new Option(entry.name, entry.name));
    select.value = (saved.skills ?? []).some(entry => entry.name === keep) ? keep : '';
    skill = select.value;
  }
  function renderChips() {
    const box = get('chips');
    box.replaceChildren();
    const chip = (text, remove) => {
      const node = el('span', 'chip', text);
      const close = el('button', '', '✕');
      close.type = 'button';
      close.setAttribute('aria-label', 'Remove ' + text);
      close.addEventListener('click', remove);
      node.append(close);
      box.append(node);
    };
    if (skill) chip('/' + skill, () => { skill = ''; get('skill').value = ''; renderChips(); });
    attachments.forEach((item, index) => chip('🖼 ' + item.name, () => { attachments.splice(index, 1); renderChips(); }));
    files.forEach((item, index) => chip('📄 ' + item.name, () => { files.splice(index, 1); renderChips(); }));
  }
  function controls() {
    const busy = Boolean(runChat);
    get('send').hidden = busy && runChat === saved?.id;
    get('stop').hidden = !(busy && runChat === saved?.id);
    get('send').disabled = busy || !ready || !!chatUpload;
    get('attach').disabled = !!chatUpload;
    get('model').disabled = busy || !ready;
    get('image-mode').setAttribute('aria-pressed', String(imageMode));
    get('direct').hidden = !imageMode;
    get('direct').setAttribute('aria-pressed', String(direct));
    get('prompt').placeholder = imageMode ? (direct ? 'Describe the image (sent as written)' : 'Describe the image…') : 'Message ' + (saved?.useCpuModel ? 'Qwen' : 'Gemma');
    get('mic').hidden = !native?.startRecording;
    get('mic').setAttribute('aria-pressed', String(recording));
  }

  // ---------- Events from the PC ----------
  function onEvent(event) {
    const here = saved && event.chatId === undefined ? true : saved && event.chatId === saved.id;
    switch (event.type) {
      case 'pdf-changed': if(!get('pdf').hidden)void pdf.refresh().catch(e=>toast(e.message));break;
      case 'run':
        if (event.phase === 'start') {
          runChat = event.chatId;
          if (saved && event.chatId === saved.id) {
            get('messages').append(messageNode({ role: 'user', content: event.prompt, skill: event.options.skill, imageMode: event.options.image, imageDirect: event.options.direct, attachments: event.options.attachments }));
            liveBubble();
            toBottom();
          } else toast('Gemma started a task in another chat.');
        } else {
          runChat = null;
          if (live?.timer) clearTimeout(live.timer);
          void call('load').then(render).catch(() => {});
          if (document.visibilityState !== 'visible') navigator.vibrate?.(120);
        }
        controls();
        break;
      case 'sync':
        if (event.source !== 'phone' && !runChat) void call('load').then(render).catch(() => {});
        break;
      case 'delta':
        if (!runChat || runChat !== saved?.id) break;
        if (event.thinking) { const bubble = liveBubble(); bubble.thinking.hidden = false; bubble.thought.textContent += event.thinking; bubble.status.textContent = 'Thinking…'; }
        if (event.content) { const bubble = liveBubble(); bubble.source += event.content; bubble.status.textContent = 'Writing…'; paint(bubble); }
        break;
      case 'step':
        if (runChat === saved?.id && live) {
          if (event.step > 0 && live.source && !live.source.endsWith('\n\n')) live.source += '\n\n';
          live.mark = { source: live.source.length, thought: live.thought.textContent.length };
        }
        break;
      case 'retry':
        if (live?.mark) { live.source = live.source.slice(0, live.mark.source); live.thought.textContent = live.thought.textContent.slice(0, live.mark.thought); paint(live); }
        break;
      case 'tool':
        if (runChat === saved?.id && !String(event.name).startsWith('context_')) {
          const bubble = liveBubble();
          bubble.tools.append(el('span', event.result.ok ? '' : 'bad', event.name + (event.target ? ' · ' + event.target : '')));
          bubble.status.textContent = event.name + (event.result.ok ? ' ✓' : ' ✗ ' + (event.result.error ?? ''));
        }
        break;
      case 'status': case 'index':
        if (runChat === saved?.id && live) live.status.textContent = event.type === 'index' ? 'Indexing the folder… ' + event.done + ' / ' + event.total : event.text;
        break;
      case 'image':
        if (here && live) { const stick = nearBottom(); live.node.insertBefore(images(event.chatId, [event]), live.status); if (stick) toBottom(); }
        break;
      case 'approval':
        if (event.scope === 'assistant') void refreshAssistant();
        else approval(event);
        break;
      case 'approval-closed':
        document.querySelector('.approval[data-id="' + CSS.escape(event.id) + '"]')?.remove();
        if (!get('assistant').hidden) void refreshAssistant();
        break;
      case 'office-badge':
        get('office-badge').hidden = !event.count;
        get('office-badge').textContent = event.count > 9 ? '9+' : String(event.count ?? '');
        break;
      case 'office-result':
        if (saved && event.chatId === saved.id) { get('messages').insertBefore(messageNode({ role: 'assistant', content: event.content }), live?.node ?? null); toBottom(); }
        else toast('Agent Office finished a task for “' + event.title + '”.');
        break;
      case 'skills':
        if (saved) { saved.skills = event.skills; renderSkills(); }
        break;
      case 'terminal':
        terminals?.event(event);
        break;
      case 'files':
        if(!get('chat-files').hidden)void refreshChatFiles();
        break;
      case 'assistant-event':
        if (event.kind === 'progress') get('assistant-status').textContent = event.text;
        else void refreshAssistant();
        break;
      case 'pc-assistant-state': case 'desktop-reminder': case 'reminders-deleted':
        void refreshAssistant();
        break;
    }
  }

  // ---------- Actions ----------
  get('composer').addEventListener('submit', async event => {
    event.preventDefault();
    let text = get('prompt').value.trim();
    if (!text || runChat || !ready || chatUpload) return;
    let chosen = skill;
    const slash = text.match(/^\/([a-z][a-z0-9-]{1,39})\s+([\s\S]+)$/);
    if (slash && saved.skills.some(entry => entry.name === slash[1])) { chosen = slash[1]; text = slash[2]; }
    const sendingImages = attachments.map(item => item.data);
    const sendingUploads = [...files];
    const sendingChat = saved.id;
    get('prompt').value = '';
    autosize();
    attachments = [];
    files = [];
    skill = '';
    get('skill').value = '';
    renderChips();
    try {
      await call('ask', text, false, false, sendingImages, { image: imageMode, direct: imageMode && direct, skill: chosen, uploadIds:sendingUploads.map(f=>f.id) });
    } catch (error) {
      toast(error.message, 6000);
      if (!get('prompt').value) get('prompt').value = text;
      if(saved.id===sendingChat){files=sendingUploads;renderChips();}
    }
  });
  get('prompt').addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && matchMedia('(pointer: fine)').matches) { event.preventDefault(); get('composer').requestSubmit(); }
  });
  function autosize() { const box = get('prompt'); box.style.height = 'auto'; box.style.height = Math.min(box.scrollHeight, innerHeight * 0.4) + 'px'; }
  get('prompt').addEventListener('input', autosize);
  get('stop').addEventListener('click', () => void call('cancel').catch(error => toast(error.message)));
  get('model').addEventListener('change', async event => {
    const choice = event.target.value;
    get('model').disabled = true;
    try { render(await call('use-model', choice === 'qwen' ? 'qwen' : choice === 'fast')); toast('Using ' + (choice === 'qwen' ? 'Qwen' : choice === 'fast' ? 'Fast' : 'Smart')); }
    catch (error) { get('model').value = saved.useCpuModel ? 'qwen' : saved.useFast ? 'fast' : 'smart'; toast(error.message); }
    finally { controls(); }
  });
  get('image-mode').addEventListener('click', () => { imageMode = !imageMode; if (!imageMode) direct = false; controls(); });
  get('direct').addEventListener('click', () => { direct = !direct; controls(); });
  get('skill').addEventListener('change', event => { skill = event.target.value; renderChips(); });
  get('attach').addEventListener('click', () => get('file').click());
  get('file').addEventListener('change', async event => {
    const chosen=[...event.target.files],chatId=saved.id;event.target.value='';if(chatUpload)return;chatUpload=new AbortController();get('chat-upload-row').hidden=false;get('chat-upload-status').textContent='Preparing upload…';controls();
    try{for(const file of chosen){if(files.length>=8)throw Error('Attach up to 8 files.');const uploaded=await uploadFile(file,{api:transferApi,scope:'chat',chatId,signal:chatUpload.signal,onProgress:(n,total)=>{get('chat-upload-status').textContent=file.name+' · '+Math.round(n/Math.max(total,1)*100)+'%';}});if(saved.id===chatId){files.push(uploaded);renderChips();}}}
    catch(error){toast(error.name==='AbortError'?'Upload cancelled.':error.message,6000);}
    finally{chatUpload=null;get('chat-upload-row').hidden=true;controls();}
  });
  get('chat-upload-cancel').onclick=()=>chatUpload?.abort();
  get('mic').addEventListener('click', async () => {
    if (!recording) {
      if (!native.startRecording()) { toast('The microphone is not available. Allow it for Nebula in Android settings.'); return; }
      recording = true;
      controls();
      toast('Listening… tap the mic again when you are done.', 60000);
      return;
    }
    recording = false;
    controls();
    const wav = native.stopRecording();
    if (!wav) { toast('Nothing was recorded.'); return; }
    toast('Transcribing on your PC…', 60000);
    try {
      const result = await call('voice-transcribe', wav);
      if (result.text) { const box = get('prompt'); box.value = (box.value ? box.value + ' ' : '') + result.text; autosize(); toast('Done.', 1200); }
      else toast(result.note || 'No speech was heard.');
    } catch (error) { toast(error.message); }
  });
  async function openOffice() {
    closeDrawer();
    toast('Opening Agent Office…', 20000);
    try {
      await call('office-start');
      const { url } = await call('office-ticket');
      location.href = url;
    } catch (error) { toast(error.message, 6000); }
  }
  get('office').addEventListener('click', openOffice);
  get('menu-office').addEventListener('click', openOffice);
  // Drawer
  const closeDrawer = () => { get('drawer').hidden = true; };
  get('menu').addEventListener('click', () => { get('drawer').hidden = false; });
  get('drawer-close').addEventListener('click', closeDrawer);
  get('drawer').addEventListener('click', event => { if (event.target === get('drawer')) closeDrawer(); });
  get('new-chat').addEventListener('click', async () => { closeDrawer(); try { render(await call('new-chat')); } catch (error) { toast(error.message); } });
  get('undo').addEventListener('click', async () => {
    if (!confirm('Put back the files the last task changed in this chat?')) return;
    try { render(await call('undo')); closeDrawer(); } catch (error) { toast(error.message); }
  });
  get('clear').addEventListener('click', async () => {
    if (!confirm('Clear all messages in this chat?')) return;
    try { render(await call('clear')); terminals?.refresh(true); closeDrawer(); } catch (error) { toast(error.message); }
  });
  get('forget').addEventListener('click', () => {
    if (!confirm('Forget this PC? You will need to scan a new QR code to connect again.')) return;
    store.clear();
    ws?.close();
    if (native?.forget) native.forget();
    else location.reload();
  });
  // The same tabs component as desktop; phone tabs own independent shell sessions.
  get('open-terminal').addEventListener('click', () => { closeDrawer(); get('terminal').hidden = false; terminals?.refresh(); });
  get('open-chat-files').onclick=()=>{closeDrawer();get('chat-files').hidden=false;void refreshChatFiles();};
  get('chat-files-close').onclick=()=>{get('chat-files').hidden=true;};get('chat-files-refresh').onclick=refreshChatFiles;
  get('terminal-close').addEventListener('click', () => { if(get('terminal-add-menu').matches(':popover-open'))get('terminal-add-menu').hidePopover();get('terminal').hidden = true;get('menu').focus(); });
  // PC Assistant shares the desktop's history, approvals and reminder inbox.
  const assistantAction = async action => { try { return await action(); } catch (error) { get('assistant-status').textContent = error.message; toast(error.message); } };
  function renderAssistant(state) {
    assistantState = state;
    const root = get('assistant-messages'), stick = root.scrollHeight - root.scrollTop - root.clientHeight < 100;
    root.replaceChildren();
    if (!state.messages?.length) root.append(el('p','note','Control apps, search your PC, or set reminders. This is the same Assistant as on desktop Nebula.'));
    for (const message of state.messages || []) {
      const item = el('article','msg ' + message.role);
      item.append(el('div','meta',message.role === 'user' ? 'You' : 'PC Assistant'),el('div','assistant-content',message.content));
      if (message.at) item.append(el('time','meta',new Date(message.at).toLocaleString()));
      for(const file of message.attachments||[])item.append(fileCard(file,{kind:'upload',id:file.id}));
      for (const file of message.outputs || []) {
        item.append(fileCard(file,{kind:'conversion',id:file.id}));
        if (file.hasPreview) { const preview = el('button','','Preview'); preview.type='button'; preview.onclick = () => void assistantAction(async()=>{const image=el('img','assistant-preview');image.alt=file.name;image.src=await call('conversion-preview',file.id);preview.replaceWith(image);}); item.append(preview); }
      }
      root.append(item);
    }
    if (stick) root.scrollTop = root.scrollHeight;
    get('assistant-model').textContent = 'CPU · ' + (state.status?.state || 'off');
    get('assistant-enable-row').hidden = state.enabled !== false;
    get('assistant-enable').disabled = !!state.busy;
    get('assistant-send').disabled = !!state.busy || assistantSending || !!assistantUpload || !ready;
    get('assistant-add-files').disabled=!!state.busy||!!assistantUpload;
    get('assistant-stop').hidden = !state.busy;
    get('assistant-clear').disabled = !!state.busy;
    if (!state.busy) get('assistant-status').textContent = state.error || '';
    const approvals = get('assistant-approvals'); approvals.replaceChildren();
    for (const card of state.pendingApprovals || []) {
      const node=el('div','approval');node.append(el('h4','',card.title||card.name),el('pre','',card.detail||''));
      const row=el('div','row');
      for (const [label,value] of [['Allow once','once'],...(!card.alwaysAsk?[['Always allow','always']]:[]),['Deny','deny']]) {
        const button=el('button','',label);button.type='button';button.onclick=()=>void assistantAction(async()=>{for(const b of row.querySelectorAll('button'))b.disabled=true;try{await call('approval-response',card.id,value);await refreshAssistant();}catch(error){for(const b of row.querySelectorAll('button'))b.disabled=false;throw error;}});row.append(button);
      }
      node.append(row);approvals.append(node);
    }
    const reminders=get('assistant-notifications');reminders.replaceChildren();
    const actionButton=(label,action)=>{const b=el('button','',label);b.type='button';b.onclick=()=>void assistantAction(async()=>{b.disabled=true;try{renderAssistant(await action());}finally{b.disabled=false;}});return b;};
    const upcoming=[...(state.upcoming?.timers||[]).map(n=>({...n,kind:'timer'})),...(state.upcoming?.events||[]).map(n=>({...n,kind:'event'}))].sort((a,b)=>a.due-b.due);
    if(upcoming.length)reminders.append(el('h3','','Upcoming'));
    for(const n of upcoming){const item=el('article','reminder');item.append(el('strong','',n.title),el('p','note',new Date(n.due).toLocaleString()),actionButton('Delete '+(n.kind==='timer'?'timer':'event'),()=>call('assistant-reminder-delete',n.kind,n.id)));reminders.append(item);}
    const history=state.notifications||[];
    if(history.length){reminders.append(el('h3','','History'),actionButton('Delete history',async()=>{if(!confirm('Delete all reminder history?'))return assistantState;return call('assistant-reminder-delete','history');}));}
    for(const n of history){const item=el('article','reminder'+(!n.read?' unread':''));const actions=el('div','actions');actions.append(actionButton(n.read?'Read':'Dismiss',()=>call('assistant-notification-read',n.id)),actionButton('Snooze 10 min',()=>call('assistant-notification-snooze',n.id,600)),actionButton('Delete',()=>call('assistant-reminder-delete','notification',n.id)));item.append(el('strong','',n.title),el('p','note',(n.missed?'Missed · ':'')+new Date(n.due).toLocaleString()),actions);reminders.append(item);}
    if(!upcoming.length&&!history.length)reminders.append(el('p','note','No reminders yet. Ask the Assistant to set a timer or calendar reminder.'));
    const unread=history.filter(n=>!n.read).length;get('assistant-badge').hidden=!unread;get('assistant-badge').textContent=unread>9?'9+':String(unread);
  }
  async function refreshAssistant() {
    if(!ready)return;
    if(assistantRefreshing){assistantAgain=true;return;}
    assistantRefreshing=true;
    try {do{assistantAgain=false;renderAssistant(await call('assistant-state'));}while(assistantAgain&&ready);}
    catch(error){if(!get('assistant').hidden)get('assistant-status').textContent=error.message;}
    finally{assistantRefreshing=false;}
  }
  async function openAssistant(){closeDrawer();get('assistant').hidden=false;await refreshAssistant();get('assistant-messages').scrollTop=get('assistant-messages').scrollHeight;}
  get('open-assistant').onclick=openAssistant;get('menu-assistant').onclick=openAssistant;
  get('assistant-close').onclick=()=>{get('assistant').hidden=true;get('open-assistant').focus();};
  for(const b of document.querySelectorAll('[data-assistant-tab]'))b.onclick=()=>{for(const p of document.querySelectorAll('[data-assistant-pane]'))p.hidden=p.dataset.assistantPane!==b.dataset.assistantTab;for(const button of document.querySelectorAll('[data-assistant-tab]'))button.setAttribute('aria-selected',String(button===b));};
  function renderAssistantFiles(){const root=get('assistant-files');root.replaceChildren();for(const file of assistantFiles){const chip=el('span','chip',file.name);const remove=el('button','','×');remove.type='button';remove.setAttribute('aria-label','Remove '+file.name);remove.onclick=()=>{assistantFiles=assistantFiles.filter(f=>f.id!==file.id);renderAssistantFiles();};chip.append(remove);root.append(chip);}}
  get('assistant-add-files').onclick=()=>get('assistant-file').click();
  get('assistant-file').onchange=async event=>{const chosen=[...event.target.files];event.target.value='';if(assistantUpload)return;assistantUpload=new AbortController();get('assistant-upload-cancel').hidden=false;get('assistant-upload-status').textContent='Preparing upload…';get('assistant-add-files').disabled=true;get('assistant-send').disabled=true;
    try{for(const file of chosen){if(assistantFiles.length>=10)throw Error('Attach up to 10 files.');assistantFiles.push(await uploadFile(file,{api:transferApi,scope:'assistant',signal:assistantUpload.signal,onProgress:(n,total)=>{get('assistant-upload-status').textContent=file.name+' · '+Math.round(n/Math.max(total,1)*100)+'%';}}));renderAssistantFiles();}}
    catch(error){toast(error.name==='AbortError'?'Upload cancelled.':error.message,6000);}finally{assistantUpload=null;get('assistant-upload-cancel').hidden=true;get('assistant-upload-status').textContent='';get('assistant-add-files').disabled=!!assistantState?.busy;get('assistant-send').disabled=!!assistantState?.busy||!ready;}};
  get('assistant-upload-cancel').onclick=()=>assistantUpload?.abort();
  get('assistant-form').onsubmit=event=>{event.preventDefault();const text=get('assistant-prompt').value.trim();if(!text||assistantState?.busy||assistantSending||assistantUpload||!ready)return;get('assistant-prompt').value='';assistantSending=true;get('assistant-send').disabled=true;const ids=assistantFiles.map(f=>f.id);void assistantAction(async()=>{try{const result=await call('assistant-ask',text,{fileIds:ids});renderAssistant(result);if(result.messages?.at(-1)?.outputs?.length){assistantFiles=[];renderAssistantFiles();}}catch(error){if(!get('assistant-prompt').value)get('assistant-prompt').value=text;throw error;}finally{assistantSending=false;get('assistant-send').disabled=!!assistantState?.busy||!ready;}});};
  get('assistant-stop').onclick=()=>void assistantAction(()=>call('assistant-cancel'));
  get('assistant-clear').onclick=()=>{if(confirm('Clear the shared PC Assistant chat?'))void assistantAction(async()=>renderAssistant(await call('assistant-clear')));};
  get('assistant-enable').onclick=()=>void assistantAction(async()=>renderAssistant(await call('pc-assistant-enabled',true)));
  get('assistant-read-all').onclick=()=>void assistantAction(async()=>renderAssistant(await call('assistant-notification-read',null)));
  for(const slot of document.querySelectorAll('[data-copy-icon]'))slot.append(get(slot.dataset.copyIcon).querySelector('svg').cloneNode(true));
  // Gate
  get('gate-scan').addEventListener('click', () => native?.scan());
  get('gate-retry').addEventListener('click', () => { get('gate').hidden = true; retryDelay = 1000; connect(); });
  // Android back button closes the drawer or a sheet first (the app calls this).
  window.gemmaBack = () => {
    if (!get('pdf').hidden) { get('pdf').hidden = true; return true; }
    if (!get('chat-files').hidden) { get('chat-files').hidden = true; return true; }
    if (addons.back()) return true;
    if (get('terminal-add-menu').matches(':popover-open')) { get('terminal-add-menu').hidePopover(); return true; }
    if (!get('assistant').hidden) { get('assistant').hidden = true; return true; }
    if (!get('terminal').hidden) { get('terminal').hidden = true; return true; }
    if (!get('drawer').hidden) { closeDrawer(); return true; }
    return false;
  };

  connect.pairCode = pairingFromAddress();
  controls();
  connect();
})();
