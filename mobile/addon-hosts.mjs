// Add-ons on the phone: Margin Markdown, Margin Photoshoot and official SDK apps (Blender Studio) in full-screen
// sheets. Each editor runs on its own origin (served by the PC's phone bridge), so it never shares storage with
// this page. This is the phone's side of the same postMessage protocols the desktop hosts speak (margin-ui.mjs,
// photoshoot-ui.mjs, nebula-sdk-ui.mjs), with PC dialogs replaced: files are picked on the phone, saved as copies
// on the PC, and offered back with Save to phone.
const markdownTypes = '.md,.markdown,.mdown,.mkd,text/markdown';
const imageTypes = 'image/png,image/jpeg,image/webp,image/gif,image/bmp,image/avif';
const maxImages = 10, maxImageBytes = 64 * 1024 * 1024;
const sessionLifetime = 11 * 60 * 60 * 1000; // renewed before the bridge's 12-hour app session ends
const clean = error => String(error?.message || error);
// randomUUID needs a secure context; this page is plain HTTP inside Tailscale.
const uuid = () => crypto.randomUUID?.() ?? (([...b]) => (b[6] = b[6] & 15 | 64, b[8] = b[8] & 63 | 128, b.map((x, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + x.toString(16).padStart(2, '0')).join('')))(crypto.getRandomValues(new Uint8Array(16)));

/** Choose files on the phone; resolves [] when cancelled. */
function choose(accept, multiple = false) {
  return new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file'; input.accept = accept; input.multiple = multiple;
    input.oncancel = () => resolve([]);
    input.onchange = () => resolve([...input.files]);
    input.click();
  });
}

export function initializeAddonHosts({ grid, sheet, call, toast, upload, download, readBytes, chatId, closeDrawer }) {
  const title = sheet.querySelector('.addon-title'), frames = sheet.querySelector('.addon-frames'), note = sheet.querySelector('.addon-note');
  const hosts = new Map(); // key -> {frame, origin, ...}
  let active = null, apps = {}, appSession = null;

  const show = key => {
    active = key;
    for (const [other, host] of hosts) host.frame.hidden = other !== key;
    const host = hosts.get(key);
    title.textContent = host?.title || '';
    sheet.classList.toggle('addon-own-header', Boolean(host?.ownHeader));
    note.hidden = true;
    sheet.hidden = false;
  };
  const close = () => { sheet.hidden = true; note.hidden = true; };
  sheet.querySelector('.addon-close').onclick = close;

  /** A PC copy was saved: offer it on the phone. */
  function offer(text, ref) {
    note.replaceChildren();
    const label = document.createElement('span'), button = document.createElement('button'), dismiss = document.createElement('button');
    label.textContent = text;
    button.type = 'button'; button.textContent = 'Save to phone';
    button.onclick = async () => {
      button.disabled = true;
      try { await download(await ref()); note.hidden = true; } catch (error) { toast(clean(error)); button.disabled = false; }
    };
    dismiss.type = 'button'; dismiss.className = 'icon'; dismiss.textContent = '×'; dismiss.setAttribute('aria-label', 'Dismiss');
    dismiss.onclick = () => { note.hidden = true; };
    note.append(label, button, dismiss);
    note.hidden = false;
  }

  function frameFor(key, { src, origin, title: name, ownHeader, sandbox = 'allow-scripts allow-same-origin allow-modals' }) {
    let host = hosts.get(key);
    if (host && host.src === src) return host;
    host?.frame.remove();
    const frame = document.createElement('iframe');
    frame.title = name; frame.setAttribute('sandbox', sandbox);
    frame.setAttribute('allow', "camera 'none'; microphone 'none'; geolocation 'none'");
    frame.src = src;
    frames.append(frame);
    host = { frame, origin, src, title: name, ownHeader };
    hosts.set(key, host);
    return host;
  }

  // ---------- Margin Markdown ----------
  // The desktop theme points Margin's logo at nebula-margin://; here it is served beside the page. Phones are
  // always narrow, so Margin's compact header (icon buttons) applies up to 480px, not only below 380px.
  const phoneMarginCss = css => !css ? css : css.replaceAll('nebula-margin://app/', apps.editors + '/margin/') +
    '@media(max-width:480px){body>header{padding:10px 8px;gap:6px}.brand{gap:6px}.brand .mark{width:28px;height:24px}.brand strong{font-size:17px}body>header .actions{gap:4px}body>header .actions button{display:grid;place-items:center;width:30px;height:32px;padding:0}.margin-control-label{display:none}.margin-compact-icon{display:grid;place-items:center}}';
  function openMarkdown() {
    const host = frameFor('markdown', { src: apps.editors + '/margin/index.html', origin: apps.editors, title: 'Margin', ownHeader: true });
    host.send ??= data => host.frame.contentWindow?.postMessage({ nebulaMargin: true, ...data }, host.origin);
    show('markdown');
  }
  async function marginRequest(host, data) {
    switch (data.action) {
      case 'pick': {
        const [file] = await choose(markdownTypes);
        if (!file) return null;
        const uploaded = await upload(file);
        const doc = await call('margin-open-upload', { kind: 'upload', id: uploaded.id });
        host.docId = doc.id;
        return doc;
      }
      case 'save': {
        const doc = await call('margin-save-copy', { name: data.name, text: data.text });
        host.docId = doc.id;
        offer('Saved on the PC as ' + doc.name, () => call('margin-download-ref', doc.id));
        return doc;
      }
      case 'save-file': {
        const doc = await call('margin-save', { id: data.docId, text: data.text });
        offer('Saved ' + doc.name + ' on the PC', () => call('margin-download-ref', doc.id));
        return doc;
      }
      case 'spelling': return call('spell-word', data.word);
      case 'writing-review': return call('writing-review', data.payload);
      case 'writing-cancel': return call('writing-cancel', data.job);
      default: throw Error('Unknown Margin action.');
    }
  }
  async function marginLink(host, href) {
    if (/^https?:\/\//i.test(href)) { window.open(href, '_blank', 'noopener'); return; }
    try {
      const doc = await call('margin-open', { target: href, chatId: chatId(), ...(host.docId ? { baseId: host.docId } : {}) });
      host.docId = doc.id;
      host.send({ type: 'open', id: uuid(), document: doc });
    } catch (error) { toast(clean(error)); }
  }

  // ---------- Margin Photoshoot ----------
  function openPhotoshoot() {
    const host = frameFor('photoshoot', { src: apps.editors + '/photoshoot/index.html', origin: apps.editors, title: 'Photoshoot', ownHeader: true });
    host.send ??= (data, transfer) => host.frame.contentWindow?.postMessage({ nebulaPhotoshoot: true, ...data }, host.origin, transfer);
    show('photoshoot');
  }
  /** Bytes the editor sent, as a file the PC can receive through the chunked upload. */
  const asFile = (bytes, name) => new File([bytes], name || 'photo.png');
  async function photoshootRequest(data) {
    switch (data.action) {
      case 'pick': {
        const files = await choose(imageTypes, true);
        if (!files.length) return null;
        if (files.length > maxImages) throw Error(`Choose up to ${maxImages} images at a time.`);
        for (const file of files) if (file.size > maxImageBytes) throw Error(file.name + ' is larger than 64 MB.');
        return { files: await Promise.all(files.map(async file => ({ name: file.name, type: file.type, bytes: new Uint8Array(await file.arrayBuffer()) }))) };
      }
      case 'export': {
        const uploaded = await upload(asFile(data.bytes, data.name));
        const saved = await call('photoshoot-export-copy', { ref: { kind: 'upload', id: uploaded.id }, name: data.name, format: data.format });
        offer('Saved on the PC as ' + saved.name, async () => saved.ref);
        return { path: saved.name };
      }
      case 'remove-background': {
        const uploaded = await upload(asFile(data.bytes, 'photo.png'));
        const ref = await call('photoshoot-remove-background-ref', { kind: 'upload', id: uploaded.id });
        return { bytes: await readBytes(ref) };
      }
      case 'cancel-background': return call('photoshoot-cancel-background');
      default: throw Error('Unknown Photoshoot action.');
    }
  }

  // ---------- Official SDK apps (Blender Studio) ----------
  const rewrite = (value, appId, base) => {
    const prefix = 'nebula-app://' + appId + '/';
    if (typeof value === 'string') return value.startsWith(prefix) ? base + appId + '/' + value.slice(prefix.length) : value;
    if (Array.isArray(value)) return value.map(item => rewrite(item, appId, base));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, rewrite(item, appId, base)]));
    return value;
  };
  async function openSdk(app) {
    if (!appSession || appSession.expires < Date.now()) appSession = { ...(await call('app-session')), expires: Date.now() + sessionLifetime };
    const base = appSession.base, token = uuid();
    const existing = hosts.get('sdk:' + app.id);
    const src = existing?.base === base ? existing.src : base + app.id + '/' + app.entry.split('/').map(encodeURIComponent).join('/') + '#nebulaSession=' + token;
    const host = frameFor('sdk:' + app.id, { src, origin: new URL(base).origin, title: app.name, ownHeader: false, sandbox: 'allow-scripts allow-same-origin' });
    if (!host.token) Object.assign(host, { token, base, appId: app.id, requests: new Set() });
    host.send ??= data => host.frame.contentWindow?.postMessage({ nebulaSdk: 1, token: host.token, ...data }, host.origin);
    show('sdk:' + app.id);
  }
  function sdkMessage(host, data) {
    if (data.type === 'cancel') { void call('phone-app-cancel', { appId: host.appId, id: data.id }).catch(() => {}); return; }
    if (data.type !== 'request' || typeof data.id !== 'string' || !/^[a-f0-9-]{36}$/i.test(data.id) || host.requests.has(data.id)) return;
    if (host.requests.size >= 32) { host.send({ type: 'reply', id: data.id, error: 'Too many concurrent SDK requests.' }); return; }
    host.requests.add(data.id);
    void call('phone-app-call', { appId: host.appId, id: data.id, method: data.method, payload: data.payload })
      .then(value => host.send({ type: 'reply', id: data.id, value: rewrite(value, host.appId, host.base) }),
        error => host.send({ type: 'reply', id: data.id, error: clean(error) }))
      .finally(() => host.requests.delete(data.id));
  }

  window.addEventListener('message', event => {
    const data = event.data;
    const host = [...hosts.values()].find(entry => entry.frame.contentWindow === event.source);
    if (!host || event.origin !== host.origin || !data || typeof data !== 'object') return;
    if (host === hosts.get('markdown') && data.margin) {
      if (data.type === 'ready') void call('margin-theme').then(css => host.send({ type: 'theme', css: phoneMarginCss(css) })).catch(() => {});
      if (data.type === 'host-action' && data.action === 'close') close();
      if (data.type === 'active') host.docId = typeof data.id === 'string' ? data.id : null;
      if (data.type === 'local-document') host.docId = null;
      if (data.type === 'link' && typeof data.href === 'string') void marginLink(host, data.href);
      if (data.type === 'request' && typeof data.id === 'string') void marginRequest(host, data)
        .then(value => host.send({ type: 'reply', id: data.id, value }), error => host.send({ type: 'reply', id: data.id, error: clean(error) }));
      return;
    }
    if (host === hosts.get('photoshoot') && data.photoshoot) {
      if (data.type === 'ready') void call('photoshoot-theme').then(css => host.send({ type: 'theme', css })).catch(() => {});
      if (data.type === 'host-action' && data.action === 'close') close();
      if (data.type === 'request' && typeof data.id === 'string') void photoshootRequest(data)
        .then(value => host.send({ type: 'reply', id: data.id, value }, value?.bytes ? [value.bytes.buffer] : undefined),
          error => host.send({ type: 'reply', id: data.id, error: clean(error) }));
      return;
    }
    if (host.appId && data.nebulaSdk === 1 && data.token === host.token) sdkMessage(host, data);
  });

  // ---------- Drawer tiles ----------
  const tile = (id, label, icon, onclick) => {
    let button = document.getElementById(id);
    if (!button) {
      button = document.createElement('button');
      button.type = 'button'; button.id = id; button.className = 'addon-tile';
      grid.append(button);
    }
    const symbol = document.createElement('span');
    symbol.className = 'tool-symbol'; symbol.setAttribute('aria-hidden', 'true');
    if (icon) { const image = document.createElement('img'); image.src = icon; image.alt = ''; image.width = image.height = 24; symbol.append(image); }
    const text = document.createElement('span'); text.textContent = label;
    button.replaceChildren(symbol, text);
    button.onclick = async () => { closeDrawer(); try { await onclick(); } catch (error) { toast(clean(error)); } };
    button.hidden = false;
    return button;
  };
  return {
    /** Show tiles for the add-ons the PC reports (state.nebulaApps). */
    render(next = {}) {
      apps = next;
      const wanted = new Set();
      if (apps.markdown && apps.editors) wanted.add(tile('open-markdown', 'Markdown', '/app/margin-md.png', openMarkdown).id);
      if (apps.photoshoot && apps.editors) wanted.add(tile('open-photoshoot', 'Photoshoot', '/app/margin-photoshoot.png', openPhotoshoot).id);
      for (const app of apps.sdk || []) wanted.add(tile('open-app-' + app.id, app.name, app.icon, () => openSdk(app)).id);
      for (const button of grid.querySelectorAll('.addon-tile')) if (!wanted.has(button.id)) button.hidden = true;
    },
    /** Android back: close the add-on sheet. */
    back() { if (sheet.hidden) return false; close(); return true; },
  };
}
