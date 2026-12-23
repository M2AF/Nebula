// The Agent Office tab: the office's own page (served by its local server) in a view beside the chat. It runs on the
// same engine as the app's browser, locked to the office's address, so Gemma can look at it and click and type in
// it with the visible cursor while the user watches. Links to anything else open in the user's own browser. The
// office keeps its own profile, so its settings survive restarts and stay apart from the research browser.
import { officeOrigin } from './agent-office.mjs';
import { createBrowser } from './desktop-browser.mjs';

export const officePartition = 'persist:agent-office';

const isOffice = url => { try { return new URL(url).origin === officeOrigin; } catch { return false; } };

/** The office page for this panel, on a project folder when the chat has one. */
export function officeAddress(project = '') {
  const query = new URLSearchParams({ embed: 'harness' });
  if (project) query.set('project', project);
  return officeOrigin + '/?' + query;
}

export function createOfficeView(window, { onState } = {}) {
  let wantedProject = '';
  let shownAddress = '';
  let loaded = false;
  let visible = false;
  let stale = false;
  let browser = null;
  let pendingCss = '';

  const ensureBrowser = () => {
    if (browser) return browser;
    browser = createBrowser(window, navigation => {
      loaded = !stale && isOffice(navigation.url);
      onState?.({ loaded, loading: navigation.loading, url: navigation.url });
    }, () => {}, { partition: officePartition, lockedOrigin: officeOrigin });
    if (pendingCss) void browser.setPageStyle(pendingCss);
    return browser;
  };

  return {
    /** The engine Gemma's office tools drive (created lazily on first use). */
    get browser() { return ensureBrowser(); },
    setPageStyle(css) {
      pendingCss = String(css || '');
      return browser ? browser.setPageStyle(pendingCss) : Promise.resolve();
    },
    /**
     * Load the office page unless it is already showing for this project. It opens in the layout made for this
     * panel (?embed=harness) and on the chat's folder (?project=), so the office shows the same project.
     */
    async load({ force = false, project } = {}) {
      if (project !== undefined) wantedProject = project;
      const address = officeAddress(wantedProject);
      if (loaded && !force && address === shownAddress) return;
      stale = false;
      const view = ensureBrowser();
      await view.navigate(address, true, false);
      shownAddress = address;
      loaded = isOffice(view.url());
      onState?.({ loaded, loading: false, url: view.url() });
    },
    reload() { return this.load({ force: true }); },
    /** After the office stops or its panel is closed: unload the page until it is opened again. */
    async unload() {
      stale = true;
      loaded = false;
      visible = false;
      shownAddress = '';
      if (browser) {
        browser.layout(null);
        await browser.blank?.();
      }
      onState?.({ loaded, loading: false, url: '' });
    },
    layout(bounds) {
      visible = Boolean(bounds) && loaded;
      if (!browser) return;
      browser.layout(visible ? bounds : null);
    },
    get loaded() { return loaded; },
    get visible() { return visible; }
  };
}
