import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { consequentialWords, formatMarks, markPage } from './page-marks.mjs';

const html = `<!doctype html><body style="font:16px system-ui;margin:20px">
  <a href="https://example.com/docs">Docs</a>
  <div style="height:80px"></div>
  <button id="go">Go</button>
  <button style="display:none">Hidden</button>
  <label for="q">Search</label><input id="q" value="old">
  <form role="search" action="/find"><input type="search" id="find" aria-label="Find"><button>Find it</button></form>
  <form method="post" action="/send"><input id="msg" aria-label="Message"><button>Go post</button></form>
  <input type="password" id="pw" aria-label="Password">
  <select id="s"><option>One</option><option value="2">Two</option></select>
  <input type="checkbox" id="c" aria-label="Agree" checked>
  <div id="host"></div>
  <div style="height:3000px"></div>
  <button>Far below</button>
  <div id="cover" style="position:fixed;left:0;top:0;width:100%;height:60px;background:#fff"></div>
  <script>
    document.getElementById('host').attachShadow({ mode: 'open' }).innerHTML = '<button>Shadow action</button>';
  </script>
</body>`;

const call = (page, args) => page.evaluate(([source, input]) => (0, eval)('(' + source + ')')(input), [markPage.toString(), args]);

test('numbers visible elements, respects occlusion, and acts on them', { timeout: 30000 }, async t => {
  const browser = await chromium.launch({ channel: 'msedge' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  await page.setContent(html);
  const { generation, items } = await call(page, { operation: 'collect' });
  const labels = items.map(item => item.label);
  assert.ok(!labels.includes('Docs'), 'An element under the fixed cover is not listed.');
  assert.ok(!labels.includes('Hidden'));
  assert.ok(labels.includes('Shadow action'), 'Open shadow roots are searched.');
  assert.ok(!labels.includes('Far below'), 'Elements far outside the viewport are skipped.');
  const search = items.find(item => item.label === 'Search');
  assert.equal(search.value, 'old');
  const password = items.find(item => item.label === 'Password');
  assert.ok(password.sensitive);
  assert.deepEqual(items.find(item => item.role === 'combobox').options, ['One', 'Two']);
  assert.equal(items.find(item => item.label === 'Agree').checked, true);

  const focus = await call(page, { operation: 'focus', index: search.id, generation, clear: true });
  assert.ok(focus.focused);
  await page.keyboard.insertText('new text');
  assert.equal(await page.inputValue('#q'), 'new text');
  assert.equal((await call(page, { operation: 'focus', index: password.id, generation, clear: true })).info.sensitive, true);
  const select = items.find(item => item.role === 'combobox');
  assert.equal((await call(page, { operation: 'select', index: select.id, generation, option: 'two' })).selected, 'Two');
  assert.equal(await page.inputValue('#s'), '2');
  assert.match((await call(page, { operation: 'select', index: select.id, generation, option: 'Three' })).error, /Options: One \| Two/);
  assert.match((await call(page, { operation: 'info', index: 0, generation: 1 })).error, /older observation/);
  const info = label => call(page, { operation: 'info', index: items.find(item => item.label === label).id, generation }).then(result => result.info);
  assert.equal((await info('Find')).search, true);
  assert.equal((await info('Find it')).search, true);
  assert.equal((await info('Find it')).submit, true);
  assert.equal((await info('Message')).search, false);
  assert.equal((await info('Go post')).submit, true);
  assert.equal((await info('Go post')).search, false);
  const go = items.find(item => item.label === 'Go');
  const { point } = await call(page, { operation: 'point', index: go.id, generation });
  assert.equal(point.hit, true);

  assert.ok(await call(page, { operation: 'overlay' }) >= 5);
  assert.equal(await page.locator('#gemma-harness-marks').count(), 1);
  await call(page, { operation: 'clear-overlay' });
  assert.equal(await page.locator('#gemma-harness-marks').count(), 0);

  await page.evaluate(() => document.getElementById('go').remove());
  assert.match((await call(page, { operation: 'point', index: go.id, generation })).error, /no longer on the page/);
  assert.match(formatMarks(items), /\[\d+\] textbox "Password" value="" sensitive\(user must type\)/);
});

test('consequential wording detection', () => {
  for (const label of ['Send message', 'Place order', 'Delete repository', 'Post', 'Confirm transfer']) assert.match(label, consequentialWords);
  for (const label of ['Next page', 'Show more', 'Settings', 'Search']) assert.doesNotMatch(label, consequentialWords);
});
