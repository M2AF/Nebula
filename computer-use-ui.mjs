import { vmConsoleView } from './vm-console-ui.mjs';

export function initializeComputerUse({ api, openConnections }) {
  const target = document.getElementById('computer-target');
  const status = document.getElementById('computer-status');
  const frame = document.getElementById('computer-frame');
  const preview = document.getElementById('computer-preview');
  const connect = document.getElementById('computer-connect');
  const take = document.getElementById('computer-take');
  const giveBack = document.getElementById('computer-return');
  const keyboard = document.getElementById('computer-input');
  let config, timer, visible = false, busy = false, generation = 0;
  let frameId, paint, draining;
  let previewStarted = false;
  const queue = [];
  const manual = () => config?.phase === 'manual';
  const caption = view => manual() ? 'You control the VM. Nebula is paused.' : view;
  const stream = vmConsoleView(document.getElementById('computer-canvas'), api, () => visible && !busy && manual());
  const focusKeyboard = () => stream.ready() ? stream.focus() : keyboard.focus({ preventScroll: true });

  function stop() {
    generation++;
    previewStarted = false;
    stream.stop();
    clearTimeout(timer);
    frame.hidden = true;
    frame.removeAttribute('src');
    frameId = paint = undefined;
  }

  async function showFrame(result, version) {
    if (!visible || version !== generation || !result) return;
    const pending = new Image();
    paint = pending;
    pending.src = 'data:image/png;base64,' + result.screenshot;
    await pending.decode();
    if (!visible || version !== generation || paint !== pending) return;
    frame.src = pending.src;
    frameId = result.id;
    frame.hidden = false;
    if (!busy) status.textContent = caption('Live VM preview');
  }

  async function updateFrame(version) {
    try {
      if (!draining) {
        const result = await api.computerPreview();
        if (!visible || version !== generation) return;
        if (!result) throw new Error('The VM preview is unavailable.');
        if (!draining) await showFrame(result, version);
      }
    } catch (error) {
      if (!visible || version !== generation) return;
      if (!draining) status.textContent = frame.hidden ? error.message : 'Preview interrupted. Reconnecting…';
    }
    if (visible && version === generation) timer = setTimeout(() => void updateFrame(version), manual() ? 500 : 1600);
  }

  function render() {
    target.value = config.target;
    target.querySelector('[value="windows"]').disabled = !config.windowsAvailable;
    target.disabled = busy || !config.linked || config.phase !== 'agent';
    connect.hidden = config.linked;
    preview.hidden = config.target !== 'vm' || !config.linked;
    take.hidden = preview.hidden || config.phase !== 'agent';
    giveBack.hidden = preview.hidden || config.phase === 'agent';
    take.disabled = busy || !config.connected;
    giveBack.disabled = busy || !manual();
    keyboard.hidden = !manual() || preview.hidden;
    preview.toggleAttribute('data-manual', !keyboard.hidden);
    if (preview.hidden && previewStarted) stop();
    if (!manual()) stream.release();
    if (!config.linked) status.textContent = 'Connect your NOCA Lite sandbox to use a desktop.';
    else if (config.target === 'windows') status.textContent = 'Computer-use actions target your signed-in Windows desktop.';
    else {
      if (stream.ready()) {
        status.textContent = caption('Live VM console');
      } else if (!frame.hidden) {
        status.textContent = caption('Live VM preview');
      } else status.textContent = 'Connecting to the VM preview…';
      if (visible && !previewStarted) {
        previewStarted = true;
        const version = generation;
        void stream.start(() => {
          frame.hidden = true;
          status.textContent = caption('Live VM console');
          if (manual() && document.activeElement === keyboard) stream.focus();
        }, () => { if (visible && version === generation) void updateFrame(version); });
      }
    }
  }

  async function refresh() {
    try {
      config = await api.computerStatus();
      if (visible) render();
    } catch (error) { if (visible) status.textContent = error.message; }
  }

  target.addEventListener('change', async () => {
    busy = true;
    target.disabled = true;
    stop();
    try {
      config = await api.computerTarget(target.value);
      busy = false;
      if (visible) render();
    } catch (error) {
      busy = false;
      if (visible) { render(); status.textContent = error.message; }
    }
  });

  async function control(action) {
    busy = true;
    take.disabled = giveBack.disabled = target.disabled = true;
    status.textContent = action === 'take' ? 'Waiting for Nebula’s current desktop action to finish…' : 'Returning control to Nebula…';
    try {
      if (action === 'return') await draining;
      config = await api.computerControl(action);
      busy = false;
      if (visible) {
        render();
        if (action === 'take') focusKeyboard();
        else take.focus();
      }
    } catch (error) {
      busy = false;
      if (visible) { render(); status.textContent = error.message; }
    }
  }

  async function drain() {
    try {
      while (queue.length && visible && manual()) {
        if (queue[0].type === 'text') await new Promise(resolve => setTimeout(resolve, 70));
        if (queue[0].type === 'click' && queue[0].button === 'left' && !queue[0].count)
          await new Promise(resolve => setTimeout(resolve, 240));
        if (!queue.length || !visible || !manual()) break;
        if (!frameId) await showFrame(await api.computerPreview(), generation);
        if (!visible || !manual() || !frameId) break;
        if (!busy) status.textContent = 'Sending input to the VM…';
        await showFrame(await api.computerInput({ ...queue.shift(), frame: frameId }), generation);
      }
    } catch (error) {
      frameId = undefined;
      if (visible) status.textContent = error.message;
    } finally {
      queue.length = 0;
      draining = undefined;
    }
  }

  function enqueue(input) {
    if (!visible || busy || !manual()) return;
    if (queue.length >= 16) { status.textContent = 'VM input is catching up.'; return; }
    queue.push(input);
    if (!draining) draining = drain();
  }

  function point(event) {
    if (frame.hidden || !frame.naturalWidth || !frame.naturalHeight) return null;
    const rect = frame.getBoundingClientRect();
    const scale = Math.min(rect.width / frame.naturalWidth, rect.height / frame.naturalHeight);
    const width = frame.naturalWidth * scale, height = frame.naturalHeight * scale;
    const x = event.clientX - rect.left - (rect.width - width) / 2;
    const y = event.clientY - rect.top - (rect.height - height) / 2;
    return x >= 0 && x < width && y >= 0 && y < height
      ? { x: Math.round(x / width * 999), y: Math.round(y / height * 999) } : null;
  }

  frame.addEventListener('pointerdown', event => {
    if (!manual()) return;
    const destination = point(event);
    const button = ['left', 'middle', 'right'][event.button];
    if (!destination || !button) return;
    event.preventDefault();
    focusKeyboard();
    if (busy) return;
    const previous = queue.at(-1);
    const time = performance.now();
    if (button === 'left' && previous?.type === 'click' && previous.button === button && !previous.count &&
      time - previous.time <= 240 && Math.abs(destination.x - previous.x) <= 5 && Math.abs(destination.y - previous.y) <= 5) {
      previous.count = 2;
      return;
    }
    enqueue({ type: 'click', ...destination, button, time });
  });
  frame.addEventListener('contextmenu', event => { if (manual()) event.preventDefault(); });
  frame.addEventListener('wheel', event => {
    if (!manual() || busy) return;
    const destination = point(event);
    if (!destination) return;
    event.preventDefault();
    const horizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY);
    const delta = horizontal ? event.deltaX : event.deltaY;
    if (!delta) return;
    const direction = horizontal ? (delta > 0 ? 'right' : 'left') : (delta > 0 ? 'down' : 'up');
    const amount = Math.min(1000, Math.max(1, Math.round(Math.abs(delta) * (event.deltaMode === 1 ? 24 : 1))));
    const pending = queue.at(-1);
    if (pending?.type === 'scroll' && pending.direction === direction) {
      pending.amount = Math.min(1000, pending.amount + amount);
    } else enqueue({ type: 'scroll', ...destination, direction, amount });
  }, { passive: false });

  function typeText() {
    const text = keyboard.value;
    keyboard.value = '';
    if (!text || !visible || busy || !manual()) return;
    const previous = queue.at(-1);
    if (previous?.type === 'text' && previous.text.length + text.length <= 500) previous.text += text;
    else for (const chunk of text.match(/[\s\S]{1,240}/gu) ?? []) enqueue({ type: 'text', text: chunk });
  }
  keyboard.addEventListener('input', event => { if (!event.isComposing) typeText(); });
  keyboard.addEventListener('compositionend', typeText);
  const keys = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down', PageUp: 'pageup', PageDown: 'pagedown',
    Enter: 'enter', Escape: 'esc', Backspace: 'backspace', Delete: 'delete', Home: 'home', End: 'end', Insert: 'insert', Tab: 'tab', ' ': 'space' };
  keyboard.addEventListener('keydown', event => {
    if (event.isComposing || event.key === 'Process') return;
    const shortcut = event.ctrlKey || event.altKey || event.metaKey;
    const key = keys[event.key] ?? (/^F(?:[1-9]|1[0-2])$/.test(event.key) || (shortcut && /^[\w+-]$/.test(event.key)) ? event.key.toLowerCase() : null);
    if (!key || (!shortcut && event.key === ' ')) return;
    event.preventDefault();
    const modifiers = [event.ctrlKey && 'ctrl', event.altKey && 'alt', event.metaKey && 'win', event.shiftKey && 'shift'].filter(Boolean);
    enqueue({ type: 'key', keys: [...modifiers, key] });
  });
  keyboard.addEventListener('paste', event => event.preventDefault());
  take.addEventListener('click', () => void control('take'));
  giveBack.addEventListener('click', () => void control('return'));
  connect.addEventListener('click', openConnections);
  return {
    visible(open) {
      if (open === visible) return;
      visible = open;
      if (visible) void refresh();
      else stop();
    },
    controlChanged(phase) {
      if (!config) return;
      config.phase = phase;
      if (visible && !busy) render();
    },
    connectionsChanged() { if (visible && !busy) void refresh(); },
  };
}
