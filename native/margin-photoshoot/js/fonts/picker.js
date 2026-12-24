// The font controls in the Text panel: current font, weight and italic, a browser with live samples, pairings, and help for
// missing fonts. The editor may remount this after every change, so what the user was doing is kept in `ui` below.
import {PAIRINGS} from './catalog.js';
import {CATEGORIES, isAbort, matchWeight} from './library.js';

const HOVER_DELAY = 90, STALE_DELAY = 160, PAGE = 40;
const WEIGHTS = [[100, 'Thin'], [200, 'Extra light'], [300, 'Light'], [400, 'Regular'], [500, 'Medium'], [600, 'Semi bold'], [700, 'Bold'], [800, 'Extra bold'], [900, 'Black']];
const VIEWS = [['all', 'All'], ['saved', 'Saved'], ['recent', 'Recent'], ['mine', 'Mine'], ['pc', 'This PC']];
/** Each category button is drawn in a bundled font of that style. */
const CATEGORY_FONT = {retro: 'lobster', script: 'great-vibes', logo: 'anton', streetwear: 'permanent-marker', luxury: 'italiana', modern: 'montserrat', serif: 'playfair-display', gothic: 'pirata-one', gaming: 'orbitron', cartoon: 'luckiest-guy', handwritten: 'caveat'};
const ICONS = {
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14ZM21 21l-5-5', star: 'm12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1L3.2 9.5l6.1-.9Z', down: 'm6 9 6 6 6-6', back: 'm15 6-6 6 6 6', upload: 'M12 20V9m-5 5 5-5 5 5M5 4h14',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3', cloud: 'M12 12v8m-3-3 3 3 3-3M7 17a4.5 4.5 0 0 1-.5-8.95 6 6 0 0 1 11.3 1.3A3.9 3.9 0 0 1 18 17', close: 'm6 6 12 12M18 6 6 18', warn: 'M12 4 2.5 20h19ZM12 10v4M12 17v.5',
};
const weightName = value => WEIGHTS.reduce((best, item) => (Math.abs(item[0] - value) < Math.abs(best[0] - value) ? item : best))[1];

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value); else if (key === 'class') el.className = value; else if (key === 'data') Object.assign(el.dataset, value); else if (key === 'style') Object.assign(el.style, value);
    else if (value === true) el.setAttribute(key, ''); else el.setAttribute(key, value);
  }
  el.append(...children.flat().filter(child => child !== null && child !== undefined && child !== false)); return el;
}
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  for (const [key, value] of Object.entries({viewBox: '0 0 24 24', width: 16, height: 16, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true'})) svg.setAttribute(key, value);
  path.setAttribute('d', ICONS[name]); svg.append(path); return svg;
}

const ui = {open: false, view: 'all', category: '', query: '', scroll: 0, shown: PAGE, pairs: false, focus: null, notice: null, refocus: false};

export function createPicker(library) {
  return function mountFonts(root, {layer, preview, commit, cancel}) {
    const life = new AbortController(), {signal} = life, box = h('div', {class: 'mf-fonts'}), sampleText = (String(layer.text || '').split('\n').find(line => line.trim()) || 'Your text').trim().slice(0, 40);
    const wanted = {weight: Number(layer.weight) || 400, italic: Boolean(layer.italic)};
    let shownPreview = false, hover = null, listCleanup = () => {}, leaveTimer = 0;
    const live = () => !signal.aborted;

    // ----- Preview and commit -----
    function stopPreview() { hover?.abort(); hover = null; clearTimeout(leaveTimer); if (shownPreview) { shownPreview = false; cancel(); } }
    const patchFor = family => ({font: family.stack, weight: family.weights ? matchWeight(family.weights, wanted.weight, family.variable) : wanted.weight, italic: family.italicOnly ? true : wanted.italic});
    const loadFor = (family, patch, abort) => library.load(family, {weight: patch.weight, italic: patch.italic, text: layer.text, signal: abort});
    /** Show a font on the canvas once its files are ready. Moving on first drops the request. */
    function startPreview(getFamily, el) {
      hover?.abort(); clearTimeout(leaveTimer); const mine = hover = new AbortController();
      const wait = setTimeout(async () => {
        // Do not leave the previous font on the canvas while this one is still downloading.
        const stale = setTimeout(() => { if (hover === mine && shownPreview) { shownPreview = false; cancel(); } }, STALE_DELAY);
        try {
          const family = await getFamily(); if (!family || hover !== mine) return;
          const patch = patchFor(family);
          if (Object.entries(patch).every(([key, value]) => layer[key] === value)) { if (shownPreview) { shownPreview = false; cancel(); } return; } // already in use
          await loadFor(family, patch, mine.signal);
          if (hover === mine && live()) { clearTimeout(stale); shownPreview = true; preview(patch); }
        } catch (error) { if (!isAbort(error) && hover === mine && live()) el.querySelector('.mf-note')?.replaceChildren(library.offline() ? 'Offline' : 'Not available'); } finally { clearTimeout(stale); }
      }, HOVER_DELAY);
      mine.signal.addEventListener('abort', () => clearTimeout(wait));
    }
    const endPreview = () => { hover?.abort(); hover = null; clearTimeout(leaveTimer); leaveTimer = setTimeout(stopPreview, 60); };
    let applying = null;
    async function apply(getFamily, row) {
      hover?.abort(); hover = null; clearTimeout(leaveTimer); applying?.abort(); const mine = applying = new AbortController(); row?.classList.add('mf-busy');
      try {
        const family = await getFamily(); const patch = patchFor(family); await loadFor(family, patch, mine.signal);
        if (applying !== mine || !live()) return;
        void library.addRecent(family.key); ui.refocus = box.contains(document.activeElement); ui.notice = null;
        shownPreview = false; commit(patch);
        if (live()) { layer = {...layer, ...patch}; Object.assign(wanted, {weight: patch.weight, italic: patch.italic}); render(); }
      } catch (error) { if (!isAbort(error) && live()) { stopPreview(); say(error.message, true); } } finally { row?.classList.remove('mf-busy'); }
    }
    function commitStyle(patch) {
      const family = library.status(layer.font).family, next = {...wanted, ...patch};
      hover?.abort(); hover = null; clearTimeout(leaveTimer);
      void (family ? library.load(family, {...next, text: layer.text}) : Promise.resolve()).catch(() => {}).then(() => {
        if (!live()) return; Object.assign(wanted, next); ui.refocus = box.contains(document.activeElement); shownPreview = false; commit(patch);
        if (live()) { layer = {...layer, ...patch}; render(); }
      });
    }

    // ----- Messages -----
    const notice = h('p', {class: 'mf-notice', role: 'status', 'aria-live': 'polite'});
    function say(text, error = false) { ui.notice = text ? {text, error} : null; notice.textContent = text || ''; notice.classList.toggle('mf-error', error); }

    // ----- Uploads -----
    const input = h('input', {type: 'file', class: 'mf-file', accept: '.ttf,.otf,.woff,.woff2', multiple: true, tabindex: '-1', 'aria-hidden': 'true'}); let standIn = null;
    async function addFiles(files, as) {
      const added = [], failed = []; let again = 0; say('Adding fonts…');
      for (const file of files) {
        try { const result = await library.addFile({name: file.name, bytes: new Uint8Array(await file.arrayBuffer())}, {as}); added.push(result.family); if (result.duplicate) again++; }
        catch (error) { failed.push(`${file.name}: ${error.message}`); }
      }
      if (!live()) return;
      const fresh = added.length - again, parts = [fresh ? `Added ${fresh === 1 ? added.at(-1).name : fresh + ' font files'}.` : '', again ? `${again === 1 ? 'One file is' : again + ' files are'} already in Mine.` : '', ...failed];
      if (added.length) { ui.view = 'mine'; ui.query = ''; ui.category = ''; ui.scroll = 0; }
      say(parts.filter(Boolean).join(' '), failed.length > 0);
      if (as && added.length) { await apply(() => added[0]); return; }
      render();
    }
    input.addEventListener('change', () => { const files = [...input.files], as = standIn; standIn = null; input.value = ''; if (files.length) void addFiles(files, as); });
    const chooseFiles = as => { standIn = as || null; input.click(); };

    // ----- Rows -----
    let watcher = null; const jobs = new Map();
    function sampleRow(family, {removable} = {}) {
      const sample = h('span', {class: 'mf-sample', 'aria-hidden': 'true'}, sampleText), note = h('span', {class: 'mf-note'}), current = library.status(layer.font).family?.key === family.key;
      const pick = h('button', {type: 'button', class: 'mf-pick', data: {key: family.key}, 'aria-pressed': String(current), 'aria-label': `${family.name}${family.weights?.length > 1 ? ', several weights' : ''}`}, sample, h('span', {class: 'mf-name'}, h('span', {}, family.name), note));
      const saved = library.isFavourite(family.key), star = h('button', {type: 'button', class: 'mf-star', 'aria-pressed': String(saved), 'aria-label': `${saved ? 'Remove from' : 'Add to'} saved fonts: ${family.name}`, title: saved ? 'Saved' : 'Save'}, icon('star'));
      star.addEventListener('click', () => { const on = star.getAttribute('aria-pressed') !== 'true'; star.setAttribute('aria-pressed', String(on)); star.setAttribute('aria-label', `${on ? 'Remove from' : 'Add to'} saved fonts: ${family.name}`); void library.setFavourite(family.key, on).then(() => { if (live() && ui.view === 'saved') renderList(); }); });
      const row = h('div', {class: 'mf-row', role: 'listitem'}, pick, star);
      if (removable) row.append(removeButton(family));
      const options = {weight: patchFor(family).weight, italic: family.italicOnly, text: sampleText};
      const mark = () => {
        note.replaceChildren(); row.classList.remove('mf-failed');
        if (!library.covers(family, layer.text)) note.append('Some letters missing'); else if (!library.offlineReady(family, options)) { const cloud = h('span', {title: 'Downloads when used, then works offline'}, icon('cloud')); note.append(cloud); }
      };
      const show = abort => library.load(family, {...options, signal: abort}).then(() => { sample.style.fontFamily = family.stack; sample.style.fontWeight = options.weight; sample.style.fontStyle = options.italic ? 'italic' : ''; row.classList.add('mf-ready'); mark(); });
      mark(); jobs.set(row, show); hoverable(pick, () => family); pick.addEventListener('click', () => void apply(() => family, row));
      watcher.observe(row); return row;
    }
    function hoverable(el, getFamily) {
      el.addEventListener('pointerenter', event => { if (event.pointerType !== 'touch') startPreview(getFamily, el); });
      el.addEventListener('pointerleave', endPreview);
      el.addEventListener('focus', () => { if (el.matches(':focus-visible') && !ui.refocus) startPreview(getFamily, el); });
      el.addEventListener('blur', endPreview);
    }
    function removeButton(family) {
      const button = h('button', {type: 'button', class: 'mf-star', 'aria-label': `Remove ${family.name}`, title: 'Remove'}, icon('trash')); let armed = false;
      button.addEventListener('click', async () => {
        if (!armed) { armed = true; button.classList.add('mf-armed'); button.replaceChildren('Remove?'); button.setAttribute('aria-label', `Confirm removing ${family.name}. Designs that use it will show a different font.`); return; }
        try { await library.removeUpload(family.key); if (live()) { say(`Removed ${family.name}.`); render(); } } catch (error) { if (live()) say(error.message, true); }
      });
      button.addEventListener('blur', () => { if (armed) { armed = false; button.classList.remove('mf-armed'); button.replaceChildren(icon('trash')); } }); return button;
    }
    function webRow(item) {
      const pick = h('button', {type: 'button', class: 'mf-pick mf-web', data: {key: 'web:' + item.id}}, h('span', {class: 'mf-web-name'}, item.name), h('span', {class: 'mf-name'}, h('span', {}, item.from), h('span', {class: 'mf-note'}, icon('cloud'))));
      const row = h('div', {class: 'mf-row', role: 'listitem'}, pick), get = () => library.addFromWeb(item.id);
      hoverable(pick, get); pick.addEventListener('click', () => void apply(get, row)); return row;
    }

    // ----- Browser -----
    const list = h('div', {class: 'mf-list', role: 'list', 'aria-label': 'Fonts', tabindex: '-1'});
    list.addEventListener('scroll', () => { ui.scroll = list.scrollTop; }, {passive: true});
    list.addEventListener('keydown', event => {
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || !event.target.classList.contains('mf-pick')) return;
      const picks = [...list.querySelectorAll('.mf-pick')], at = picks.indexOf(event.target), next = {ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: picks.length - 1}[event.key];
      event.preventDefault(); if (next < 0) box.querySelector('.mf-search input')?.focus(); else picks[Math.min(next, picks.length - 1)]?.focus({focusVisible: true});
    });
    function choices() {
      if (ui.view === 'saved') return [library.favourites(), 'Press the star on a font to keep it here.'];
      if (ui.view === 'recent') return [library.recents(), 'Fonts you use appear here.'];
      if (ui.view === 'mine') return [library.uploads(), 'Add TTF, OTF, WOFF or WOFF2 files. They stay on this computer.'];
      if (ui.view === 'pc') return [(library.installed() || []).map(library.installedFamily), library.installed() ? 'No fonts were found on this computer.' : 'Looking for fonts on this computer…'];
      return [library.search(ui.query, ui.category), 'No font in the library matches.'];
    }
    function renderList() {
      listCleanup(); list.replaceChildren(); const timers = new Map();
      watcher = new IntersectionObserver(entries => {
        for (const {target, isIntersecting} of entries) {
          if (target === more) { if (isIntersecting) { ui.shown += PAGE; addRows(); } continue; }
          if (isIntersecting && jobs.has(target) && !timers.has(target)) {
            // Wait a moment, so scrolling past does not download everything on the way.
            const abort = new AbortController(), id = setTimeout(() => { if (library.offline() && !target.isConnected) return; jobs.get(target)?.(abort.signal).then(() => jobs.delete(target), error => { timers.delete(target); if (!isAbort(error)) { target.classList.add('mf-failed'); target.querySelector('.mf-note').replaceChildren(library.offline() ? 'Offline' : 'Not available'); } }); }, 120);
            timers.set(target, () => { clearTimeout(id); abort.abort(); });
          } else if (!isIntersecting && timers.has(target)) { timers.get(target)(); timers.delete(target); }
        }
      }, {root: list, rootMargin: '120px 0px'});
      const own = watcher; listCleanup = () => { own.disconnect(); for (const stop of timers.values()) stop(); jobs.clear(); };
      const more = h('div', {class: 'mf-more', 'aria-hidden': 'true'}), query = ui.query.trim().toLowerCase(); let [families, empty] = choices();
      if (query && ui.view !== 'all') families = families.filter(f => f.name.toLowerCase().includes(query));
      let count = 0;
      const addRows = () => { const next = families.slice(count, ui.shown); count += next.length; more.before(...next.map(f => sampleRow(f, {removable: ui.view === 'mine'}))); if (count >= families.length) { own.unobserve(more); more.remove(); } };
      list.append(more); own.observe(more); addRows();
      if (!families.length) list.append(h('p', {class: 'mf-empty'}, query && ui.view !== 'all' ? 'Nothing here matches.' : empty));
      if (ui.view === 'mine') list.append(h('button', {type: 'button', class: 'mf-wide', onclick: () => chooseFiles()}, icon('upload'), 'Add font files'));
      if (ui.view === 'pc' && library.installed() && !library.installed().complete) list.append(h('p', {class: 'mf-empty'}, 'Showing common fonts only. The full list is available in the desktop app.'));
      if (ui.view === 'all' && query.length > 1) webSection();
      if (ui.scroll) list.scrollTop = ui.scroll;
    }
    function webSection() {
      if (library.webReady()) { const found = library.searchWeb(ui.query); if (found.length) list.append(h('h4', {}, 'More from Google Fonts and Fontsource'), ...found.map(webRow)); return; }
      const button = h('button', {type: 'button', class: 'mf-wide'}, icon('search'), 'Search 2,000 more fonts online');
      button.addEventListener('click', async () => { button.disabled = true; button.lastChild.textContent = 'Searching…'; try { await library.loadWebIndex(); if (live()) { say(''); renderList(); if (!library.searchWeb(ui.query).length) say('No other open font matches.'); } } catch (error) { if (live()) { button.disabled = false; button.lastChild.textContent = 'Try again'; say(error.message, true); } } });
      list.append(button);
    }
    function browser() {
      const search = h('input', {type: 'search', placeholder: 'Search fonts', 'aria-label': 'Search fonts', value: ui.query, autocomplete: 'off', spellcheck: 'false', data: {focus: 'search'}}); search.value = ui.query; let timer = 0;
      search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { if (!live()) return; ui.query = search.value; ui.scroll = 0; ui.shown = PAGE; say(''); cats(); renderList(); }, 120); });
      search.addEventListener('keydown', event => { if (event.key === 'ArrowDown') { event.preventDefault(); list.querySelector('.mf-pick')?.focus({focusVisible: true}); } });
      const views = h('div', {class: 'mf-views', role: 'group', 'aria-label': 'Show'}, VIEWS.map(([id, label]) => h('button', {type: 'button', data: {view: id}, 'aria-pressed': String(ui.view === id), onclick: () => { Object.assign(ui, {view: id, category: '', scroll: 0, shown: PAGE}); say(''); for (const b of views.children) b.setAttribute('aria-pressed', String(b.dataset.view === id)); cats(); renderList(); if (id === 'pc') void installed(); }}, label)));
      const categories = h('div', {class: 'mf-cats'});
      function choose(id) { Object.assign(ui, {category: id, scroll: 0, shown: PAGE}); say(''); cats(); renderList(); (id ? categories.querySelector('button') : categories.querySelector(`[data-cat]`))?.focus(); }
      function cats() {
        categories.replaceChildren(); categories.hidden = ui.view !== 'all'; if (categories.hidden) return;
        if (ui.category) { categories.append(h('button', {type: 'button', class: 'mf-cat-on', 'aria-label': `${CATEGORIES.find(c => c[0] === ui.category)[1]} fonts. Show all categories`, onclick: () => choose('')}, icon('back'), CATEGORIES.find(c => c[0] === ui.category)[1])); return; }
        if (ui.query.trim()) return;
        categories.append(h('div', {class: 'mf-cat-grid', role: 'group', 'aria-label': 'Categories'}, CATEGORIES.map(([id, label]) => {
          const button = h('button', {type: 'button', data: {cat: id}, onclick: () => choose(id)}, label), family = library.byKey('lib:' + CATEGORY_FONT[id]);
          void library.load(family, {weight: 400, text: label, signal}).then(() => { button.style.fontFamily = family.stack; }, () => {}); return button;
        })));
      }
      cats(); return h('div', {class: 'mf-browser'}, h('label', {class: 'mf-search'}, icon('search'), search), views, categories, list);
    }
    async function installed() { await library.loadInstalled().catch(() => {}); if (live() && ui.open && ui.view === 'pc') renderList(); }

    // ----- Panel -----
    function weightControl(family) {
      const weights = family?.weights;
      if (family?.variable) {
        const value = matchWeight(weights, wanted.weight, true), out = h('output', {}, `${weightName(value)} ${value}`), range = h('input', {type: 'range', min: weights[0], max: weights[1], step: 1, value, 'aria-label': 'Weight', data: {focus: 'weight'}});
        range.addEventListener('input', () => { const weight = Number(range.value); out.textContent = `${weightName(weight)} ${weight}`; shownPreview = true; preview({weight}); });
        range.addEventListener('change', () => { const weight = Number(range.value); if (weight === Number(layer.weight)) stopPreview(); else commitStyle({weight}); });
        range.addEventListener('keydown', event => { if (event.key === 'Escape' && shownPreview) { event.stopPropagation(); range.value = value; out.textContent = `${weightName(value)} ${value}`; stopPreview(); } });
        return h('label', {class: 'mf-weight'}, h('span', {}, 'Weight', out), range);
      }
      const options = weights || [400, 700], value = matchWeight(options, wanted.weight), select = h('select', {'aria-label': 'Weight', disabled: options.length < 2, data: {focus: 'weight'}}, options.map(w => h('option', {value: w, selected: w === value}, weightName(w))));
      select.addEventListener('change', () => commitStyle({weight: Number(select.value)}));
      return h('label', {class: 'mf-weight'}, h('span', {}, 'Weight'), select);
    }
    function missingCard(state) {
      const similar = library.similar(layer.font), findOnline = h('button', {type: 'button'}, 'Find online');
      findOnline.addEventListener('click', () => void apply(async () => {
        findOnline.disabled = true;
        try { const item = (await library.loadWebIndex()).find(f => f.name.toLowerCase() === state.name.toLowerCase()); if (!item) throw Error(`${state.name} is not in the open-font libraries. Add its file, or choose another font.`); return await library.addFromWeb(item.id); } finally { findOnline.disabled = false; }
      }));
      return h('div', {class: 'mf-missing', role: 'group', 'aria-label': 'Missing font'}, h('p', {}, icon('warn'), h('span', {}, h('strong', {}, state.name), ' isn’t on this computer, so a stand-in is shown.')),
        h('div', {class: 'mf-actions'}, h('button', {type: 'button', onclick: () => chooseFiles(state.name)}, 'Add its file'), findOnline),
        h('span', {class: 'mf-label'}, 'Or use something close'), h('div', {class: 'mf-actions'}, similar.map(family => { const button = h('button', {type: 'button', onclick: () => void apply(() => family)}, family.name); hoverable(button, () => family); void library.load(family, {weight: 400, text: family.name, signal}).then(() => { button.style.fontFamily = family.stack; }, () => {}); return button; })));
    }
    /** A library font whose files are neither bundled nor saved, while the network is unavailable. */
    function retryCard(family) {
      const button = h('button', {type: 'button'}, 'Download again'); button.addEventListener('click', () => { library.retryOnline(); void apply(() => family); });
      return h('div', {class: 'mf-missing', role: 'group', 'aria-label': 'Font not downloaded'}, h('p', {}, icon('warn'), h('span', {}, h('strong', {}, family.name), ' has to be downloaded once before it can be shown.')), h('div', {class: 'mf-actions'}, button));
    }
    function pairings(family) {
      const id = family?.id, own = PAIRINGS.filter(p => p[0] === id || p[1] === id), shown = (own.length ? own : PAIRINGS.filter(p => family?.cat.length && library.byKey('lib:' + p[0]).cat.some(c => family.cat.includes(c)))).slice(0, 3);
      const cards = () => (shown.length ? shown : PAIRINGS.slice(0, 3)).map(([a, b, name]) => h('div', {class: 'mf-pair'}, h('span', {class: 'mf-label'}, name), ...[[a, 'Heading'], [b, 'Text']].map(([fontId, role]) => {
        const item = library.byKey('lib:' + fontId), sample = h('span', {class: 'mf-pair-sample'}, item.name), button = h('button', {type: 'button', 'aria-label': `${role} font: ${item.name}`, 'aria-pressed': String(item === family)}, sample, h('small', {}, role));
        hoverable(button, () => item); button.addEventListener('click', () => void apply(() => item));
        void library.load(item, {weight: 400, text: item.name, signal}).then(() => { sample.style.fontFamily = item.stack; }, () => {}); return button;
      })));
      const details = h('details', {class: 'mf-details', open: ui.pairs}, h('summary', {}, own.length ? 'Goes well with' : 'Font pairings')); let filled = false;
      const fill = () => { if (!filled && details.open) { filled = true; details.append(h('div', {class: 'mf-pairs'}, cards())); } };
      details.addEventListener('toggle', () => { ui.pairs = details.open; fill(); }); fill(); return details;
    }
    function about(family) {
      if (!family || !['library', 'web', 'upload'].includes(family.source)) return null;
      const upload = family.source === 'upload' ? family.files[0] : null, text = upload ? [`Your file: ${upload.file || upload.css}`, upload.copyright, 'Check that your licence covers how you use it.'] : [`${family.from}, ${family.license === 'OFL-1.1' ? 'SIL Open Font License 1.1' : 'Apache License 2.0'}. Free for personal and commercial designs.`, family.by];
      return h('details', {class: 'mf-details'}, h('summary', {}, 'Font licence'), ...text.filter(Boolean).map(line => h('p', {}, line)));
    }
    function render() {
      const state = library.status(layer.font), family = state.family, patch = family && patchFor(family), name = h('span', {class: 'mf-current-name'}, family?.name || state.name || 'Choose a font');
      if (family) void loadFor(family, patch, signal).then(() => { name.style.fontFamily = family.stack; }, () => {});
      const toggle = h('button', {type: 'button', class: 'mf-current', 'aria-expanded': String(ui.open), 'aria-label': `Font: ${family?.name || state.name}`, data: {focus: 'current'}}, name, icon('down'));
      toggle.addEventListener('click', () => { stopPreview(); ui.open = !ui.open; render(); box.querySelector(ui.open ? '.mf-search input' : '.mf-current')?.focus(); });
      const italic = h('button', {type: 'button', class: 'mf-italic', 'aria-pressed': String(wanted.italic), 'aria-label': 'Italic', title: family && family.source !== 'installed' && !family.italic ? 'Slanted (this font has no true italic)' : 'Italic', data: {focus: 'italic'}, disabled: Boolean(family?.italicOnly)}, 'I');
      italic.addEventListener('click', () => commitStyle({italic: !wanted.italic}));
      const unsaved = family?.record && !library.offlineReady(family, {...patch, text: layer.text}) && library.offline();
      ui.refocus ||= box.contains(document.activeElement); listCleanup(); if (ui.notice) say(ui.notice.text, ui.notice.error);
      box.replaceChildren(...[state.missing ? missingCard(state) : unsaved ? retryCard(family) : null, toggle, h('div', {class: 'mf-style'}, weightControl(family), italic), notice, ui.open ? browser() : null, pairings(family), about(family), input].filter(Boolean));
      if (ui.open) { renderList(); if (ui.view === 'pc' && !library.installed()) void installed(); }
      if (ui.refocus) { const target = ui.focus && box.querySelector(ui.focus); target?.focus({preventScroll: true}); ui.refocus = false; }
    }

    // ----- Whole panel -----
    box.addEventListener('focusin', event => { const {key, focus} = event.target.dataset; ui.focus = key ? `.mf-pick[data-key="${CSS.escape(key)}"]` : focus ? `[data-focus="${focus}"]` : null; });
    box.addEventListener('keydown', event => { if (event.key === 'Escape' && (shownPreview || ui.open)) { event.preventDefault(); event.stopPropagation(); if (shownPreview) { stopPreview(); return; } ui.open = false; render(); box.querySelector('.mf-current')?.focus(); } });
    const holdsFiles = event => [...event.dataTransfer?.types || []].includes('Files'), fontFiles = event => [...event.dataTransfer.files].filter(file => /\.(ttf|otf|woff2?|ttc)$/i.test(file.name));
    box.addEventListener('dragover', event => { if (holdsFiles(event)) { event.preventDefault(); event.stopPropagation(); box.classList.add('mf-drop'); } });
    box.addEventListener('dragleave', event => { if (!box.contains(event.relatedTarget)) box.classList.remove('mf-drop'); });
    box.addEventListener('drop', event => { box.classList.remove('mf-drop'); const files = holdsFiles(event) ? fontFiles(event) : []; if (files.length) { event.preventDefault(); event.stopPropagation(); void addFiles(files); } });
    root.append(box); render(); if (!library.isOpen()) void library.open().then(() => { if (live()) render(); });

    return () => { if (!live()) return; stopPreview(); applying?.abort(); life.abort(); listCleanup(); box.remove(); };
  };
}
