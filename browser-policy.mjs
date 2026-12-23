import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

const restricted = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]
]) restricted.addSubnet(address, prefix);
for (const [address, prefix] of [
  ['::', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]
]) restricted.addSubnet(address, prefix, 'ipv6');

export function parseWebUrl(input) {
  const url = new URL(input);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Enter an HTTP or HTTPS URL without credentials.');
  }
  return url;
}

export function searchUrl(query) {
  const url = new URL('https://www.google.com/search');
  url.searchParams.set('q', query);
  return url.href;
}

const searchChromeHosts = /^(?:www\.|accounts\.|policies\.|support\.|maps\.|mail\.|play\.|translate\.|myaccount\.)?google\./i;

/** Format search-page links into clearly openable results with an explicit next step for the agent. */
export function formatBrowserSearchResponse({ tabId = 'tab-1', url = '', query = '', links = [], maxResults = 8 } = {}) {
  let searchHost = '';
  try { searchHost = new URL(url).hostname.toLowerCase(); } catch {}
  const seen = new Set();
  const results = [];
  for (const entry of Array.isArray(links) ? links : []) {
    let rawUrl = String(entry?.url || '').trim();
    if (!rawUrl) continue;
    try {
      const parsed = new URL(rawUrl);
      if (parsed.pathname === '/url' && parsed.searchParams.get('q')) {
        rawUrl = parsed.searchParams.get('q');
      }
      const target = new URL(rawUrl);
      if (!['http:', 'https:'].includes(target.protocol)) continue;
      const host = target.hostname.toLowerCase();
      if (host === searchHost && searchChromeHosts.test(host)) continue;
      if (searchChromeHosts.test(host) && (searchHost === host || searchHost.endsWith('.google.com'))) continue;
      const key = target.origin + target.pathname + target.search;
      if (seen.has(key)) continue;
      seen.add(key);
      const title = String(entry?.title || entry?.label || '').trim() || target.href;
      const snippet = String(entry?.snippet || '').trim();
      results.push({ index: results.length + 1, title, url: target.href, ...(snippet ? { snippet } : {}) });
      if (results.length >= maxResults) break;
    } catch { continue; }
  }
  return {
    tabId,
    url,
    query,
    resultCount: results.length,
    results,
    status: results.length
      ? `Found ${results.length} search results. Open the relevant result URLs with browser_open, then call browser_observe or browser_read on each opened page before answering.`
      : 'No search results were extracted from this page. Call browser_observe with visual=false to inspect the page, or try a shorter query.'
  };
}

export function addressTarget(input) {
  const value = input.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return parseWebUrl(value).href;
  if (/^(?:localhost|[^\s/]+\.[^\s/]+)(?::\d+)?(?:\/\S*)?$/i.test(value)) {
    return parseWebUrl((/^localhost(?::|\/|$)/i.test(value) ? 'http://' : 'https://') + value).href;
  }
  return searchUrl(value);
}

export function createRequestPolicy(resolve = lookup) {
  const pending = new Map();

  async function checkHost(hostname) {
    const host = hostname.toLowerCase().replace(/^\[|\]$|\.$/g, '');
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return false;
    const literal = isIP(host);
    const addresses = literal ? [{ address: host, family: literal }] : await resolve(host, { all: true });
    return addresses.length > 0 && addresses.every(({ address, family }) => {
      return !restricted.check(address, family === 6 ? 'ipv6' : 'ipv4');
    });
  }

  function isPublic(hostname) {
    if (!pending.has(hostname)) {
      const result = checkHost(hostname).catch(() => false).finally(() => pending.delete(hostname));
      pending.set(hostname, result);
    }
    return pending.get(hostname);
  }

  // Any method is allowed to public hosts so sign-in, forms, and web apps work.
  // Private and local addresses stay blocked unless the user opened that origin explicitly.
  return async function permits(request, localOrigin) {
    try {
      const url = parseWebUrl(request.url.replace(/^ws(s?):/i, 'http$1:'));
      if (url.origin === localOrigin) return true;
      return await isPublic(url.hostname);
    } catch {
      return false;
    }
  };
}

