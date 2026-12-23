// Direct control of a DLNA (UPnP AV) TV that Stremio discovered, so the TV can play the original
// file itself instead of Stremio's live re-encode. Only renderers on the private home network are used.

const avTransport = 'urn:schemas-upnp-org:service:AVTransport:1';
const maxXmlBytes = 256 * 1024;

const ipv4Parts = value => {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(value ?? '');
  const parts = match?.slice(1).map(Number);
  return parts && parts.every(part => part <= 255) ? parts : null;
};

export function isPrivateIPv4(host) {
  const parts = ipv4Parts(host);
  if (!parts) return false;
  const [a, b] = parts;
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

export const escapeXml = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const unescapeXml = value => value.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const field = (xml, name) => {
  const match = new RegExp(`<(?:[\\w-]+:)?${name}>([^<]*)</(?:[\\w-]+:)?${name}>`).exec(xml);
  return match ? unescapeXml(match[1]).trim() : '';
};

async function fetchText(url, {fetcher, signal, timeout = 8000, method = 'GET', headers, body, label}) {
  const deadline = AbortSignal.timeout(timeout);
  const response = await fetcher(url, {method, headers, body, redirect: 'error', signal: signal ? AbortSignal.any([signal, deadline]) : deadline}).catch(error => {
    if (signal?.aborted) throw signal.reason;
    throw Error(`${label} ${deadline.aborted ? 'timed out' : 'could not be reached'}.`, {cause: error});
  });
  const reader = response.body?.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (reader) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxXmlBytes) { await reader.cancel(); throw Error(`${label} sent too much data.`); }
      chunks.push(value);
    }
  } finally { reader?.releaseLock(); }
  return {response, text: Buffer.concat(chunks).toString('utf8')};
}

/** The TV's UPnP description URL, accepted only as plain http on a private address that matches the discovered host. */
export function rendererLocation(device) {
  let url;
  try { url = new URL(device?.location); } catch { throw Error('The TV did not report a usable control address.'); }
  if (url.protocol !== 'http:' || url.username || url.password || !isPrivateIPv4(url.hostname)) throw Error('The TV control address must be a plain http address on the home network.');
  if (device.host && device.host !== url.hostname) throw Error('The TV control address does not match the discovered TV.');
  return url;
}

/** Reads the TV description and returns its AVTransport control URL (same origin only). */
export async function avTransportControl(location, {fetcher = fetch, signal} = {}) {
  const {response, text} = await fetchText(location, {fetcher, signal, label: 'The TV description'});
  if (!response.ok) throw Error(`The TV description returned HTTP ${response.status}.`);
  for (const [, block] of text.matchAll(/<service>([\s\S]*?)<\/service>/g)) {
    if (field(block, 'serviceType') !== avTransport) continue;
    const control = new URL(field(block, 'controlURL'), location);
    if (control.origin !== location.origin) throw Error('The TV reported a control address on another host.');
    return control;
  }
  throw Error('The TV does not offer DLNA playback control.');
}

export function didlFor({url, title = 'Stremio', mime = 'video/x-mkv'}) {
  const protocolInfo = `http-get:*:${mime}:DLNA.ORG_OP=01;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000`;
  return '<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">'
    + `<item id="0" parentID="-1" restricted="1"><dc:title>${escapeXml(title)}</dc:title><upnp:class>object.item.videoItem</upnp:class>`
    + `<res protocolInfo="${escapeXml(protocolInfo)}">${escapeXml(url)}</res></item></DIDL-Lite>`;
}

/** UPnP time ("1:48:53" or "0:00:01.554") in milliseconds, or null when the TV reports none. */
export function upnpTimeMs(value) {
  const match = /^(\d+):(\d{2}):(\d{2})(?:\.(\d+))?$/.exec(value ?? '');
  if (!match) return null;
  const [, h, m, s, fraction = '0'] = match;
  return ((Number(h) * 60 + Number(m)) * 60 + Number(s)) * 1000 + Math.round(Number(`0.${fraction}`) * 1000);
}

export class DlnaRenderer {
  constructor(controlUrl, {fetcher = fetch} = {}) {
    this.controlUrl = controlUrl;
    this.fetcher = fetcher;
  }

  async action(name, args = {}, signal) {
    const inner = Object.entries({InstanceID: 0, ...args}).map(([key, value]) => `<${key}>${escapeXml(value)}</${key}>`).join('');
    const body = '<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">'
      + `<s:Body><u:${name} xmlns:u="${avTransport}">${inner}</u:${name}></s:Body></s:Envelope>`;
    const {response, text} = await fetchText(this.controlUrl, {
      fetcher: this.fetcher, signal, method: 'POST', body, label: `The TV (${name})`,
      headers: {'content-type': 'text/xml; charset="utf-8"', soapaction: `"${avTransport}#${name}"`}
    });
    if (!response.ok) {
      const reason = field(text, 'errorDescription').slice(0, 120);
      throw Error(`The TV refused ${name}${reason ? `: ${reason}` : ` (HTTP ${response.status})`}.`);
    }
    return text;
  }

  /** Replaces whatever the TV is showing with the given URL and starts playback. */
  async load(url, {title, mime} = {}, signal) {
    await this.action('Stop', {}, signal).catch(() => {});
    await this.action('SetAVTransportURI', {CurrentURI: url, CurrentURIMetaData: didlFor({url, title, mime})}, signal);
    await this.action('Play', {Speed: 1}, signal);
  }

  async state(signal) {
    const info = await this.action('GetTransportInfo', {}, signal);
    const position = await this.action('GetPositionInfo', {}, signal).catch(() => '');
    return {
      transportState: field(info, 'CurrentTransportState'),
      transportStatus: field(info, 'CurrentTransportStatus'),
      positionMs: upnpTimeMs(field(position, 'RelTime')),
      durationMs: upnpTimeMs(field(position, 'TrackDuration'))
    };
  }
}
