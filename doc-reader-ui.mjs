// Docked Read Aloud / Story Reader bar for Margin Markdown and Margin Word.
// Reuses Nebula's Kokoro-82M neural TTS (and Windows system voices) with Pause/Resume,
// Previous/Next passage navigation, live progress snippets, and quick Voice & Speed pickers.
import { KOKORO_VOICES, DEFAULT_KOKORO_VOICE, markdownToSpeakableText } from './tts-catalog.mjs';

const SPEED_PRESETS = [0.75, 0.85, 0.95, 1, 1.1, 1.25, 1.4, 1.6];

const SVG = {
  play: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="currentColor"><path d="M4.2 2.8a.8.8 0 0 1 1.2-.7l7.8 5.2a.8.8 0 0 1 0 1.4l-7.8 5.2a.8.8 0 0 1-1.2-.7V2.8Z"/></svg>',
  pause: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="currentColor"><rect x="3.5" y="2.5" width="3.2" height="11" rx=".8"/><rect x="9.3" y="2.5" width="3.2" height="11" rx=".8"/></svg>',
  prev: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="currentColor"><rect x="2.5" y="3" width="1.8" height="10" rx=".6"/><path d="M13 3.3a.7.7 0 0 0-1.1-.6L5.5 7.4a.7.7 0 0 0 0 1.2l6.4 4.7a.7.7 0 0 0 1.1-.6V3.3Z"/></svg>',
  next: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="currentColor"><rect x="11.7" y="3" width="1.8" height="10" rx=".6"/><path d="M3 3.3a.7.7 0 0 1 1.1-.6l6.4 4.7a.7.7 0 0 1 0 1.2l-6.4 4.7a.7.7 0 0 1-1.1-.6V3.3Z"/></svg>',
  stop: '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" fill="currentColor"><rect x="3" y="3" width="10" height="10" rx="1.5"/></svg>',
  speaker: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 6.2h2.4L8.5 3v10L4.9 9.8H2.5V6.2Z"/><path d="M11 5.6a3.5 3.5 0 0 1 0 4.8M12.8 3.8a6 6 0 0 1 0 8.4"/></svg>'
};

const cleanErr = error => String(error?.message || error || 'Read aloud failed.')
  .replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

const truncate = (text, max = 96) => {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 1).trimEnd() + '…' : s;
};

function voiceLabelFor(settings) {
  if ((settings?.ttsEngine || 'system') === 'kokoro') {
    const id = settings?.ttsVoice || DEFAULT_KOKORO_VOICE;
    const found = KOKORO_VOICES.find(v => v.id === id);
    return found ? `Kokoro · ${found.name}` : 'Kokoro-82M';
  }
  const sys = settings?.ttsSystemVoice;
  return sys ? sys.replace(/^Microsoft\s+/i, '').replace(/\s+-\s+.*$/, '') : 'Windows voice';
}

export function initializeDocumentReader({
  container,
  kind,
  label,
  isMarkdown = false,
  getDocument,
  getSettings,
  onSaveSettings,
  getTtsStatus,
  synthesize,
  openVoiceSettings,
  onBeforePlay
}) {
  if (!container) {
    return { stop: () => {}, syncSettings: () => {}, isActive: () => false };
  }

  const bar = document.createElement('section');
  bar.className = 'doc-reader';
  bar.dataset.reader = kind;
  bar.setAttribute('aria-label', `${label} read aloud`);

  const playBtn = document.createElement('button');
  playBtn.type = 'button';
  playBtn.className = 'doc-reader-btn doc-reader-play';
  playBtn.setAttribute('aria-pressed', 'false');

  const nav = document.createElement('div');
  nav.className = 'doc-reader-nav';
  nav.hidden = true;

  const prevBtn = document.createElement('button');
  prevBtn.type = 'button';
  prevBtn.className = 'doc-reader-btn doc-reader-icon doc-reader-prev';
  prevBtn.title = 'Previous passage';
  prevBtn.setAttribute('aria-label', 'Previous passage');
  prevBtn.innerHTML = SVG.prev;

  const nextBtn = document.createElement('button');
  nextBtn.type = 'button';
  nextBtn.className = 'doc-reader-btn doc-reader-icon doc-reader-next';
  nextBtn.title = 'Next passage';
  nextBtn.setAttribute('aria-label', 'Next passage');
  nextBtn.innerHTML = SVG.next;

  const stopBtn = document.createElement('button');
  stopBtn.type = 'button';
  stopBtn.className = 'doc-reader-btn doc-reader-icon doc-reader-stop';
  stopBtn.title = 'Stop reading';
  stopBtn.setAttribute('aria-label', 'Stop reading');
  stopBtn.innerHTML = SVG.stop;

  nav.append(prevBtn, nextBtn, stopBtn);

  const statusWrap = document.createElement('div');
  statusWrap.className = 'doc-reader-status-wrap';

  const statusEl = document.createElement('span');
  statusEl.className = 'doc-reader-status';
  statusEl.setAttribute('role', 'status');

  const settingsBtn = document.createElement('button');
  settingsBtn.type = 'button';
  settingsBtn.className = 'doc-reader-link';
  settingsBtn.textContent = 'Voice settings';
  settingsBtn.hidden = true;
  settingsBtn.addEventListener('click', () => openVoiceSettings?.());

  statusWrap.append(statusEl, settingsBtn);

  const controls = document.createElement('div');
  controls.className = 'doc-reader-controls';

  const voiceSelect = document.createElement('select');
  voiceSelect.className = 'doc-reader-select doc-reader-voice';
  voiceSelect.title = 'Voice';
  voiceSelect.setAttribute('aria-label', `${label} read aloud voice`);

  const speedSelect = document.createElement('select');
  speedSelect.className = 'doc-reader-select doc-reader-speed';
  speedSelect.title = 'Speaking speed';
  speedSelect.setAttribute('aria-label', `${label} speaking speed`);

  controls.append(voiceSelect, speedSelect);
  bar.append(playBtn, nav, statusWrap, controls);
  container.append(bar);

  let player = null;
  let readingSelection = false;
  let starting = false;

  const setPlayVisual = mode => {
    playBtn.classList.toggle('is-loading', mode === 'loading');
    playBtn.classList.toggle('is-playing', mode === 'playing');
    playBtn.classList.toggle('is-paused', mode === 'paused');
    playBtn.setAttribute('aria-pressed', String(mode === 'playing' || mode === 'loading'));
    if (mode === 'loading') {
      playBtn.innerHTML = SVG.pause + '<span class="doc-reader-btn-label">Generating…</span>';
      playBtn.title = 'Pause reading';
      playBtn.setAttribute('aria-label', 'Pause reading');
    } else if (mode === 'playing') {
      playBtn.innerHTML = SVG.pause + '<span class="doc-reader-btn-label">Pause</span>';
      playBtn.title = 'Pause reading';
      playBtn.setAttribute('aria-label', 'Pause reading');
    } else if (mode === 'paused') {
      playBtn.innerHTML = SVG.play + '<span class="doc-reader-btn-label">Resume</span>';
      playBtn.title = 'Resume reading';
      playBtn.setAttribute('aria-label', 'Resume reading');
    } else {
      playBtn.innerHTML = SVG.speaker + '<span class="doc-reader-btn-label">Read aloud</span>';
      playBtn.title = isMarkdown ? 'Read document or selected text aloud' : 'Read document aloud';
      playBtn.setAttribute('aria-label', `Read ${label} aloud`);
    }
  };

  const setIdleHint = () => {
    const settings = getSettings?.() || {};
    statusEl.classList.remove('is-error');
    settingsBtn.hidden = true;
    statusEl.textContent = isMarkdown
      ? `${voiceLabelFor(settings)} · Highlight text or read all`
      : `${voiceLabelFor(settings)} · Story reader`;
    statusEl.title = statusEl.textContent;
  };

  const showNotice = (message, { error = false, showVoiceSettings = false } = {}) => {
    statusEl.textContent = message;
    statusEl.title = message;
    statusEl.classList.toggle('is-error', error);
    settingsBtn.hidden = !showVoiceSettings;
  };

  function populateVoices() {
    const settings = getSettings?.() || {};
    const engine = settings.ttsEngine === 'kokoro' ? 'kokoro' : 'system';
    voiceSelect.replaceChildren();
    if (engine === 'kokoro') {
      const groups = [
        ['US Female', v => v.accent === 'US' && v.gender === 'Female'],
        ['US Male', v => v.accent === 'US' && v.gender === 'Male'],
        ['UK Female', v => v.accent === 'UK' && v.gender === 'Female'],
        ['UK Male', v => v.accent === 'UK' && v.gender === 'Male']
      ];
      for (const [groupLabel, pred] of groups) {
        const og = document.createElement('optgroup');
        og.label = groupLabel;
        for (const v of KOKORO_VOICES.filter(pred)) {
          const opt = document.createElement('option');
          opt.value = v.id;
          opt.textContent = `${v.name}${v.featured ? ' ★' : ''}`;
          og.append(opt);
        }
        voiceSelect.append(og);
      }
      const chosen = settings.ttsVoice || DEFAULT_KOKORO_VOICE;
      voiceSelect.value = KOKORO_VOICES.some(v => v.id === chosen) ? chosen : DEFAULT_KOKORO_VOICE;
    } else {
      const def = document.createElement('option');
      def.value = '';
      def.textContent = 'Default voice';
      voiceSelect.append(def);
      const list = window.gemmaVoice?.listSystemVoices?.() || [];
      for (const v of list) {
        const opt = document.createElement('option');
        opt.value = v.name;
        opt.textContent = `${v.name.replace(/^Microsoft\s+/i, '')}`;
        voiceSelect.append(opt);
      }
      voiceSelect.value = list.some(v => v.name === settings.ttsSystemVoice) ? settings.ttsSystemVoice : '';
    }
  }

  function populateSpeeds() {
    const settings = getSettings?.() || {};
    const current = Math.round(Math.max(0.6, Math.min(1.8, Number(settings.ttsSpeed) || 1)) * 100) / 100;
    const values = SPEED_PRESETS.includes(current) ? SPEED_PRESETS : [...SPEED_PRESETS, current].sort((a, b) => a - b);
    speedSelect.replaceChildren();
    for (const val of values) {
      const opt = document.createElement('option');
      opt.value = String(val);
      opt.textContent = `${val.toFixed(val % 1 === 0 ? 1 : 2).replace(/0$/, '')}×`;
      speedSelect.append(opt);
    }
    speedSelect.value = String(current);
  }

  function syncSettings() {
    populateVoices();
    populateSpeeds();
    const settings = getSettings?.() || {};
    if (player) {
      const state = player.getState();
      if (state.status === 'playing' || state.status === 'loading' || state.status === 'paused') {
        player.updateOptions({
          engine: settings.ttsEngine === 'kokoro' ? 'kokoro' : 'system',
          voice: settings.ttsVoice || DEFAULT_KOKORO_VOICE,
          systemVoice: settings.ttsSystemVoice || '',
          speed: settings.ttsSpeed ?? 1,
          dtype: settings.ttsQuality === 'q8' ? 'q8' : 'fp32'
        });
        return;
      }
    }
    if (!starting && !statusEl.classList.contains('is-error')) setIdleHint();
  }

  function renderState(state) {
    const active = state.status === 'playing' || state.status === 'loading' || state.status === 'paused';
    bar.classList.toggle('is-active', active);
    nav.hidden = !active;
    setPlayVisual(active ? state.status : 'idle');
    prevBtn.disabled = state.index <= 0;
    nextBtn.disabled = state.index + 1 >= state.total;

    if (state.status === 'loading') {
      const prefix = readingSelection ? 'Selection · ' : '';
      showNotice(`${prefix}Generating ${state.index + 1} / ${state.total}…`);
    } else if (state.status === 'playing') {
      const prefix = readingSelection ? 'Selection · ' : '';
      showNotice(`${prefix}${state.index + 1} / ${state.total} · ${truncate(state.chunkText)}`);
    } else if (state.status === 'paused') {
      const prefix = readingSelection ? 'Selection · ' : '';
      showNotice(`Paused · ${prefix}${state.index + 1} / ${state.total} · ${truncate(state.chunkText)}`);
    } else if (state.status === 'error') {
      player = null;
      const msg = cleanErr(state.error);
      showNotice(msg, { error: true, showVoiceSettings: /kokoro|not installed|download/i.test(msg) });
    } else {
      player = null;
      setIdleHint();
    }
  }

  function stop() {
    starting = false;
    if (player) {
      const active = player;
      player = null;
      active.stop();
    }
    bar.classList.remove('is-active');
    nav.hidden = true;
    setPlayVisual('idle');
    setIdleHint();
  }

  async function startReading() {
    if (starting) return;
    if (player) {
      const st = player.getState().status;
      if (st === 'playing' || st === 'loading' || st === 'paused') {
        player.togglePause();
        return;
      }
    }
    if (typeof window.gemmaVoice?.createSpeechPlayer !== 'function') {
      showNotice('Voice playback is unavailable in this window.', { error: true });
      return;
    }

    starting = true;
    setPlayVisual('loading');
    showNotice('Reading document…');
    try {
      onBeforePlay?.();
      const settings = getSettings?.() || {};
      const engine = settings.ttsEngine === 'kokoro' ? 'kokoro' : 'system';
      if (engine === 'kokoro') {
        const ttsStatus = await getTtsStatus?.();
        if (ttsStatus && !ttsStatus.installed) {
          starting = false;
          setPlayVisual('idle');
          showNotice('Download Kokoro-82M first (or switch to Windows voices).', { error: true, showVoiceSettings: true });
          return;
        }
      }

      const doc = await getDocument();
      if (!starting) return;
      if (doc?.hasDocument === false) {
        starting = false;
        setPlayVisual('idle');
        showNotice('Open or write a document first.', { error: true });
        return;
      }
      readingSelection = Boolean(doc?.isSelection && doc?.selection);
      const raw = readingSelection ? doc.selection : (doc?.text || '');
      const spoken = isMarkdown ? markdownToSpeakableText(raw) : String(raw || '').replace(/\r\n?/g, '\n').trim();
      if (!spoken) {
        starting = false;
        setPlayVisual('idle');
        showNotice('This document has no text to read yet.', { error: true });
        return;
      }

      const instance = window.gemmaVoice.createSpeechPlayer({
        text: spoken,
        engine,
        synthesize,
        voice: settings.ttsVoice || DEFAULT_KOKORO_VOICE,
        systemVoice: settings.ttsSystemVoice || '',
        speed: settings.ttsSpeed ?? 1,
        dtype: settings.ttsQuality === 'q8' ? 'q8' : 'fp32',
        allowFallback: false,
        onState: state => {
          if (player !== instance) return;
          renderState(state);
        }
      });
      player = instance;
      starting = false;
      instance.play();
    } catch (error) {
      starting = false;
      player = null;
      setPlayVisual('idle');
      showNotice(cleanErr(error), { error: true });
    }
  }

  playBtn.addEventListener('click', () => { void startReading(); });
  prevBtn.addEventListener('click', () => { player?.prev(); });
  nextBtn.addEventListener('click', () => { player?.next(); });
  stopBtn.addEventListener('click', () => { stop(); });

  voiceSelect.addEventListener('change', () => {
    const settings = getSettings?.() || {};
    const engine = settings.ttsEngine === 'kokoro' ? 'kokoro' : 'system';
    const value = voiceSelect.value;
    const patch = engine === 'kokoro' ? { ttsVoice: value } : { ttsSystemVoice: value };
    player?.updateOptions(engine === 'kokoro' ? { voice: value } : { systemVoice: value });
    void onSaveSettings?.(patch);
  });

  speedSelect.addEventListener('change', () => {
    const speed = Number(speedSelect.value) || 1;
    player?.updateOptions({ speed });
    void onSaveSettings?.({ ttsSpeed: speed });
  });

  if (typeof speechSynthesis !== 'undefined') {
    speechSynthesis.addEventListener?.('voiceschanged', () => {
      if ((getSettings?.()?.ttsEngine || 'system') === 'system') populateVoices();
    });
  }

  setPlayVisual('idle');
  syncSettings();

  return {
    stop,
    syncSettings,
    isActive: () => {
      if (starting) return true;
      const st = player?.getState().status;
      return st === 'playing' || st === 'loading' || st === 'paused';
    }
  };
}
