// The Agent Wallet tab (an add-on): the wallet service's own page in a view beside the chat, like the Agent Office
// tab. The page is served on 127.0.0.1 at a new port and secret path every time the service starts, so the view is
// locked to that origin and rebuilt when it changes; links elsewhere open in the user's browser. The page draws the
// agent's cursor itself from the service's live tool events; Gemma never clicks in it. It has its own browser
// profile, apart from the research browser and the office.
import { createBrowser } from './desktop-browser.mjs';

export const walletPartition = 'agent-wallet';

export function createWalletView(window, { onState } = {}) {
  let browser = null;
  let origin = '';
  let address = '';
  let loaded = false;
  let bounds = null;

  const report = (loading = false) => onState?.({ loaded, loading, ready: Boolean(address) });
  const sameOrigin = url => { try { return new URL(url).origin === origin; } catch { return false; } };

  return {
    /** The service started (or restarted): remember its page. Shown when the tab is open. */
    async setAddress(url) {
      const next = new URL(url);
      if (next.protocol !== 'http:' || next.hostname !== '127.0.0.1') throw new Error('The wallet page must be on 127.0.0.1.');
      // A restart can reuse the port with a different owner-path capability.
      if (browser && (next.origin !== origin || next.pathname !== new URL(address).pathname)) { browser.close(); browser = null; }
      origin = next.origin;
      address = next.href;
      loaded = false;
      browser ??= createBrowser(window, navigation => { loaded = sameOrigin(navigation.url); report(navigation.loading); }, () => {},
        { partition: walletPartition, lockedOrigin: origin });
      await browser.navigate(address, true, false);
      loaded = sameOrigin(browser.url());
      browser.layout(loaded ? bounds : null);
      report();
    },
    /** Close the panel's view without stopping the wallet service; reopening reloads its page. */
    unload() {
      browser?.close();
      browser = null;
      loaded = false;
      report();
    },
    /** The service stopped: hide the page until it starts again. */
    clear() {
      browser?.close();
      browser = null;
      origin = '';
      address = '';
      loaded = false;
      report();
    },
    reload() { return address ? this.setAddress(address) : Promise.resolve(); },
    layout(next) {
      bounds = next;
      browser?.layout(loaded && next ? next : null);
    },
    get ready() { return Boolean(address); },
    get loaded() { return loaded; }
  };
}
