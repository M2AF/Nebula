import { noca } from './noca-lite-transport.mjs';

const keyName = /^[a-zA-Z0-9_+-]{1,32}$/;
const coordinate = n => Number.isInteger(n) && n >= 0 && n <= 999;

export async function vmRequest(config, path, signal, input) {
  const sandbox = config?.NEBULA_NOCA_SANDBOX;
  const reply = await noca(sandbox, ['task', 'send', sandbox, '--service', 'computer', '--method', input ? 'POST' : 'GET', '--path', path],
    signal, input, config?.NEBULA_NOCA_DISTRO);
  if (reply.status_code !== 200 || reply.body?.ok !== true) {
    const code = reply.body?.error?.code;
    throw new Error('The VM controller rejected the request' + (code ? ' (' + code + ')' : '') + '.');
  }
  return reply.body.data;
}

export async function captureVm(config, signal) {
  const { state } = await vmRequest(config, '/screenshot/', signal);
  const frame = vmFrame(state?.header?.state_id, state);
  if (!frame) throw new Error('NOCA did not return a usable VM screenshot.');
  return frame;
}

export function vmFrame(id, visual) {
  const { base64: screenshot } = visual?.image ?? {};
  const { image_width_px: width, image_height_px: height } = visual?.geometry ?? {};
  if (typeof id !== 'string' || typeof screenshot !== 'string' || !screenshot.startsWith('iVBORw0KGgo') ||
    !Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1) {
    return null;
  }
  return { id, screenshot, width, height };
}

export function manualVmAction(input, frame) {
  const base = { state_id: frame.id, deadline_ms: 7500 };
  if (input?.type === 'click' || input?.type === 'scroll') {
    if (!coordinate(input.x) || !coordinate(input.y)) throw new Error('Choose a point inside the VM preview.');
    const target = { point: { space: 'capture_px',
      x: Math.round(input.x * (frame.width - 1) / 999),
      y: Math.round(input.y * (frame.height - 1) / 999) } };
    if (input.type === 'click' && ['left', 'right', 'middle'].includes(input.button)) {
      return ['/mouse/click', { ...base, target, button: input.button, count: input.count === 2 ? 2 : 1 }];
    }
    if (input.type === 'scroll' && ['up', 'down', 'left', 'right'].includes(input.direction)
      && Number.isInteger(input.amount) && input.amount >= 1 && input.amount <= 1000) {
      return ['/mouse/scroll', { ...base, target, direction: input.direction, amount: input.amount }];
    }
  }
  if (input?.type === 'text' && typeof input.text === 'string' && input.text.length > 0 && input.text.length <= 500 && !input.text.includes('\0')) {
    return ['/keyboard/type', { ...base, target: { focused: true }, text: input.text }];
  }
  if (input?.type === 'key' && Array.isArray(input.keys) && input.keys.length >= 1 && input.keys.length <= 4
    && input.keys.every(key => typeof key === 'string' && keyName.test(key))) {
    return ['/keyboard/hotkey', { ...base, target: { focused: true }, keys: input.keys }];
  }
  throw new Error('Unsupported VM input.');
}
