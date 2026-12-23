import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {initializePanelCollapse, chatsCollapsedKey} from './panel-collapse.mjs';

function fakeElement() {
  const attrs = {}, listeners = {}, classes = new Set(), props = {};
  return {attrs, classes, props, title: '',
    setAttribute(name, value) { attrs[name] = value; },
    addEventListener(type, fn) { listeners[type] = fn; },
    click() { listeners.click?.(); },
    querySelector: () => null,
    style: {setProperty(name, value) { props[name] = value; }},
    classList: {toggle(name, on) { on ? classes.add(name) : classes.delete(name); return on; }, contains: name => classes.has(name)}};
}
function setup(stored) {
  const elements = Object.fromEntries(['toggle-chats', 'expand-panel'].map(id => [id, fakeElement()]));
  globalThis.document = {getElementById: id => elements[id]};
  const data = new Map(stored ? [[chatsCollapsedKey, stored]] : []), changes = [];
  const storage = {getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value)};
  const main = fakeElement();
  const api = initializePanelCollapse({main, storage, onChange: () => changes.push(1)});
  return {api, main, elements, data, changes};
}

test('one Chats tab folds the sidebar away and back, and the choice is remembered', () => {
  const {api, main, elements, data, changes} = setup();
  const tab = elements['toggle-chats'];
  assert.equal(api.chatsCollapsed(), false);
  assert.equal(tab.attrs['aria-expanded'], 'true');
  tab.click();
  assert.equal(main.classes.has('chats-collapsed'), true);
  assert.equal(main.props['--chats-edge'], '0px', 'the tab moves to the window edge');
  assert.equal(data.get(chatsCollapsedKey), '1');
  assert.equal(tab.attrs['aria-expanded'], 'false');
  assert.equal(tab.attrs['aria-label'], 'Show chats');
  tab.click();
  assert.equal(api.chatsCollapsed(), false);
  assert.equal(data.get(chatsCollapsedKey), '0');
  assert.equal(tab.attrs['aria-label'], 'Hide chats');
  assert.equal(changes.length, 2);
});

test('remembered folded Chats is restored at start without a layout pass', () => {
  const {api, elements, changes} = setup('1');
  assert.equal(api.chatsCollapsed(), true);
  assert.equal(elements['toggle-chats'].attrs['aria-expanded'], 'false');
  assert.equal(changes.length, 0);
});

test('Expand gives the open panel the chat width and is undone when the panel closes', () => {
  const {api, main, elements} = setup();
  const expand = elements['expand-panel'];
  expand.click();
  assert.equal(main.classes.has('panel-expanded'), true);
  assert.equal(expand.attrs['aria-pressed'], 'true');
  assert.equal(expand.attrs['aria-label'], 'Restore panel');
  expand.click();
  assert.equal(api.expanded(), false);
  expand.click();
  api.dockClosed();
  assert.equal(api.expanded(), false);
  assert.equal(expand.attrs['aria-pressed'], 'false');
});

test('the old Hide chat buttons are gone; Margin and PDF use the shared Expand', async () => {
  const html = await readFile(new URL('./desktop.html', import.meta.url), 'utf8');
  for (const id of ['collapse-chats', 'expand-chats', 'collapse-chat', 'show-chat']) assert.doesNotMatch(html, new RegExp(`id="${id}"`), id);
  assert.match(html, /<main>\s*<button id="toggle-chats"/, 'the Chats tab lives outside every header');
  assert.match(html, /id="expand-panel"[^>]*>.*?<\/button><button id="close-dock"/s);
  const ui = await readFile(new URL('./desktop-ui.mjs', import.meta.url), 'utf8'), margin = await readFile(new URL('./margin-ui.mjs', import.meta.url), 'utf8');
  assert.match(ui, /expand:\(\)=>panelHostAction\('pdf','expand',showTab\)/);
  assert.match(margin, /panelHostAction\('margin',data\.action,showTab\)/);
  assert.doesNotMatch(ui + margin, /margin-focused|pdf-focused/);
});
