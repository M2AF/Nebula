// Where Ollama answers. The default is this PC on Ollama's usual port; Settings > Backend can point the app at another
// port or at a GPU server on the local network. OLLAMA_HOST is respected when no address is set in Settings.

export const defaultOllamaUrl = 'http://127.0.0.1:11434';

/**
 * An Ollama address as an origin ("http://host:port"), or '' when it can't be used. Accepts what people type and
 * what OLLAMA_HOST holds: "192.168.1.20", "gpu-box:11434", "http://host:8080". A bind-all address (0.0.0.0) means
 * this PC. A missing port means Ollama's 11434 for http (and for a bare host name); https keeps its own 443.
 * @param {string} value
 */
export function normalizeOllamaUrl(value) {
  const text = String(value ?? '').trim();
  if (!text || text.length > 200) return '';
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : 'http://' + text;
  let url;
  try { url = new URL(withScheme); } catch { return ''; }
  if (!/^https?:$/.test(url.protocol) || !url.hostname || url.username || url.password) return '';
  if (url.hostname === '0.0.0.0' || url.hostname === '[::]') url.hostname = '127.0.0.1';
  const afterScheme = withScheme.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split('/')[0];
  if (!url.port && !/:\d+$/.test(afterScheme) && url.protocol === 'http:') url.port = '11434';
  return url.origin;
}

let current = normalizeOllamaUrl(process.env.OLLAMA_HOST) || defaultOllamaUrl;

/** The address every Ollama call uses. */
export function ollamaHost() { return current; }

/** Use the address from Settings, or OLLAMA_HOST, or this PC, in that order. Returns the address now in use. */
export function setOllamaHost(value) {
  current = normalizeOllamaUrl(value) || normalizeOllamaUrl(process.env.OLLAMA_HOST) || defaultOllamaUrl;
  return current;
}

/** True when Ollama is on this PC, where the app may start it. A server elsewhere is only ever connected to. */
export function isLocalOllama(url = current) {
  try { return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname); } catch { return false; }
}
