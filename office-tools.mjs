// Gemma's hands in Agent Office's own page: look at it, then click, type, choose, press keys and scroll with the
// visible cursor, in the app's Agent Office tab where the user watches. The same rules as the app's browser apply:
// element numbers come from the latest look, and a click that sends, approves, accepts, merges or deletes something
// asks the user first. Delegating through the connector tools (mcp_office_*) stays the main way to give work out;
// these tools are for what only the office's screens can do, and for showing the user what is happening.

const keys = ['Enter', 'Escape', 'Tab', 'Backspace', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End', 'Space'];
const element = { type: 'integer', minimum: 0, maximum: 500 };

const definitions = [
  ['office_look', 'Open Agent Office in its tab (starting it if needed) and look at it: a screenshot plus the page text and its numbered controls. ' +
    'Look first, and look again after every action to see what changed. Set visual to false for text only. ' +
    'Agent Office is not the web browser: act on it only with office_ tools, never browser_ tools.', { visual: { type: 'boolean' } }, []],
  ['office_click', 'Click a control in Agent Office by its [number] from the latest office_look. Clicks that approve, accept, merge, send or delete ask the user first.',
    { element }],
  ['office_type', 'Type into a text field in Agent Office by its [number] from the latest office_look. Replaces the text unless clear is false; submit presses Enter afterwards.',
    { element, text: { type: 'string', maxLength: 5000 }, submit: { type: 'boolean' }, clear: { type: 'boolean' } }, ['element', 'text']],
  ['office_select', 'Choose an option in an Agent Office dropdown by its [number] and the option text.',
    { element, option: { type: 'string', minLength: 1, maxLength: 200 } }],
  ['office_press', 'Press a key in Agent Office, for example Escape to close a dialog or Enter to confirm.', { key: { type: 'string', enum: keys } }],
  ['office_scroll', 'Scroll the Agent Office page vertically in pixels (positive is down). Look again afterwards.',
    { dy: { type: 'integer', minimum: -1500, maximum: 1500 } }],
  ['office_click_point', 'Click a spot in the latest office_look screenshot, for example a desk or an agent in the office scene, which has no numbered control. ' +
    'Coordinates are normalized: top left (0,0), bottom right (999,999).',
    { x: { type: 'integer', minimum: 0, maximum: 999 }, y: { type: 'integer', minimum: 0, maximum: 999 } }],
  ['office_read', 'Read the longer text on the current Agent Office screen (a report, a log, a diff) in sections, starting at offset 0.',
    { offset: { type: 'integer', minimum: 0, maximum: 50000 } }]
];

const engineName = { office_look: 'browser_observe', office_click: 'browser_click', office_type: 'browser_type', office_select: 'browser_select',
  office_press: 'browser_press', office_scroll: 'browser_scroll', office_click_point: 'browser_click_point', office_read: 'browser_read' };
const keepsLook = new Set(['office_click', 'office_type', 'office_select', 'office_press', 'office_read']);

/** The numbered controls in a look's page text: { id: { role, label } }. */
export function parseControls(page) {
  const controls = {};
  for (const line of String(page ?? '').split('\n')) {
    const match = /^\[(\d+)\] (\S+) ("(?:[^"\\]|\\.)*")/.exec(line);
    if (!match) continue;
    try { controls[match[1]] = { role: match[2], label: JSON.parse(match[3]) }; } catch { /* not a control line */ }
  }
  return controls;
}

/** Engine errors name the browser tools; in the office the same advice means office_look. */
const officeWords = message => String(message).replace(/\bbrowser_observe\b/g, 'office_look').replace(/\bbrowser_(click|type|select)\b/g, 'office_$1');

/** The office page redraws itself with live updates, which renumbers its controls. */
const redrawn = /no longer on the page|Observe this page first|Element numbers come from/i;

/**
 * The office tools. browser is the office view's engine ({ run, preflight }); open() starts the office and shows
 * its tab, resolving once it is visible; approve(request) asks the user and resolves true or false.
 */
export function officeTools({ browser, open, approve }) {
  let latest = null;
  let controls = {};
  const run = async (name, args) => {
    await open();
    const engine = engineName[name];
    const input = { ...args };
    if (name === 'office_look') {
      const output = await browser.run(engine, { visual: args.visual !== false });
      latest = output.data;
      controls = parseControls(output.data.page);
      // The engine's text names the browser tools; here the same numbers go with the office tools.
      const page = officeWords(output.data.page ?? '');
      return { data: { ...output.data, page, note: 'This is Agent Office, not the web browser. Use the [numbers] with office_click, office_type and office_select (never browser_ tools), then office_look again.' }, image: output.image };
    }
    // Scrolling and clicking a spot work from the latest look; the numbered controls check their own freshness.
    if (!keepsLook.has(name) && !latest) throw new Error('Look at the office first with office_look.');
    if (latest) input.observation = latest.observation;
    if (name === 'office_click_point') {
      if (!latest?.viewport) throw new Error('Look at the office first with office_look (with the screenshot).');
      input.x = Math.round(args.x * (latest.viewport.width - 1) / 999);
      input.y = Math.round(args.y * (latest.viewport.height - 1) / 999);
    }
    const act = async values => {
      const gate = await browser.preflight?.(engine, values);
      if (gate) {
        const allowed = await approve({ name: 'office_action', args, risk: 'external', title: gate.title.replace(/ on 127\.0\.0\.1:\d+$/, ' in Agent Office'), detail: gate.detail, undoable: false });
        if (!allowed) throw new Error('The user declined this action in Agent Office. Do not retry it; ask the user how to proceed.');
      }
      return browser.run(engine, values);
    };
    let output;
    try {
      output = await act(input);
    } catch (error) {
      // A live update redrew the control: look again without a screenshot and use the control with the same role
      // and name, once. Anything else is reported in office words.
      const wanted = controls[args.element];
      if (!('element' in args) || !wanted || !redrawn.test(error.message)) throw new Error(officeWords(error.message));
      const again = await browser.run('browser_observe', { visual: false });
      latest = { ...again.data, viewport: again.data.viewport ?? latest?.viewport };
      controls = parseControls(again.data.page);
      const match = Object.entries(controls).find(([, control]) => control.role === wanted.role && control.label === wanted.label);
      if (!match) throw new Error('The office redrew its screen and ' + wanted.role + ' "' + wanted.label + '" is no longer there. Call office_look and choose again.');
      output = await act({ ...input, element: Number(match[0]), observation: latest.observation }).catch(retry => { throw new Error(officeWords(retry.message)); });
      output = { ...output, data: { ...output.data, note: 'The office had redrawn its screen, so the same ' + wanted.role + ' is now [' + match[0] + '].' } };
    }
    if (!keepsLook.has(name)) latest = null;
    return { data: { ...output.data, ...(output.data?.status ? { status: officeWords(output.data.status) } : {}) }, image: output.image };
  };
  return definitions.map(([name, description, properties, required = Object.keys(properties)]) => ({
    risk: 'read',
    definition: { type: 'function', function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } } },
    run: args => run(name, args ?? {})
  }));
}
