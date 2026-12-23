const specialKeys = {
  Backspace: 0xff08, Tab: 0xff09, Enter: 0xff0d, Escape: 0xff1b, Delete: 0xffff,
  Home: 0xff50, ArrowLeft: 0xff51, ArrowUp: 0xff52, ArrowRight: 0xff53, ArrowDown: 0xff54,
  PageUp: 0xff55, PageDown: 0xff56, End: 0xff57, Insert: 0xff63, CapsLock: 0xffe5,
  Shift: 0xffe1, Control: 0xffe3, Meta: 0xffeb, Alt: 0xffe9, AltGraph: 0xfe03,
};

function keysym(event) {
  const key = specialKeys[event.key];
  if (key) return event.location === 2 && ['Shift', 'Control', 'Alt', 'Meta'].includes(event.key) ? key + 1 : key;
  if (/^F(?:[1-9]|1[0-2])$/.test(event.key)) return 0xffbd + Number(event.key.slice(1));
  if ([...event.key].length !== 1) return null;
  const value = event.key.codePointAt(0);
  return value <= 0xff ? value : 0x01000000 | value;
}

export function vmConsoleView(canvas, api, canInput) {
  const context = canvas.getContext('2d', { alpha: false });
  const keys = new Map();
  let nextId = 0, session, move, moveFrame;

  const send = event => {
    if (session && canInput()) void api.computerStreamInput(session.id, event).catch(() => {});
  };

  function release() {
    keys.clear();
    cancelAnimationFrame(moveFrame);
    move = moveFrame = undefined;
    if (session) void api.computerStreamInput(session.id, { type: 'release' }).catch(() => {});
  }

  function stop() {
    release();
    if (session) void api.computerStreamStop(session.id).catch(() => {});
    session = undefined;
    canvas.hidden = true;
  }

  async function start(onFrame, onUnavailable) {
    if (session) return;
    const current = session = { id: ++nextId };
    try {
      if (!await api.computerStreamStart(current.id)) throw new Error('VM stream unavailable');
      while (session === current) {
        const frame = await api.computerStreamFrame(current.id);
        if (session !== current) break;
        if (canvas.width !== frame.width || canvas.height !== frame.height) {
          canvas.width = frame.width;
          canvas.height = frame.height;
        }
        for (const { x, y, width, height, rgbx } of frame.rectangles) {
          const rgba = new Uint8ClampedArray(rgbx);
          for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
          context.putImageData(new ImageData(rgba, width, height), x, y);
        }
        if (canvas.hidden && frame.rectangles.length) {
          canvas.hidden = false;
          onFrame();
        }
      }
    } catch {
      if (session !== current) return;
      stop();
      onUnavailable();
    }
  }

  function pointer(event, clamp = false) {
    const bounds = canvas.getBoundingClientRect();
    const scale = Math.min(bounds.width / canvas.width, bounds.height / canvas.height);
    if (!scale) return;
    const x = Math.floor((event.clientX - bounds.left - (bounds.width - canvas.width * scale) / 2) / scale);
    const y = Math.floor((event.clientY - bounds.top - (bounds.height - canvas.height * scale) / 2) / scale);
    if (!clamp && (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height)) return;
    const buttons = ((event.buttons & 1) | ((event.buttons & 4) >> 1) | ((event.buttons & 2) << 1));
    return { type: 'pointer', x: Math.max(0, Math.min(x, canvas.width - 1)),
      y: Math.max(0, Math.min(y, canvas.height - 1)), buttons };
  }

  canvas.addEventListener('pointerdown', event => {
    if (!canInput()) return;
    const input = pointer(event);
    if (!input) return;
    event.preventDefault();
    canvas.focus({ preventScroll: true });
    canvas.setPointerCapture(event.pointerId);
    send(input);
  });
  canvas.addEventListener('pointermove', event => {
    if (!canInput()) return;
    move = pointer(event, canvas.hasPointerCapture(event.pointerId));
    if (!moveFrame) moveFrame = requestAnimationFrame(() => {
      if (move) send(move);
      move = moveFrame = undefined;
    });
  });
  canvas.addEventListener('pointerup', event => {
    cancelAnimationFrame(moveFrame);
    move = moveFrame = undefined;
    const input = pointer(event, true);
    if (input) send(input);
  });
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('contextmenu', event => { if (canInput()) event.preventDefault(); });
  canvas.addEventListener('wheel', event => {
    if (!canInput()) return;
    const input = pointer(event);
    if (!input || !event.deltaY) return;
    event.preventDefault();
    input.wheel = event.deltaY < 0 ? 'up' : 'down';
    const delta = Math.abs(event.deltaY);
    input.steps = Math.max(1, Math.min(4, Math.round(event.deltaMode === 0 ? delta / 100 : delta)));
    send(input);
  }, { passive: false });
  canvas.addEventListener('keydown', event => {
    if (!canInput()) return;
    event.preventDefault();
    event.stopPropagation();
    const key = keys.get(event.code) ?? keysym(event);
    if (!key || event.isComposing) return;
    keys.set(event.code, key);
    send({ type: 'key', key, down: true });
  });
  canvas.addEventListener('keyup', event => {
    const key = keys.get(event.code);
    if (!key) return;
    event.preventDefault();
    event.stopPropagation();
    keys.delete(event.code);
    send({ type: 'key', key, down: false });
  });
  canvas.addEventListener('blur', release);
  window.addEventListener('blur', release);
  return { start, stop, release, focus: () => canvas.focus({ preventScroll: true }), ready: () => !canvas.hidden };
}
