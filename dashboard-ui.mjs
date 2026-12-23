// Dashboard: live PC resources, the models in memory and recent model performance, beside the model library and
// model settings (moved here from Settings, where they had little room). Readings come from the main process every
// two seconds while the Dashboard is visible. Nothing is polled while it is hidden.

const GiB = 2 ** 30;
const HISTORY = 60;
const actionOutcomes = ['verified', 'partial', 'blocked', 'failed'];

/** Memory as Windows shows it (GB of 2^30 bytes). */
export function memoryText(bytes, digits = 1) {
  if (!Number.isFinite(bytes)) return '—';
  const value = bytes / GiB;
  return (value >= 100 ? Math.round(value) : value.toFixed(digits)) + ' GB';
}

/** True when two model tags name the same model (":latest" is implied). */
export function sameModel(a, b) {
  const bare = name => String(name || '').trim().toLowerCase().replace(/^ollama\//, '').replace(/:latest$/, '');
  return Boolean(bare(a)) && bare(a) === bare(b);
}

/** How long an Ollama model stays in memory, from its expires_at time. */
export function expiresText(expiresAt, now = Date.now()) {
  const at = Date.parse(expiresAt || '');
  if (!Number.isFinite(at)) return '';
  const left = at - now;
  if (left > 365 * 864e5) return 'Stays loaded';
  if (left <= 0) return 'Unloading';
  const minutes = Math.round(left / 60000);
  return minutes < 1 ? 'Unloads in under a minute' : minutes < 120 ? 'Unloads in ' + minutes + ' min' : 'Unloads in ' + Math.round(minutes / 60) + ' h';
}

export function speedText(value) {
  return Number.isFinite(value) ? (value >= 100 ? Math.round(value) : Math.round(value * 10) / 10) + ' tok/s' : '—';
}

export function durationText(ms) {
  if (!Number.isFinite(ms)) return '—';
  return ms < 1000 ? Math.round(ms) + ' ms' : ms < 60000 ? (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + ' s' : Math.round(ms / 60000) + ' min';
}

export function agoText(at, now = Date.now()) {
  const seconds = Math.round((now - at) / 1000);
  if (!Number.isFinite(seconds) || seconds < 5) return 'just now';
  if (seconds < 90) return seconds + ' s ago';
  if (seconds < 5400) return Math.round(seconds / 60) + ' min ago';
  if (seconds < 172800) return Math.round(seconds / 3600) + ' h ago';
  return new Date(at).toLocaleDateString();
}

const average = values => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
const median = values => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  return sorted.length ? sorted[Math.ceil(sorted.length / 2) - 1] : null;
};

/**
 * Per-model performance from recent run records (oldest first): runs, mean generation speed with its recent
 * history, mean prompt-reading time per model turn, median run time and verified actions. Most recent model first.
 */
export function modelPerformance(records = []) {
  const groups = new Map();
  for (const record of records) {
    if (!record?.model || (record.schema || 1) < 2) continue;
    let group = groups.get(record.model);
    if (!group) groups.set(record.model, group = { model: record.model, runs: 0, speeds: [], prefills: [], times: [], actions: 0, verified: 0, last: 0 });
    group.runs++;
    const at = Date.parse(record.at) || 0;
    group.last = Math.max(group.last, at);
    if (Number.isFinite(record.tokPerSec)) group.speeds.push({ value: record.tokPerSec, at });
    if (Number.isFinite(record.promptEvalDurationMs) && record.promptEvalDurationMs > 0 && record.turns > 0) group.prefills.push(record.promptEvalDurationMs / record.turns);
    if (!['interrupted', 'cancelled'].includes(record.outcome) && Number.isFinite(record.wallTimeMs)) group.times.push(record.wallTimeMs);
    if (actionOutcomes.includes(record.outcome)) group.actions++;
    if (record.outcome === 'verified') group.verified++;
  }
  return [...groups.values()].sort((a, b) => b.last - a.last).map(group => {
    const speed = average(group.speeds.map(entry => entry.value));
    const prefill = average(group.prefills);
    return { model: group.model, runs: group.runs, tokPerSec: speed === null ? null : Math.round(speed * 10) / 10,
      speeds: group.speeds.slice(-24), prefillMs: prefill === null ? null : Math.round(prefill), medianMs: median(group.times),
      actions: group.actions, verified: group.verified, last: group.last };
  });
}

/** The Smart, Fast, Qwen and assistant roles a loaded model plays in Nebula's settings. */
export function modelRoles(name, settings = {}) {
  const unsloth = settings.inferenceBackend === 'unsloth';
  const roles = [];
  for (const [model, role] of [[unsloth ? settings.unslothModel : settings.model, 'Smart'], [unsloth ? settings.unslothFastModel : settings.fastModel, 'Fast'],
    [unsloth ? settings.unslothReviewModel : settings.cpuModel, 'Qwen'], [unsloth ? settings.unslothAssistantModel : settings.assistantModel, 'Assistant']])
    if (sameModel(name, model) && !roles.includes(role)) roles.push(role);
  if (!roles.length && /embed/i.test(name)) roles.push('Search');
  return roles;
}

const svgNs = 'http://www.w3.org/2000/svg';
function element(tag, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}
function svgElement(tag, attributes = {}) {
  const node = document.createElementNS(svgNs, tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  return node;
}

export function initializeDashboard({ api, root, getSaved = () => ({}), onView = () => {} }) {
  const get = id => document.getElementById(id);
  const overview = get('dash-overview'), live = get('dash-live');
  const tabs = [...root.querySelectorAll('[data-dash-view]')];
  let view = 'overview', timer = null, inflight = false, stats = null, records = [], lastTurn = null, performanceTimer = null;
  const history = { gpuMemory: [], gpuLoad: [], cpu: [], ram: [] };

  // One tooltip for every sparkline.
  const tip = element('div', 'dash-tip');
  tip.setAttribute('role', 'tooltip');
  tip.hidden = true;
  root.append(tip);

  function sparkline(className, label) {
    const svg = svgElement('svg', { class: 'dash-spark ' + className, viewBox: '0 0 120 30', preserveAspectRatio: 'none', role: 'img', 'aria-label': label });
    const area = svgElement('path', { class: 'dash-spark-area' }), line = svgElement('path', { class: 'dash-spark-line' });
    const last = svgElement('circle', { class: 'dash-spark-last', r: '2.2' }), hover = svgElement('circle', { class: 'dash-spark-hover', r: '2.6' });
    hover.style.display = 'none';
    svg.append(area, line, last, hover);
    svg.addEventListener('pointermove', event => {
      const data = svg.dashData;
      if (!data?.points.length) return;
      const box = svg.getBoundingClientRect();
      const x = (event.clientX - box.left) / box.width * 120;
      let index = 0;
      for (let i = 1; i < data.points.length; i++) if (Math.abs(data.points[i][0] - x) < Math.abs(data.points[index][0] - x)) index = i;
      const [px, py] = data.points[index];
      hover.setAttribute('cx', px); hover.setAttribute('cy', py); hover.style.display = '';
      tip.textContent = data.label(data.entries[index]);
      tip.hidden = false;
      const width = tip.offsetWidth;
      tip.style.left = Math.max(8, Math.min(innerWidth - width - 8, box.left + px / 120 * box.width - width / 2)) + 'px';
      tip.style.top = Math.max(8, box.top - tip.offsetHeight - 6) + 'px';
    });
    svg.addEventListener('pointerleave', () => { hover.style.display = 'none'; tip.hidden = true; });
    return svg;
  }
  function drawSparkline(svg, entries, { max = null, label }) {
    const values = entries.filter(entry => Number.isFinite(entry.value));
    const [area, line, last] = svg.children;
    svg.classList.toggle('is-empty', values.length < 2);
    if (values.length < 2) { svg.dashData = null; for (const path of [area, line]) path.setAttribute('d', ''); last.style.display = 'none'; return; }
    const top = max ?? (Math.max(...values.map(entry => entry.value)) * 1.15 || 1);
    const points = values.map((entry, index) => [index / (values.length - 1) * 120, 28 - Math.min(1, Math.max(0, entry.value / top)) * 25]);
    const path = points.map(([x, y], index) => (index ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1)).join('');
    line.setAttribute('d', path);
    area.setAttribute('d', path + 'L120 30L0 30Z');
    last.style.display = '';
    last.setAttribute('cx', points.at(-1)[0]); last.setAttribute('cy', points.at(-1)[1]);
    svg.dashData = { points, entries: values, label };
  }

  // Overview: a row of figures, then the models in memory, then recent performance.
  const tiles = {};
  const tileGrid = element('div', 'dash-tiles');
  for (const [key, label, meter] of [['gpuMemory', 'Graphics memory', true], ['gpuLoad', 'Graphics load', true], ['cpu', 'Processor', true], ['ram', 'System memory', true], ['inference', 'Inference', false]]) {
    const tile = element('article', 'dash-tile');
    tile.dataset.tile = key;
    const head = element('div', 'dash-tile-head'), name = element('h3', 'dash-tile-label', label), chip = element('span', 'dash-chip');
    chip.hidden = true;
    head.append(name, chip);
    const value = element('p', 'dash-value', '—');
    const bar = element('div', 'dash-meter'), fill = element('i');
    bar.append(fill);
    bar.setAttribute('role', 'meter');
    bar.setAttribute('aria-label', label);
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', '100');
    bar.hidden = !meter;
    const sub = element('p', 'dash-sub');
    const spark = sparkline('dash-tile-spark', label + ' over the last two minutes');
    tile.append(head, value, bar, sub, spark);
    tileGrid.append(tile);
    tiles[key] = { tile, chip, value, bar, fill, sub, spark };
  }

  const loadedCard = element('section', 'dash-card');
  loadedCard.setAttribute('aria-labelledby', 'dash-loaded-title');
  const loadedHead = element('div', 'dash-card-head');
  const loadedTitle = element('h3', '', 'Loaded now');
  loadedTitle.id = 'dash-loaded-title';
  const loadedSummary = element('span', 'dash-muted');
  const loadButton = element('button', 'subtle', 'Load model');
  loadButton.type = 'button';
  loadButton.id = 'dash-load';
  loadButton.hidden = true;
  loadedHead.append(loadedTitle, loadedSummary, loadButton);
  const loadedList = element('ul', 'dash-loaded');
  loadedList.id = 'dash-loaded';
  const loadedStatus = element('p', 'dash-status');
  loadedStatus.setAttribute('role', 'status');
  loadedCard.append(loadedHead, loadedList, loadedStatus);

  const performanceCard = element('section', 'dash-card');
  performanceCard.setAttribute('aria-labelledby', 'dash-performance-title');
  const performanceHead = element('div', 'dash-card-head');
  const performanceTitle = element('h3', '', 'Model performance');
  performanceTitle.id = 'dash-performance-title';
  performanceHead.append(performanceTitle, element('span', 'dash-muted', 'Recent chats and tasks'));
  const tableWrap = element('div', 'dash-table-wrap');
  const table = element('table', 'dash-table');
  const thead = element('thead'), headRow = element('tr');
  for (const [text, title] of [['Model'], ['Runs'], ['Speed', 'Mean generation speed, with the speed of each recent run'], ['Prompt read', 'Mean time to read the prompt, per model turn'], ['Median run', 'Median time from request to answer'], ['Verified', 'Finished actions that passed verification']]) {
    const cell = element('th', '', text);
    cell.scope = 'col';
    if (title) cell.title = title;
    headRow.append(cell);
  }
  thead.append(headRow);
  const performanceRows = element('tbody');
  performanceRows.id = 'dash-performance-rows';
  table.append(thead, performanceRows);
  tableWrap.append(table);
  const performanceEmpty = element('p', 'dash-empty', 'Speeds and run times appear here after your first chats.');
  performanceCard.append(performanceHead, tableWrap, performanceEmpty);
  overview.append(tileGrid, loadedCard, performanceCard);

  function setTile(key, { value, percent = null, sub = '', chip = '' }) {
    const tile = tiles[key];
    tile.value.replaceChildren(...(Array.isArray(value) ? value : [value]).map(part => typeof part === 'string' ? document.createTextNode(part) : part));
    if (!tile.bar.hidden) {
      const share = Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0;
      tile.fill.style.width = share + '%';
      tile.bar.setAttribute('aria-valuenow', String(Math.round(share)));
      tile.bar.classList.toggle('is-unknown', !Number.isFinite(percent));
    }
    tile.sub.textContent = sub;
    tile.chip.textContent = chip;
    tile.chip.hidden = !chip;
    tile.tile.dataset.state = chip ? chip.toLowerCase().replace(/\s+/g, '-') : '';
  }
  const figure = (main, rest) => { const strong = element('strong', '', main); return rest ? [strong, element('span', 'dash-unit', rest)] : [strong]; };
  const remember = (key, value, at) => { history[key].push({ value, at }); if (history[key].length > HISTORY) history[key].shift(); };

  function renderSystem(system) {
    const at = system.at || Date.now();
    const gpu = system.gpu;
    if (gpu?.live && Number.isFinite(gpu.used)) {
      const percent = gpu.total ? gpu.used / gpu.total * 100 : null;
      remember('gpuMemory', gpu.used, at);
      const spill = gpu.shared >= 0.25 * GiB ? ' · ' + memoryText(gpu.shared) + ' shared' : '';
      setTile('gpuMemory', { value: figure(memoryText(gpu.used).replace(' GB', ''), gpu.total ? ' / ' + memoryText(gpu.total) : ' GB'), percent, sub: (gpu.name || 'Graphics card') + spill });
      remember('gpuLoad', gpu.load, at);
      setTile('gpuLoad', { value: figure(String(Math.round(gpu.load)), '%'), percent: gpu.load, sub: gpu.engine ? 'Busiest engine · ' + gpu.engine : 'Idle' });
    } else {
      const reason = !system.gpuCounters ? 'Live graphics readings are not available on this PC.' : 'Reading graphics counters…';
      setTile('gpuMemory', { value: gpu?.total ? figure('—', ' / ' + memoryText(gpu.total)) : figure('—'), sub: gpu?.name ? gpu.name + ' · ' + reason : reason });
      setTile('gpuLoad', { value: figure('—'), sub: reason });
    }
    if (Number.isFinite(system.cpu?.percent)) remember('cpu', system.cpu.percent, at);
    setTile('cpu', { value: Number.isFinite(system.cpu?.percent) ? figure(String(Math.round(system.cpu.percent)), '%') : figure('—'), percent: system.cpu?.percent,
      sub: system.cpu?.threads ? system.cpu.threads + ' threads' : '' });
    const memory = system.memory;
    if (memory?.total) {
      remember('ram', memory.used, at);
      setTile('ram', { value: figure(memoryText(memory.used).replace(' GB', ''), ' / ' + memoryText(memory.total)), percent: memory.used / memory.total * 100,
        sub: Math.round(memory.used / memory.total * 100) + '% in use' });
    }
    drawSparkline(tiles.gpuMemory.spark, history.gpuMemory, { max: gpu?.total || null, label: entry => memoryText(entry.value) + ' · ' + agoText(entry.at) });
    drawSparkline(tiles.gpuLoad.spark, history.gpuLoad, { max: 100, label: entry => Math.round(entry.value) + '% · ' + agoText(entry.at) });
    drawSparkline(tiles.cpu.spark, history.cpu, { max: 100, label: entry => Math.round(entry.value) + '% · ' + agoText(entry.at) });
    drawSparkline(tiles.ram.spark, history.ram, { max: memory?.total || null, label: entry => memoryText(entry.value) + ' · ' + agoText(entry.at) });
  }

  function renderInference() {
    const model = stats?.runtime?.model;
    const chip = stats?.busy ? 'Generating' : model?.state === 'loading' ? 'Loading' : model?.state === 'ready' ? 'Ready' : stats ? 'Not loaded' : '';
    const latest = [...records].reverse().find(record => Number.isFinite(record.tokPerSec));
    const turn = lastTurn && (!latest || lastTurn.at >= (Date.parse(latest.at) || 0)) ? lastTurn
      : latest ? { tokensPerSecond: latest.tokPerSec, promptSeconds: latest.promptEvalDurationMs && latest.turns ? latest.promptEvalDurationMs / latest.turns / 1000 : null, model: latest.model, at: Date.parse(latest.at) || 0 } : null;
    if (!turn) setTile('inference', { value: figure('—'), sub: 'No replies measured yet', chip });
    else {
      const parts = [turn.model, Number.isFinite(turn.promptSeconds) ? 'prompt read ' + durationText(turn.promptSeconds * 1000) : '', agoText(turn.at)].filter(Boolean);
      const speed = speedText(turn.tokensPerSecond).split(' ');
      setTile('inference', { value: figure(speed[0], ' ' + speed[1]), sub: 'Last reply · ' + parts.join(' · '), chip });
    }
    const speeds = records.filter(record => Number.isFinite(record.tokPerSec)).slice(-30).map(record => ({ value: record.tokPerSec, at: Date.parse(record.at) || 0, model: record.model }));
    drawSparkline(tiles.inference.spark, speeds, { label: entry => speedText(entry.value) + ' · ' + entry.model + ' · ' + agoText(entry.at) });
  }

  let acting = false;
  function renderLoaded() {
    const settings = getSaved()?.settings || {};
    const rows = stats?.loaded || [];
    const gpuBytes = rows.reduce((sum, row) => sum + (Number(row.vram) || 0), 0);
    loadedSummary.textContent = rows.length ? rows.length + (rows.length === 1 ? ' model' : ' models') + (gpuBytes ? ' · ' + memoryText(gpuBytes) + ' in graphics memory' : '') : '';
    const items = rows.map(row => {
      const item = element('li', 'dash-model');
      item.dataset.host = row.host;
      const main = element('div', 'dash-model-main');
      const name = element('strong', 'dash-model-name', row.name);
      main.append(name);
      const roles = modelRoles(row.name, settings);
      if (sameModel(row.name, stats.model) && (!stats.activeHost || row.host === stats.activeHost)) roles.unshift('Active');
      for (const role of roles) { const badge = element('span', 'settings-scope-badge', role); if (role === 'Active') badge.dataset.state = 'active'; main.append(badge); }
      if (!['Ollama', 'Unsloth'].includes(row.server)) main.append(element('span', 'dash-server', row.server));
      const memory = element('div', 'dash-model-memory');
      if (Number.isFinite(row.gpuShare) && row.size) {
        const split = element('span', 'dash-split');
        split.setAttribute('role', 'img');
        const gpu = row.gpuShare, cpu = 100 - gpu;
        split.setAttribute('aria-label', gpu + '% in graphics memory, ' + cpu + '% in system memory');
        if (gpu > 0) { const part = element('i', 'dash-split-gpu'); part.style.flexGrow = String(gpu); split.append(part); }
        if (cpu > 0) { const part = element('i', 'dash-split-cpu'); part.style.flexGrow = String(cpu); split.append(part); }
        memory.append(split, element('span', 'dash-model-size', memoryText(row.size) + ' · ' + (gpu === 100 ? 'all on GPU' : gpu === 0 ? 'system memory only' : gpu + '% GPU · ' + cpu + '% CPU')));
      } else memory.append(element('span', 'dash-model-size', 'Memory use not reported'));
      const meta = [row.context ? Math.round(row.context / 1024) + 'K context' : '', expiresText(row.expiresAt)].filter(Boolean).join(' · ');
      const details = element('div', 'dash-model-details');
      details.append(memory, ...(meta ? [element('span', 'dash-muted', meta)] : []));
      item.append(main, details);
      if (row.unload) {
        const unload = element('button', 'subtle', 'Unload');
        unload.type = 'button';
        unload.setAttribute('aria-label', 'Unload ' + row.name + ' from ' + row.server);
        unload.disabled = acting || stats.busy;
        unload.title = stats.busy ? 'Wait for the current reply to finish' : 'Free its memory now. Nebula loads it again when a chat needs it.';
        unload.addEventListener('click', () => void act(() => api.dashboardUnload(row.host, row.name), row.name + ' unloaded.'));
        item.append(unload);
      }
      return item;
    });
    if (!items.length) items.push(element('li', 'dash-empty', stats ? 'No models are in memory. Nebula loads one when a chat needs it.' : 'Checking…'));
    loadedList.replaceChildren(...items);
    const active = stats?.model;
    const activeLoaded = rows.some(row => sameModel(row.name, active) && (!stats.activeHost || row.host === stats.activeHost));
    const loading = stats?.runtime?.model?.state === 'loading';
    loadButton.hidden = !stats || !active || activeLoaded;
    loadButton.disabled = acting || loading || stats?.busy;
    loadButton.textContent = loading ? 'Loading ' + active + '…' : 'Load ' + (active || 'model');
  }
  loadButton.addEventListener('click', () => void act(() => api.preloadModel(), () => (stats?.model || 'The model') + ' is loaded.'));

  async function act(operation, done) {
    if (acting) return;
    acting = true;
    loadedStatus.textContent = '';
    renderLoaded();
    try {
      await operation();
      loadedStatus.textContent = typeof done === 'function' ? done() : done;
    } catch (error) {
      loadedStatus.textContent = String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    } finally {
      acting = false;
      await tick(true);
    }
  }

  function renderPerformance() {
    const groups = modelPerformance(records);
    performanceEmpty.hidden = groups.length > 0;
    tableWrap.hidden = !groups.length;
    performanceRows.replaceChildren(...groups.map(group => {
      const row = element('tr');
      const name = element('th', 'dash-model-name', group.model);
      name.scope = 'row';
      const speed = element('td', 'dash-speed');
      const spark = sparkline('dash-row-spark', 'Speed of recent ' + group.model + ' runs');
      drawSparkline(spark, group.speeds, { label: entry => speedText(entry.value) + ' · ' + agoText(entry.at) });
      speed.append(element('span', '', speedText(group.tokPerSec)), spark);
      row.append(name, element('td', '', String(group.runs)), speed, element('td', '', durationText(group.prefillMs)), element('td', '', durationText(group.medianMs)),
        element('td', '', group.actions ? Math.round(group.verified / group.actions * 100) + '% of ' + group.actions : '—'));
      return row;
    }));
    renderInference();
  }

  async function refreshPerformance() {
    try {
      const result = await api.recentMetrics();
      records = Array.isArray(result?.records) ? result.records.filter(record => (record.schema || 1) >= 2) : [];
      renderPerformance();
    } catch {}
  }

  const visible = () => root.isConnected && !root.hidden && (root.checkVisibility?.() ?? root.offsetParent !== null);
  async function tick(force = false) {
    if (!visible()) { stop(); return; }
    if ((document.hidden && !force) || inflight) return;
    inflight = true;
    try {
      stats = await api.dashboardStats();
      renderSystem(stats.system);
      renderLoaded();
      renderInference();
      const counters = stats.system.gpuCounters ? (stats.system.gpu?.live ? '' : ' · starting graphics counters') : ' · no graphics counters';
      live.textContent = 'Live' + counters;
      live.dataset.state = 'live';
    } catch (error) {
      live.textContent = 'Readings paused';
      live.dataset.state = 'paused';
      live.title = String(error?.message || error);
    } finally { inflight = false; }
  }
  function stop() { clearInterval(timer); timer = null; live.dataset.state = 'paused'; }

  function show(name = view) {
    if (!tabs.some(tab => tab.dataset.dashView === name)) name = 'overview';
    view = name;
    for (const tab of tabs) {
      const selected = tab.dataset.dashView === name;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
    }
    for (const pane of root.querySelectorAll('[data-dash-pane]')) pane.hidden = pane.dataset.dashPane !== name;
    get('dash-scroll').scrollTop = 0;
    tip.hidden = true;
    onView(name);
  }
  for (const tab of tabs) {
    tab.addEventListener('click', () => show(tab.dataset.dashView));
    tab.addEventListener('keydown', event => {
      const index = tabs.indexOf(tab);
      const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: tabs.length - 1 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      const target = tabs[(next + tabs.length) % tabs.length];
      target.focus();
      show(target.dataset.dashView);
    });
  }

  return {
    /** Start live readings (the Dashboard was shown). */
    activate() {
      if (!timer) { timer = setInterval(() => void tick(), 2000); void tick(true); }
      void refreshPerformance();
    },
    show,
    view: () => view,
    refresh: () => { void tick(true); void refreshPerformance(); },
    onEvent(event) {
      if (event.type === 'context' && event.context?.speed?.tokensPerSecond) {
        lastTurn = { ...event.context.speed, model: stats?.model || getSaved()?.model || '', at: Date.now() };
        if (timer) renderInference();
      }
      if (event.type === 'telemetry' && timer) {
        clearTimeout(performanceTimer);
        performanceTimer = setTimeout(() => void refreshPerformance(), 800);
      }
      if (event.type === 'runtime' && timer && stats) { stats.runtime = event.state; renderLoaded(); renderInference(); }
    }
  };
}
