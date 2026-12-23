// Margin Photoshoot layered project format (.mphoto):
// 8-byte magic "MPHOTO1\n" + uint32LE manifest byte length + UTF-8 JSON manifest + concatenated raw binary blobs
// (optional JPEG/PNG preview thumbnail followed by every image, paint, and mask asset referenced by the document).
// Zero external dependencies; works identically in browser/iframe and Node.js.

const MAGIC = new Uint8Array([0x4d, 0x50, 0x48, 0x4f, 0x54, 0x4f, 0x31, 0x0a]); // "MPHOTO1\n"
const enc = new TextEncoder();
const dec = new TextDecoder();

export const MPHOTO_EXT = 'mphoto';
export const MPHOTO_MIME = 'application/x-margin-photoshoot';

/** True when `bytes` starts with the MPHOTO1 magic header. */
export function isProjectBytes(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 16) return false;
  for (let i = 0; i < MAGIC.length; i++) if (bytes[i] !== MAGIC[i]) return false;
  return true;
}

/**
 * Pack a Photoshoot document, its referenced binary assets, and an optional thumbnail preview into a .mphoto Uint8Array.
 * @param {{doc: object, assets: Array<{id: string, type: string, bytes: Uint8Array}>, preview?: {type: string, bytes: Uint8Array} | null}} input
 */
export function packProject({doc, assets = [], preview = null}) {
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.layers)) throw Error('Invalid Photoshoot project document.');
  const chunks = [];
  let offset = 0;
  let previewEntry = null;
  if (preview?.bytes instanceof Uint8Array && preview.bytes.byteLength > 0) {
    previewEntry = {offset, length: preview.bytes.byteLength, type: preview.type || 'image/jpeg'};
    chunks.push(preview.bytes);
    offset += preview.bytes.byteLength;
  }
  const assetEntries = [];
  for (const item of assets) {
    if (!item?.id || !(item.bytes instanceof Uint8Array)) continue;
    assetEntries.push({id: String(item.id), type: item.type || 'image/png', offset, length: item.bytes.byteLength});
    chunks.push(item.bytes);
    offset += item.bytes.byteLength;
  }
  const manifest = enc.encode(JSON.stringify({
    version: 1,
    savedAt: Date.now(),
    doc,
    preview: previewEntry,
    assets: assetEntries
  }));
  const headerLen = MAGIC.byteLength + 4 + manifest.byteLength;
  const out = new Uint8Array(headerLen + offset);
  out.set(MAGIC, 0);
  new DataView(out.buffer, out.byteOffset, out.byteLength).setUint32(MAGIC.byteLength, manifest.byteLength, true);
  out.set(manifest, MAGIC.byteLength + 4);
  let pos = headerLen;
  for (const chunk of chunks) { out.set(chunk, pos); pos += chunk.byteLength; }
  return out;
}

function readHeader(bytes) {
  if (!isProjectBytes(bytes)) throw Error('Not a valid Margin Photoshoot (.mphoto) project file.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const manifestLen = view.getUint32(MAGIC.byteLength, true);
  const dataStart = MAGIC.byteLength + 4 + manifestLen;
  if (!manifestLen || dataStart > bytes.byteLength) throw Error('Corrupted .mphoto project header.');
  let manifest;
  try { manifest = JSON.parse(dec.decode(bytes.subarray(MAGIC.byteLength + 4, dataStart))); }
  catch { throw Error('Corrupted .mphoto project manifest.'); }
  if (!manifest || manifest.version !== 1 || !manifest.doc || !Array.isArray(manifest.doc.layers)) {
    throw Error('Unsupported or corrupted .mphoto project file.');
  }
  return {manifest, dataStart};
}

/** Read project metadata and thumbnail preview without copying full layer assets. */
export function peekProjectMeta(bytes) {
  const {manifest, dataStart} = readHeader(bytes);
  let preview = null;
  const p = manifest.preview;
  if (p && Number.isInteger(p.offset) && Number.isInteger(p.length) && p.offset >= 0 && p.length > 0 && dataStart + p.offset + p.length <= bytes.byteLength) {
    preview = {type: p.type || 'image/jpeg', bytes: bytes.subarray(dataStart + p.offset, dataStart + p.offset + p.length)};
  }
  const d = manifest.doc;
  return {
    name: String(d.name || 'Untitled'),
    width: Number(d.width) || 0,
    height: Number(d.height) || 0,
    layerCount: d.layers.length,
    savedAt: Number(manifest.savedAt) || 0,
    preview
  };
}

/** Unpack a full .mphoto project file into its document, preview, and Map of asset blobs/bytes. */
export function unpackProject(bytes) {
  const {manifest, dataStart} = readHeader(bytes);
  const assets = new Map();
  for (const entry of Array.isArray(manifest.assets) ? manifest.assets : []) {
    if (!entry?.id || !Number.isInteger(entry.offset) || !Number.isInteger(entry.length) || entry.offset < 0 || entry.length < 0) continue;
    const start = dataStart + entry.offset, end = start + entry.length;
    if (end > bytes.byteLength) throw Error('Corrupted .mphoto project asset.');
    assets.set(String(entry.id), {type: entry.type || 'image/png', bytes: bytes.slice(start, end)});
  }
  let preview = null;
  const p = manifest.preview;
  if (p && Number.isInteger(p.offset) && Number.isInteger(p.length) && p.offset >= 0 && p.length > 0 && dataStart + p.offset + p.length <= bytes.byteLength) {
    preview = {type: p.type || 'image/jpeg', bytes: bytes.slice(dataStart + p.offset, dataStart + p.offset + p.length)};
  }
  return {version: manifest.version, savedAt: manifest.savedAt || Date.now(), doc: manifest.doc, preview, assets};
}
