import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {appMatches, gridMove, pendingNotes} from './app-drawer-ui.mjs';

test('appMatches filters by category and every search word', () => {
  const pdf = {label: 'Margin PDF', keywords: 'pdf docs documents', category: 'tools'};
  const memory = {label: 'Memory', keywords: 'ai brain learned', category: 'ai'};
  assert.equal(appMatches(pdf, {}), true);
  assert.equal(appMatches(pdf, {filter: 'tools'}), true);
  assert.equal(appMatches(pdf, {filter: 'ai'}), false);
  assert.equal(appMatches(memory, {filter: 'ai', query: 'BRAIN'}), true);
  assert.equal(appMatches(pdf, {query: '  margin   docs '}), true);
  assert.equal(appMatches(pdf, {query: 'margin brain'}), false);
  assert.equal(appMatches(pdf, {query: ''}), true);
});

test('gridMove walks a 4-column grid without wrapping past the ends', () => {
  assert.equal(gridMove(0, 'ArrowRight', 7), 1);
  assert.equal(gridMove(6, 'ArrowRight', 7), 6);
  assert.equal(gridMove(0, 'ArrowLeft', 7), 0);
  assert.equal(gridMove(1, 'ArrowDown', 7), 5);
  assert.equal(gridMove(3, 'ArrowDown', 7), 3, 'no tile below: stay');
  assert.equal(gridMove(5, 'ArrowUp', 7), 1);
  assert.equal(gridMove(2, 'ArrowUp', 7), null, 'top row leaves the grid');
  assert.equal(gridMove(4, 'Home', 7), 0);
  assert.equal(gridMove(0, 'End', 7), 6);
  assert.equal(gridMove(0, 'Enter', 7), null);
  assert.equal(gridMove(0, 'ArrowRight', 0), null);
  assert.equal(gridMove(1, 'ArrowDown', 9, 3), 4);
});

test('pendingNotes reports add-on changes that apply after restart', () => {
  const notes = pendingNotes([
    {id: 'margin-pdf', title: 'Margin PDF', installed: false, pending: 'install'},
    {id: 'agent-office', title: 'Agent Office', installed: true, pending: 'install'},
    {id: 'acme', title: 'Acme', installed: true, pending: 'remove'},
    {id: 'margin-markdown', title: 'Margin', installed: true, pending: null},
  ]);
  assert.deepEqual([...notes.keys()], ['margin-pdf', 'agent-office', 'acme']);
  assert.equal(notes.get('margin-pdf').note, 'Restart to add');
  assert.equal(notes.get('agent-office').kind, 'update');
  assert.equal(notes.get('acme').kind, 'remove');
  assert.equal(pendingNotes(null).size, 0);
});

test('top bar has Computer Use and the folder chooser is beside Details', async () => {
  const html = await readFile(new URL('./desktop.html', import.meta.url), 'utf8');
  const tools = html.slice(html.indexOf('<div class="mast-tools">'), html.indexOf('</header>'));
  const drawerAt = tools.indexOf('<div id="app-drawer"');
  const bar = tools.slice(0, drawerAt), drawer = tools.slice(drawerAt);
  const ids = part => [...part.matchAll(/<button id="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(ids(bar), ['toggle-computer-use', 'toggle-browser', 'toggle-terminal', 'toggle-code', 'toggle-dashboard', 'toggle-apps', 'open-settings']);
  const chatActions = html.slice(html.indexOf('class="chat-actions"'), html.indexOf('id="messages"'));
  assert.deepEqual(ids(chatActions), ['choose-folder', 'toggle-dock']);
  for (const id of ['toggle-margin', 'toggle-pdf', 'toggle-office', 'toggle-wallet'])
    assert.match(drawer, new RegExp(`<button id="${id}" class="app-tile[^"]*"[^>]*data-category="(tools|ai)"`), id);
  assert.match(drawer, /id="app-search"[^>]*placeholder="Search apps\.\.\."/);
  assert.match(drawer, /id="manage-apps"[^>]*>Manage Apps</);
  assert.match(bar, /id="toggle-apps"[^>]*aria-expanded="false"[^>]*aria-controls="app-drawer"/);
  // Badges that used to sit on bar buttons stay reachable inside their tiles.
  assert.match(html, /id="assistant-badge"/);
  assert.match(drawer, /id="office-badge"/);
});

test('official app tiles fall back to the logo bundled with Nebula when the signed package has none', async () => {
  // Blender Studio 0.1.0 was published before web/blender-logo.png existed, so its tile needs the core copy.
  const logo = await readFile(new URL('./app-icons/nebula-blender.png', import.meta.url));
  assert.ok(logo.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])));
  assert.ok(logo.length <= 256 * 1024);
  const host = await readFile(new URL('./desktop.mjs', import.meta.url), 'utf8');
  assert.match(host, /installed\.assets\?\.has\(icon\)\?join\(installed\.dir,icon\):fileURLToPath\(new URL\('\.\/app-icons\/'\+installed\.id\+'\.png'/);
  const packager = await readFile(new URL('./package-windows.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(packager, /app-icons/, 'the packaged app must include app-icons/');
});
