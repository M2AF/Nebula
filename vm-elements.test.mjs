import assert from 'node:assert/strict';
import test from 'node:test';
import { runAgent } from './agent.mjs';
import { clicksFor, vmElements } from './vm-elements.mjs';

const screen = { width: 1280, height: 800 };
const value = text => ({ status: 'present', value: text });
let refs = 0;
function node(role, name, box, { parent, states = [], actions = [], text, ...rest } = {}) {
  const [x, y, width, height] = box ?? [];
  return { ref: '@e' + ++refs, parent_ref: parent?.ref, role, name: value(name), description: value(''), actions, enabled: true, focused: false,
    visible: Boolean(box), states: ['showing', ...states], text: text === undefined ? { status: 'not_supported' } : value(text),
    value: { status: 'not_supported' }, ...(box ? { bounds: { x, y, width, height } } : {}), ...rest };
}
const press = { actions: ['press'] };

test('open menu items are listed with their exact centre', () => {
  const panel = node('application', 'xfce4-panel');
  const bar = node('window', '', [0, 0, 1280, 27], { parent: panel });
  const popup = node('window', '', [-6, 22, 185, 270], { parent: panel });
  const { elements, text } = vmElements([panel, bar, node('button', 'Applications', [0, 0, 102, 26], { parent: bar, ...press }), popup,
    node('menu_item', 'Mousepad', [171, 232, 171, 25], { parent: popup, ...press }),
    node('button', 'Off screen', [488, 870, 48, 48], { parent: bar, ...press })], screen);
  assert.match(text, /\[1\] button "Applications"\n\[2\] menu item "Mousepad"$/);
  assert.deepEqual([elements[1].x, elements[1].y], [257, 245]);
});

test('only files and text can be double-clicked', () => {
  assert.deepEqual(['button', 'menu', 'menu_item', 'table_cell', 'text'].map(role => clicksFor({ role }, 2)), [1, 1, 1, 2, 2]);
  assert.equal(clicksFor(undefined, 2), 2);
});

test('controls behind the active window or without real positions are left out', () => {
  const pluto = node('application', 'pluto'), pad = node('application', 'mousepad');
  const web = node('window', 'Pluto', [0, 0, 1280, 773], { parent: pluto });
  const main = node('window', 'Untitled 1 - Mousepad', [300, 200, 640, 480], { parent: pad });
  const dialog = node('dialog', 'Save As', [320, 220, 600, 400], { parent: pad, states: ['active'] });
  const { text } = vmElements([pluto, web, node('button', 'Tabs', [0, 0, 87, 32], { parent: web, ...press }), pad, main,
    node('menu', 'File', [300, 220, 40, 25], { parent: main, ...press }), dialog,
    node('text', 'Name', [400, 240, 400, 30], { parent: dialog, actions: ['set_text'], text: 'a\nb', focused: true }),
    node('password_text', '', [400, 280, 400, 30], { parent: dialog, text: 'secret', protected: true })], screen);
  assert.equal(text, ['Active window: "Save As"', 'Other open windows: "Pluto", "Untitled 1 - Mousepad"', 'Controls you can click by number:',
    '[1] text "Name" containing "a ⏎ b" (focused)', '[2] password text containing ""'].join('\n'));
});

test('terminal output keeps its lines and icons inside a field are left out', () => {
  const app = node('application', 'xfce4-terminal');
  const main = node('window', 'Terminal', [450, 280, 820, 520], { parent: app, states: ['active'] });
  const { elements, text } = vmElements([app, main, node('icon', 'dialog-error-symbolic', [460, 300, 16, 16], { parent: main, actions: ['activate'] }),
    node('terminal', 'Terminal', [457, 337, 802, 458], { parent: main, actions: ['menu'], focused: true, text: '$ ls ~\nDesktop    notes.txt\n$ \n\n\n' })], screen);
  assert.equal(elements[0].line, 'terminal "Terminal" (focused)');
  assert.equal(text, ['Active window: "Terminal"', 'Controls you can click by number:', '[1] terminal "Terminal" (focused)',
    'Text in the terminal window, newest at the bottom:', '$ ls ~', 'Desktop    notes.txt', '$'].join('\n'));
});

test('a stalled VM task keeps thinking and is told what it already did', async () => {
  const seen = [];
  const click = { content: '', tool_calls: [{ function: { name: 'mcp_noca_lite_click', arguments: { element: 1, remaining: 'open the file, report' } } }] };
  const stall = { content: '', tool_calls: [], doneReason: 'repetition' };
  const replies = [click, stall, stall, click, { content: 'The menu is open.' }];
  await runAgent({
    objective: 'Click it in the Ubuntu VM', task: 'Click it in the Ubuntu VM', approve: async () => true, record: () => {},
    settings: { model: 'gemma4:12b', numCtx: 8192, maxSteps: 9, think: true, thinkingEffort: 'full' },
    extraTools: [{ definition: { type: 'function', function: { name: 'mcp_noca_lite_click', description: 'Click', parameters: { type: 'object', properties: { element: { type: 'integer' }, remaining: { type: 'string' } } } } },
      risk: 'write', server: 'noca_lite', run: async () => ({ data: { result: 'Done: click menu item "Mousepad"\nScreen 2' } }) }],
    infer: async (messages, tools, options) => { seen.push([options?.settingsPatch?.thinkingEffort, messages.at(-1).content]); return replies.shift(); }
  });
  assert.deepEqual(seen.map(([effort]) => effort), [undefined, undefined, 'concise', 'off', undefined]);
  assert.match(seen[2][1], /for this task, so do not start over:\n1\. click menu item "Mousepad"\n.*still to do: open the file, report\n/);
});
