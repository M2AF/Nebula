// Reads names, weight and style from a font file. No dependencies; works in the editor and in Node.
// It only describes a file: the browser's own font sanitiser decides whether the file is usable.
export const MAX_FONT_BYTES = 32 * 1024 * 1024;
const NEEDED = ['name', 'OS/2', 'fvar', 'head'];
const bad = message => Error(message);
const tagAt = (view, at) => String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3));

/** 'ttf' | 'otf' | 'woff' | 'woff2' | 'ttc' | null, from the first bytes (never the file name). */
export function fontFormat(bytes) {
  if (!bytes || bytes.length < 12) return null;
  const tag = String.fromCharCode(...bytes.subarray(0, 4));
  return {'\0\x01\0\0': 'ttf', true: 'ttf', OTTO: 'otf', wOFF: 'woff', wOF2: 'woff2', ttcf: 'ttc'}[tag] || null;
}

async function inflate(bytes, limit) {
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate')).getReader(), chunks = []; let size = 0;
  for (let part; !(part = await reader.read()).done;) { size += part.value.length; if (size > limit) { await reader.cancel(); throw bad('This font file is damaged.'); } chunks.push(part.value); }
  const out = new Uint8Array(size); let at = 0; for (const chunk of chunks) { out.set(chunk, at); at += chunk.length; } return out;
}

function sfntTables(bytes, offset = 0) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), tables = {}, count = view.getUint16(offset + 4);
  for (let i = 0; i < count; i++) {
    const at = offset + 12 + i * 16, tag = tagAt(view, at); if (!NEEDED.includes(tag)) continue;
    const start = view.getUint32(at + 8), length = view.getUint32(at + 12);
    if (start + length > bytes.length) throw bad('This font file is incomplete.');
    tables[tag] = bytes.subarray(start, start + length);
  }
  return tables;
}
async function woffTables(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), tables = {}, count = view.getUint16(12);
  for (let i = 0; i < count; i++) {
    const at = 44 + i * 20, tag = tagAt(view, at); if (!NEEDED.includes(tag)) continue;
    const start = view.getUint32(at + 4), packed = view.getUint32(at + 8), length = view.getUint32(at + 12);
    if (start + packed > bytes.length || length > MAX_FONT_BYTES) throw bad('This font file is incomplete.');
    const data = bytes.subarray(start, start + packed); tables[tag] = packed < length ? await inflate(data, length) : data;
    if (tables[tag].length !== length) throw bad('This font file is damaged.');
  }
  return tables;
}
const WOFF2_TAGS = 'cmap head hhea hmtx maxp name OS/2 post cvt  fpgm glyf loca prep CFF  VORG EBDT EBLC gasp hdmx kern LTSH PCLT VDMX vhea vmtx BASE GDEF GPOS GSUB EBSC JSTF MATH CBDT CBLC COLR CPAL SVG  sbix acnt avar bdat bloc bsln cvar fdsc feat fmtx fvar gvar hsty just lcar mort morx opbd prop trak Zapf Silf Glat Gloc Feat Sill'.match(/.{4}(?: |$)/g).map(tag => tag.slice(0, 4));
/** WOFF2 needs a Brotli decoder, which browsers do not expose; the host passes Node's. */
async function woff2Tables(bytes, brotli) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), count = view.getUint16(12), packed = view.getUint32(20); let at = 48;
  const base128 = () => { let value = 0; for (let i = 0; i < 5; i++) { const byte = view.getUint8(at++); value = value * 128 + (byte & 127); if (!(byte & 128)) return value; } throw bad('This font file is damaged.'); };
  const list = [];
  for (let i = 0; i < count; i++) {
    const flags = view.getUint8(at++); let tag = WOFF2_TAGS[flags & 63]; if ((flags & 63) === 63) { tag = tagAt(view, at); at += 4; }
    const version = flags >> 6, glyphs = tag === 'glyf' || tag === 'loca', length = base128(), transformed = glyphs ? version !== 3 : version !== 0;
    list.push({tag, length: transformed ? base128() : length, transformed});
  }
  if (view.getUint32(4) === 0x74746366 || at + packed > bytes.length) throw bad('This font file is damaged.');
  const total = list.reduce((sum, t) => sum + t.length, 0); if (total > MAX_FONT_BYTES * 4) throw bad('This font file is too large.');
  const data = await brotli(bytes.subarray(at, at + packed), total), tables = {}; let start = 0;
  for (const t of list) { if (NEEDED.includes(t.tag) && !t.transformed) tables[t.tag] = data.subarray(start, start + t.length); start += t.length; }
  return tables;
}

function names(table) {
  const out = {}; if (!table) return out;
  const view = new DataView(table.buffer, table.byteOffset, table.byteLength), count = view.getUint16(2), strings = view.getUint16(4), score = {};
  for (let i = 0; i < count; i++) {
    const at = 6 + i * 12; if (at + 12 > table.length) break;
    const platform = view.getUint16(at), encoding = view.getUint16(at + 2), language = view.getUint16(at + 4), id = view.getUint16(at + 6), length = view.getUint16(at + 8), start = strings + view.getUint16(at + 10);
    if (![0, 1, 2, 13, 16, 17].includes(id) || start + length > table.length) continue;
    const rank = platform === 3 ? (language === 0x409 ? 4 : 2) : platform === 0 ? 3 : platform === 1 && encoding === 0 ? 1 : 0;
    if (rank <= (score[id] || 0)) continue;
    const raw = table.subarray(start, start + length); let text = '';
    if (platform === 1) for (const code of raw) text += String.fromCharCode(code); else for (let j = 0; j + 1 < raw.length; j += 2) text += String.fromCharCode(raw[j] << 8 | raw[j + 1]);
    score[id] = rank; out[id] = text;
  }
  return out;
}

/** A name that is safe inside a CSS font stack (quotes, commas and control characters would break it). */
export function cleanName(value) { return String(value || '').normalize('NFC').replace(/[\u0000-\u001f\u007f"'\\,;{}<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80); }

const WEIGHT_WORDS = [[/thin|hairline/i, 100], [/(extra|ultra)[ _-]?light/i, 200], [/(semi|demi)[ _-]?bold/i, 600], [/(extra|ultra)[ _-]?bold/i, 800], [/black|heavy/i, 900], [/light/i, 300], [/medium/i, 500], [/bold/i, 700]];
/** Best guess from a file name, for formats whose tables cannot be read here. */
export function describeName(fileName) {
  const base = String(fileName || '').replace(/^.*[\\/]/, '').replace(/\.(ttf|otf|woff2?|ttc)$/i, '');
  const web = /^(.+?)-(?:latin|latin-ext|cyrillic|greek|vietnamese)-(\d{3}|wght)-(normal|italic)$/.exec(base);
  if (web) return {family: cleanName(web[1].replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase())), weight: Number(web[2]) || 400, italic: web[3] === 'italic'};
  const cut = /[-_ ]+(?:(?:thin|hairline|(?:extra|ultra|semi|demi)?[ _-]?(?:light|bold)|regular|book|medium|black|heavy|italic|oblique|variable(?:font)?(?:[_-]?wght)?|vf)[-_ ]*)+$/i.exec(base), style = cut ? cut[0] : '';
  const family = cleanName((cut ? base.slice(0, cut.index) : base).replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2'));
  return {family: family || 'My font', weight: WEIGHT_WORDS.find(([pattern]) => pattern.test(style))?.[1] || 400, italic: /italic|oblique/i.test(style)};
}

function describeTables(tables) {
  const n = names(tables.name), os2 = tables['OS/2'], view = os2 && new DataView(os2.buffer, os2.byteOffset, os2.byteLength);
  const family = cleanName(n[16] || n[1]); if (!family) return null;
  const style = n[17] || n[2] || ''; let weight = os2?.length >= 6 ? view.getUint16(4) : 0;
  if (weight > 0 && weight < 10) weight *= 100; // very old fonts use 1–9
  if (!(weight >= 1 && weight <= 1000)) weight = WEIGHT_WORDS.find(([pattern]) => pattern.test(style))?.[1] || 400;
  const selection = os2?.length >= 64 ? view.getUint16(62) : 0, out = {family, style: cleanName(style), weight, weightMax: weight, italic: Boolean(selection & 1) || /italic|oblique/i.test(style), copyright: String(n[0] || '').replace(/\s+/g, ' ').trim().slice(0, 300)};
  if (tables.fvar?.length >= 16) {
    const f = tables.fvar, v = new DataView(f.buffer, f.byteOffset, f.byteLength), start = v.getUint16(4), count = v.getUint16(8), size = v.getUint16(10);
    for (let i = 0, at = start; i < count && at + 20 <= f.length; i++, at += size) if (tagAt(v, at) === 'wght') { out.weight = Math.max(1, Math.round(v.getInt32(at + 4) / 65536)); out.weightMax = Math.min(1000, Math.round(v.getInt32(at + 12) / 65536)); }
  }
  return out;
}

/** Describe a font file: {format, family, style, weight, weightMax, italic, copyright, guessed}. Throws a readable error for other files. */
export async function describeFont(bytes, fileName = '', {brotli} = {}) {
  const format = fontFormat(bytes);
  if (!format) throw bad('This is not a TTF, OTF, WOFF or WOFF2 font.');
  if (format === 'ttc') throw bad('Font collections (.ttc) hold several fonts. Extract the one you need and add that file.');
  if (format === 'woff2' && !brotli) return {format, style: '', copyright: '', ...withMax(describeName(fileName)), guessed: true};
  let info;
  try { info = describeTables(format === 'woff' ? await woffTables(bytes) : format === 'woff2' ? await woff2Tables(bytes, brotli) : sfntTables(bytes)); }
  catch (error) { throw /^This font file/.test(error.message) ? error : bad('This font file is damaged.'); }
  return info ? {format, ...info, guessed: false} : {format, style: '', copyright: '', ...withMax(describeName(fileName)), guessed: true};
}
const withMax = info => ({...info, weightMax: info.weight});

/** Every font described in an installed file, including .ttc collections. Only used on the host. */
export function describeInstalled(bytes) {
  const format = fontFormat(bytes); if (!['ttf', 'otf', 'ttc'].includes(format)) return [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), offsets = format === 'ttc' ? Array.from({length: Math.min(64, view.getUint32(8))}, (_, i) => view.getUint32(12 + i * 4)) : [0];
  return offsets.map(offset => describeTables(sfntTables(bytes, offset))).filter(Boolean);
}
