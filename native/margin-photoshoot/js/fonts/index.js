// Margin Photoshoot fonts. Entry points for the editor (contract v1 in the project task board):
//   prepareFonts(doc)  -> Promise<string[]>   register the faces a document uses, before measuring; returns missing names
//   mountFonts(root, {layer, preview, commit, cancel}) -> cleanup()
// Extras: configureFonts({request}) to supply the host route, fontNames() and fontStackFor(name) for agent tools.
import {createLibrary, primaryName} from './library.js';
import {openStore} from './storage.js';
import {createPicker} from './picker.js';

// ----- Host route -----
// By default this module talks to the host itself, with the same messages as the editor's own request(). Its ids carry a
// prefix, so the two never answer each other. The host relays the actions listed in host.mjs and refuses all others.
const pending = new Map(); let sequence = 0, listening = false, custom = null;
function hostRequest(action, data = {}) {
  if (custom) return Promise.resolve().then(() => custom(action, data));
  if (window.parent === window) return Promise.reject(Error('This is only available inside Nebula or the Margin Photoshoot app.'));
  if (!listening) {
    listening = true;
    window.addEventListener('message', event => {
      if (event.source !== window.parent || !event.data?.nebulaPhotoshoot || event.data.type !== 'reply') return;
      const item = pending.get(event.data.id); if (!item) return; pending.delete(event.data.id); clearTimeout(item.timer);
      if (event.data.error) item.reject(Error(event.data.error === 'Unknown Photoshoot action.' ? 'This version of the app cannot download fonts yet.' : event.data.error)); else item.resolve(event.data.value);
    });
  }
  const id = 'fonts-' + ++sequence;
  return new Promise((resolve, reject) => {
    pending.set(id, {resolve, reject, timer: setTimeout(() => { pending.delete(id); reject(Error('The font download took too long. Check your internet connection.')); }, 45000)});
    window.parent.postMessage({photoshoot: true, type: 'request', id, action, ...data}, '*');
  });
}
/** Use the editor's own request(action, data) instead of the built-in route. */
export function configureFonts({request} = {}) { custom = request || null; }

// ----- Installed fonts -----
// A font exists when it changes the width of a sample against two different fallbacks. Needs no permission.
const tested = new Map(); let ctx;
function installedTest(name) {
  if (tested.has(name)) return tested.get(name);
  ctx ??= document.createElement('canvas').getContext('2d'); const sample = 'mmWli10&@Qgß', width = font => { ctx.font = font; return ctx.measureText(sample).width; };
  const found = ['monospace', 'serif'].some(fallback => Math.abs(width(`72px "${name.replace(/["\\]/g, '')}", ${fallback}`) - width('72px ' + fallback)) > 0.01);
  tested.set(name, found); return found;
}

const assetUrl = name => new URL('../../assets/fonts/files/' + name, import.meta.url).href;
export const library = createLibrary({store: globalThis.indexedDB ? openStore() : null, request: hostRequest, assetUrl, installedTest});

/** Registers every face the document's text layers use. Call before measuring, and again after text or font changes. */
export const prepareFonts = doc => library.prepare(doc);
/** Shows the font controls for one text layer. */
export const mountFonts = createPicker(library);

/** Names an agent may use: the curated library, uploads and fonts found online earlier. */
export async function fontNames() { await library.open(); return library.search('').map(f => f.name); }
/** The font field for a name as written by a person or agent, or null when nothing offers it. */
export async function fontStackFor(name) {
  await library.open(); const wanted = primaryName(name).toLowerCase();
  return (library.search('').find(f => f.name.toLowerCase() === wanted) || library.resolve(wanted))?.stack || null;
}
