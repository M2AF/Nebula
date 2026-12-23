import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openBrowser } from './browser.mjs';
import { startFixture } from './fixture.mjs';
import { validateCall } from './tools.mjs';
import { runAgent } from './agent.mjs';

test('reject unavailable tools and out-of-bounds coordinates', () => {
  assert.throws(() => validateCall('shell', {}), /unavailable/);
  assert.throws(() => validateCall('browser_click_point', { x: 1000, y: 5 }), /Invalid/);
});

test('browser recovers a stale observation and verifies a canvas click', { timeout: 25000 }, async t => {
  const fixture = await startFixture();

  const browser = await openBrowser(fixture.target, { headless: true }).catch(async error => { await fixture.close(); throw error; });
  t.after(async () => { await browser.close(); await fixture.close(); });
  const stale = await browser.run('browser_observe', { visual: true });
  const fresh = await browser.run('browser_observe', { visual: true });
  assert.ok(fresh.image.length > 1000);
  assert.match(fresh.data.page, /DECOY-000/);
  assert.doesNotMatch(fresh.data.page, /Verified code:/);
  const point = { x: 520, y: 444 };
  await assert.rejects(browser.run('browser_click_point', { observation: stale.data.observation, ...point }), /stale/);
  await browser.page.locator('h1').evaluate(el => { el.textContent = 'Browser lab updated'; });
  await assert.rejects(browser.run('browser_click_point', { observation: fresh.data.observation, ...point }), /Screen changed/);
  const recovered = await browser.run('browser_observe', { visual: true });
  await browser.run('browser_click_point', { observation: recovered.data.observation, ...point });
  const verified = await browser.run('browser_observe', { visual: false });
  assert.match(verified.data.page, new RegExp(fixture.token));
  assert.equal(await browser.page.locator('#gemma-harness-cursor').count(), 1);
});

test('tool loop returns validation errors and attaches screenshots to model turns', async () => {
  const requests = [
    { tool_calls: [{ function: { name: 'shell', arguments: {} } }] },
    { tool_calls: [{ function: { name: 'browser_observe', arguments: { visual: true } } }] },
    { content: 'Done' }
  ];
  const trace = [];
  const result = await runAgent({
    target: 'https://example.com', task: 'Observe', record: event => trace.push(event),
    browser: { run: async () => ({ data: { observation: 1 }, image: Buffer.from('image') }) },
    infer: async messages => {
      if (requests.length === 1) assert.deepEqual(messages.at(-1).images, ['aW1hZ2U=']);
      return requests.shift();
    }
  });
  assert.equal(result, 'Done');
  assert.equal(trace[0].result.ok, false);
  assert.equal(trace[1].visual, true);
});
