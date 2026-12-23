import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

import { noca } from './noca-lite-transport.mjs';
import { windowsController } from './noca-windows.mjs';
import { clicksFor, parseOutline, readerCommand, vmElements } from './vm-elements.mjs';

const sandbox = process.env.NEBULA_NOCA_SANDBOX;
const windowsFolder = process.env.NEBULA_NOCA_WINDOWS_TARGET;
const target = windowsFolder ? 'Windows desktop' : 'VM ' + sandbox;
const windows = windowsFolder ? windowsController(windowsFolder) : null;
if (windows) process.once('exit', windows.close);

const message = (text, extra) => ({ content: [{ type: 'text', text }], ...extra });
const server = new McpServer({ name: 'nebula-noca-lite', version: '1.0.0' });
let latest;
let busy = false;

function register(name, description, inputSchema, readOnlyHint, run) {
  server.registerTool(name, { description, inputSchema, annotations: { readOnlyHint, destructiveHint: !readOnlyHint } },
    async (args, { signal }) => {
      if (busy) return message('A NOCA desktop request is already running. Wait for it to finish.', { isError: true });
      busy = true;
      try { return await run(args, signal); }
      catch (error) { return message(error.message, { isError: true }); }
      finally { busy = false; }
    });
}

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const send = (path, body, signal, service = 'computer') => noca(sandbox, ['task', 'send', sandbox, '--service', service, '--method', 'POST', '--path', path], signal, body);

/** The controls on the VM's desktop. The picture alone is still usable when neither source answers. */
async function readOutline(signal) {
  const listed = await send('/command/execute', { command: readerCommand, timeout: 12 }, signal, 'terminal').catch(() => null);
  const nodes = parseOutline(listed?.body?.output);
  if (nodes || signal.aborted) return nodes;
  const snapshot = await send('/accessibility/snapshot', { scope: { type: 'desktop' }, view: 'actionable', retain: true, max_nodes: 1500, max_depth: 30 }, signal).catch(() => null);
  return snapshot?.body?.data?.state?.outline;
}

let screens = 0;
const view = signal => noca(sandbox, ['task', 'view', sandbox], signal);

async function observe(signal, lead = '') {
  latest = undefined;
  const [shot, outline] = await Promise.all([
    // Looking changes nothing, so one failed screenshot, as can happen right after the VM started, is simply tried again.
    windows ? windows.view(signal) : view(signal).catch(error => { if (signal.aborted) throw error; return view(signal); }),
    windows ? null : readOutline(signal)
  ]);
  const { state_id: stateId, width, height, screenshot } = shot;
  if (typeof stateId !== 'string' || !stateId || !Number.isSafeInteger(width) || width < 1
      || !Number.isSafeInteger(height) || height < 1 || typeof screenshot !== 'string' || !screenshot.startsWith('iVBORw0KGgo')) {
    throw new Error('NOCA Lite returned no usable screenshot. Check the target desktop session.');
  }
  const { elements, text } = Array.isArray(outline) ? vmElements(outline, { width, height }) : { elements: [], text: '' };
  latest = { stateId, width, height, elements };
  return { content: [
    { type: 'text', text: [lead, 'Screen ' + ++screens + ' of ' + target + '.', text].filter(Boolean).join('\n') },
    { type: 'image', mimeType: 'image/png', data: screenshot }
  ] };
}

register('observe', 'Look at the selected NOCA target (' + target + '): a screenshot' + (windows ? '. Observe before choosing an action and after a mutation to verify it.'
  : ' and a numbered list of the controls on screen. Actions already return the new screen, so use this at the start or to wait for something.'), {}, true,
  (_, signal) => observe(signal));

const describe = (name, { element, x, y, text, keys, direction }, screen) => [name, direction,
  element ? screen.elements[element - 1].line : x !== undefined && 'at ' + x + ', ' + y, text && JSON.stringify(text), keys?.join('+')].filter(Boolean).join(' ');

function action(name, description, schema, path, payload) {
  // The agent shows this note again with the next screen, so a small model keeps its place in a long task.
  const note = windows ? {} : { remaining: z.string().max(400).describe('What is still to do after this action to finish the whole task, in a few words. Leave out everything already done') };
  register(name, description + (windows ? '' : ' Returns the new screen.'), { ...schema, ...note }, false, async (args, signal) => {
    if (!latest) throw new Error('Observe the NOCA desktop before acting.');
    const body = { state_id: latest.stateId, ...payload(args, latest) };
    const done = describe(name, args, latest);
    latest = undefined;
    const response = windows ? await windows.send(path, body, signal) : await send(path, body, signal);
    const { status_code: status, body: result } = response;
    const [outcome] = result?.data?.results ?? [];
    if (!Number.isInteger(status) || status < 200 || status >= 300 || result?.ok !== true
        || outcome?.execution?.status !== 'dispatched') {
      const detail = result?.error?.code ?? outcome?.error?.code ?? outcome?.execution?.status ?? 'unconfirmed';
      if (windows) throw new Error('NOCA desktop action ' + detail + '. Observe the desktop before trying another action.');
      return { ...await observe(signal, 'The ' + name + ' was not confirmed (' + detail + '). Check this new screen before trying again.'), isError: true };
    }
    if (windows) return message('NOCA dispatched the action on ' + target + '. Observe the desktop to verify the result.');
    await delay(400); // Menus and windows need a moment to open.
    return observe(signal, 'Done: ' + done + '\nCheck below that it had the effect you wanted.');
  });
}

const coordinate = z.number().int().min(0).max(999);
function point({ x, y }, { width, height }) {
  return { point: { space: 'capture_px', x: Math.round(x * (width - 1) / 999), y: Math.round(y * (height - 1) / 999) } };
}

const byElement = windows ? {} : { element: z.number().int().min(1).optional().describe('Number of a listed control. Use this whenever the control is in the list') };
const position = windows ? coordinate : coordinate.optional();
const scale = windows ? '' : ' (0 to 999 across the whole screen, not pixels), only for something that is not in the list';
function place({ element, x, y }, screen) {
  if (element !== undefined) {
    const found = screen.elements[element - 1];
    if (!found) throw new Error('There is no control ' + element + ' on the latest screen. Observe again and use a listed number.');
    return { point: { space: 'capture_px', x: found.x, y: found.y } };
  }
  if (x === undefined || y === undefined) throw new Error('Give the number of a listed control as element, or both x and y.');
  return point({ x, y }, screen);
}
const where = windows ? 'at normalized coordinates from 0 to 999 on each axis.' : 'on a listed control by its number, or at x and y' + scale + '.';

action('click', 'Click the NOCA screen ' + where,
  { ...byElement, x: position, y: position, button: z.enum(['left', 'middle', 'right']).optional(), count: z.number().int().min(1).max(2).optional().describe('2 opens a file or folder. Leave it out for buttons and menus') },
  '/mouse/click', ({ element, x, y, button, count }, screen) => ({ target: place({ element, x, y }, screen), button, count: clicksFor(screen.elements[element - 1], count) }));
action('drag', 'Drag between two points on the NOCA screenshot using normalized coordinates from 0 to 999.',
  { from: z.object({ x: coordinate, y: coordinate }), to: z.object({ x: coordinate, y: coordinate }) },
  '/mouse/drag', ({ from, to }, size) => ({ from: point(from, size), to: point(to, size) }));
action('scroll', 'Scroll the NOCA screen ' + where,
  { ...byElement, x: position, y: position, direction: z.enum(['up', 'down', 'left', 'right']), amount: z.number().int().min(1).max(1000) },
  '/mouse/scroll', ({ element, x, y, direction, amount }, screen) => ({ target: place({ element, x, y }, screen), direction, amount }));
action('type', 'Type text into the focused control on the NOCA desktop.',
  { text: z.string().min(1).max(500) }, '/keyboard/type',
  // Models sometimes write a final line break as the two characters \n.
  ({ text }) => ({ target: { focused: true }, text: text.replace(/\\n$/, '\n') }));
action('key', 'Press one key or a keyboard shortcut on the NOCA desktop, for example ["enter"] or ["ctrl", "s"].',
  { keys: z.array(z.string().regex(/^[a-zA-Z0-9_+-]{1,32}$/)).min(1).max(4) }, '/keyboard/hotkey',
  ({ keys }) => ({ target: { focused: true }, keys }));

await server.connect(new StdioServerTransport());
