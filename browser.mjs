import { chromium } from 'playwright';
import { createHash } from 'node:crypto';

const viewport = { width: 960, height: 680 };
const digest = buffer => createHash('sha256').update(buffer).digest('hex');
const cursorId = 'gemma-harness-cursor';

export async function openBrowser(target, { headless = false } = {}) {
  const origin = new URL(target).origin;
  const browser = await chromium.launch({ channel: 'msedge', headless });
  try {
    const context = await browser.newContext({ viewport, acceptDownloads: false, serviceWorkers: 'block' });
    const page = await context.newPage();
    context.on('page', popup => { if (popup !== page) void popup.close().catch(() => {}); });
    page.on('dialog', dialog => void dialog.dismiss().catch(() => {}));
    await context.route('**/*', async route => {
      const request = route.request();
      const permitted = new URL(request.url()).origin === origin && ['GET', 'HEAD'].includes(request.method());
      if (!permitted) return route.abort('blockedbyclient');
      const response = await route.fetch({ maxRedirects: 0, timeout: 12000 }).catch(() => null);
      if (!response) return route.abort('failed');
      try {
        if (response.status() >= 300 && response.status() < 400) return await route.abort('blockedbyclient');
        return await route.fulfill({ response });
      } finally {
        await response.dispose();
      }
    });
    await context.routeWebSocket(/.*/, socket => socket.close());
    await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 20000 });
    let observation = null;
    let sequence = 0;
    const screenshot = () => page.screenshot({ type: 'png', animations: 'disabled', timeout: 7000 });

    async function observe(visual = false) {
      const url = page.url();
      const tree = await page.locator('body').ariaSnapshot({ timeout: 7000 });
      const image = visual ? await screenshot() : null;
      observation = { id: ++sequence, url, tree, imageHash: image && digest(image) };
      return {
        data: { observation: sequence, url, viewport, page: tree.slice(0, 9000) },
        image
      };
    }

    async function run(name, args) {
      if (name === 'browser_observe') return observe(args.visual);
      const current = observation;
      if (!current || args.observation !== current.id || page.url() !== current.url) {
        throw new Error('Observation is stale. Observe again before acting.');
      }
      observation = null;
      if (name === 'browser_scroll') {
        await page.mouse.wheel(0, args.dy);
        return { data: { url: page.url(), status: 'Scrolled. Observe again.' } };
      }
      let point;
      if (name === 'browser_click_point') {
        if (!current.imageHash || digest(await screenshot()) !== current.imageHash) {
          throw new Error('Screen changed or no screenshot exists. Observe visually again.');
        }
        point = { x: args.x, y: args.y };
      } else {
        if (await page.locator('body').ariaSnapshot({ timeout: 5000 }) !== current.tree) {
          throw new Error('Page changed. Observe again before clicking.');
        }
        const element = page.getByRole(args.role, { name: args.label, exact: true });
        await element.click({ trial: true, timeout: 4000 });
        const box = await element.boundingBox();
        if (!box) throw new Error('Control is no longer visible.');
        point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      }
      await page.mouse.move(point.x, point.y, { steps: 8 });
      await page.evaluate(({ x, y, id }) => {
        let cursor = document.getElementById(id);
        if (!cursor) {
          cursor = document.createElement('div');
          cursor.id = id;
          cursor.setAttribute('aria-hidden', 'true');
          document.documentElement.append(cursor);
        }
        cursor.style.cssText = [
          'position:fixed;pointer-events:none;z-index:2147483647',
          'width:22px;height:22px;border:2px solid #fff;border-radius:50%',
          'box-shadow:0 0 0 2px #273fe8;background:#4566ff55;box-sizing:border-box',
          'transform:translate(-50%,-50%)', 'left:' + x + 'px', 'top:' + y + 'px'
        ].join(';');
      }, { ...point, id: cursorId });
      await page.mouse.click(point.x, point.y);
      return { data: { url: page.url(), status: 'Clicked. Observe again to verify.', ...point } };
    }

    return { run, close: () => browser.close(), page };
  } catch (error) {
    await browser.close();
    throw error;
  }
}
