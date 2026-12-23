// Gemma's screen tools for Agent Office: they open the tab first, map to the browser engine, scale screenshot
// clicks, and ask the user before a consequential click.
import assert from 'node:assert/strict';
import test from 'node:test';
import { officeTools } from './office-tools.mjs';

function fakeEngine({ gate = null } = {}) {
  const calls = [];
  return {
    calls,
    async preflight(name, args) { return typeof gate === 'function' ? gate(name, args) : gate; },
    async run(name, args) {
      calls.push({ name, args });
      if (name === 'browser_observe') return { data: { observation: 7, url: 'http://127.0.0.1:4317/', viewport: { width: 1000, height: 500 }, page: 'Agent Office\n\nInteractive elements (use the number with browser_click, browser_type, browser_select):\n[1] tab "Board"' }, image: Buffer.from('png') };
      return { data: { status: 'done ' + name } };
    }
  };
}

const byName = tools => Object.fromEntries(tools.map(tool => [tool.definition.function.name, tool]));

test('every office tool opens the office tab first and maps to the browser engine', async () => {
  const engine = fakeEngine();
  let opened = 0;
  const tools = byName(officeTools({ browser: engine, open: async () => { opened++; }, approve: async () => true }));
  assert.deepEqual(Object.keys(tools).sort(), ['office_click', 'office_click_point', 'office_look', 'office_press', 'office_read', 'office_scroll', 'office_select', 'office_type']);
  const look = await tools.office_look.run({});
  assert.ok(look.image, 'the screenshot goes back to Gemma');
  assert.match(look.data.page, /use the number with office_click, office_type, office_select/);
  assert.doesNotMatch(look.data.page, /browser_/, 'the office look never points Gemma at the browser tools');
  assert.equal(engine.calls[0].args.visual, true, 'looks include a screenshot unless visual is false');
  await tools.office_click.run({ element: 3 });
  await tools.office_type.run({ element: 4, text: 'hello' });
  assert.deepEqual(engine.calls.map(call => call.name), ['browser_observe', 'browser_click', 'browser_type']);
  assert.equal(opened, 3);
  for (const tool of Object.values(tools)) assert.equal(tool.risk, 'read', 'a consequential click is gated per click, not per tool');
});

test('spot clicks are scaled from the latest screenshot and need a look first', async () => {
  const engine = fakeEngine();
  const tools = byName(officeTools({ browser: engine, open: async () => {}, approve: async () => true }));
  await assert.rejects(tools.office_click_point.run({ x: 500, y: 500 }), /Look at the office first/);
  await tools.office_look.run({});
  await tools.office_click_point.run({ x: 999, y: 0 });
  const click = engine.calls.at(-1);
  assert.equal(click.name, 'browser_click_point');
  assert.deepEqual([click.args.x, click.args.y, click.args.observation], [999, 0, 7]);
  await assert.rejects(tools.office_scroll.run({ dy: 200 }), /Look at the office first/, 'a spot click uses up the look');
});

test('when a live update redraws a control, the same control is found by role and name and clicked once', async () => {
  const pages = [
    'Interactive elements (use the number with browser_click, browser_type, browser_select):\n[1] tab "Office"\n[2] tab "Board"',
    'Interactive elements (use the number with browser_click, browser_type, browser_select):\n[5] tab "Office"\n[6] tab "Board"'
  ];
  let looks = 0;
  const clicks = [];
  const engine = {
    async preflight() { return null; },
    async run(name, args) {
      if (name === 'browser_observe') return { data: { observation: ++looks, viewport: { width: 800, height: 600 }, page: pages[Math.min(looks - 1, 1)] } };
      clicks.push(args.element);
      if (args.element === 2) throw new Error('Element [2] is no longer on the page. Call browser_observe again.');
      return { data: { status: 'Clicked [' + args.element + '] tab "Board". Observe again to verify.' } };
    }
  };
  const tools = byName(officeTools({ browser: engine, open: async () => {}, approve: async () => true }));
  await tools.office_look.run({});
  const result = await tools.office_click.run({ element: 2 });
  assert.deepEqual(clicks, [2, 6], 'retried once with the redrawn number');
  assert.match(result.data.note, /same tab is now \[6\]/);
  const gone = { ...engine, async run(name, args) {
    if (name === 'browser_observe') return { data: { observation: 9, page: '[1] tab "Office"' } };
    throw new Error('Element [' + args.element + '] is no longer on the page. Call browser_observe again.');
  } };
  const lost = byName(officeTools({ browser: gone, open: async () => {}, approve: async () => true }));
  await lost.office_look.run({});
  await assert.rejects(lost.office_click.run({ element: 1 }), error => !/browser_/.test(error.message) && /office_look/.test(error.message));
});

test('a consequential click asks the user, and a refusal stops it', async () => {
  const asked = [];
  const engine = fakeEngine({ gate: { title: 'Click "Accept and merge into main" on 127.0.0.1:4317', detail: 'button' } });
  const deny = byName(officeTools({ browser: engine, open: async () => {}, approve: async request => { asked.push(request); return false; } }));
  await assert.rejects(deny.office_click.run({ element: 9 }), /declined this action in Agent Office/);
  assert.equal(asked[0].title, 'Click "Accept and merge into main" in Agent Office');
  assert.equal(asked[0].risk, 'external');
  assert.ok(!engine.calls.some(call => call.name === 'browser_click'), 'nothing was clicked');
  const allow = byName(officeTools({ browser: engine, open: async () => {}, approve: async () => true }));
  await allow.office_click.run({ element: 9 });
  assert.equal(engine.calls.at(-1).name, 'browser_click');
});
