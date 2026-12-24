// Looks up one font family in the public Fontsource npm packages (which carry Google Fonts and other open fonts).
// Runs in Node only: in the catalogue generator and in the app's main process. The editor frame has no network access.
export const allowedLicenses = Object.freeze(['OFL-1.1', 'Apache-2.0']);
export const SUBSETS = Object.freeze(['latin', 'latin-ext', 'cyrillic', 'cyrillic-ext', 'greek', 'vietnamese']);
export const fontId = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const fontVersion = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
export const cdnUrl = (pkg, version, path) => `https://cdn.jsdelivr.net/npm/${pkg}@${version}/${path}`;
const dataUrl = path => `https://data.jsdelivr.com/v1/packages/npm/${path}`;

/**
 * get(url, 'json' | 'text') resolves to the content, or null for "not found".
 * The result pins the version and lists every offered WOFF2 file with its published SHA-256 (base64).
 */
export async function lookupFamily(id, {get, pinned} = {}) {
  if (typeof id !== 'string' || id.length > 80 || !fontId.test(id)) throw Error('Unknown font.');
  const plain = `@fontsource/${id}`, variable = `@fontsource-variable/${id}`;
  let pkg = pinned?.package, version = pinned?.version;
  if (!pkg) {
    const latest = async name => (await get(dataUrl(name + '/resolved'), 'json'))?.version;
    const v = await latest(variable), files = v && (await get(dataUrl(`${variable}@${v}?structure=flat`), 'json'))?.files;
    if (files?.some(f => f.name === `/files/${id}-latin-wght-normal.woff2`)) [pkg, version] = [variable, v];
    else [pkg, version] = [plain, await latest(plain)];
  }
  if (!fontVersion.test(version || '')) throw Error(`“${id}” is not available from Fontsource.`);
  const [listing, meta, ranges, licence] = await Promise.all([get(dataUrl(`${pkg}@${version}?structure=flat`), 'json'),
    get(cdnUrl(pkg, version, 'metadata.json'), 'json'), get(cdnUrl(pkg, version, 'unicode.json'), 'json'), get(cdnUrl(pkg, version, 'LICENSE'), 'text')]);
  if (!listing || !meta) throw Error(`“${id}” could not be read from Fontsource.`);
  if (!allowedLicenses.includes(meta.license?.type)) throw Error(`${meta.family} has a licence Photoshoot does not offer (${meta.license?.type || 'unknown'}).`);
  const isVariable = pkg === variable, files = {}, pattern = new RegExp(`^/files/${id}-(${SUBSETS.join('|')})-(${isVariable ? 'wght' : '\\d{3}'})-(normal|italic)\\.woff2$`);
  for (const file of listing.files) { const m = pattern.exec(file.name); if (m) files[`${m[1]}-${m[2]}-${m[3]}`] = {size: file.size, sha256: file.hash}; }
  const keys = Object.keys(files).sort();
  if (!keys.length) throw Error(`${meta.family} has no letters Photoshoot can use.`);
  const axis = isVariable ? meta.variable.wght : null;
  return {licence, entry: {id, family: meta.family, package: pkg, version, variable: isVariable,
    weights: isVariable ? [Number(axis.min), Number(axis.max)] : meta.weights.filter(w => keys.some(k => k.includes(`-${w}-`))),
    styles: ['normal', 'italic'].filter(s => keys.some(k => k.endsWith('-' + s))), subsets: SUBSETS.filter(s => keys.some(k => splitKey(k).subset === s)),
    unicodeRange: Object.fromEntries(SUBSETS.filter(s => keys.some(k => splitKey(k).subset === s)).map(s => [s, ranges?.[s] || null])),
    license: meta.license.type, licenseUrl: meta.license.url, attribution: meta.license.attribution || '', source: meta.source, origin: meta.type === 'google' ? 'Google Fonts' : 'Fontsource', upstreamVersion: meta.version,
    files: Object.fromEntries(keys.map(k => [k, files[k]]))}};
}
export function splitKey(key) { const [, subset, weight, style] = /^(.+)-(\d{3}|wght)-(normal|italic)$/.exec(key); return {subset, weight, style}; }

/** The compact form the editor works with (one line of catalog.js). range(text) may shorten repeated Unicode ranges. */
export function toRecord(entry, {range = text => text, categories = [], bundled = []} = {}) {
  return {id: entry.id, name: entry.family, cat: categories, pkg: entry.package, v: entry.version, ...(entry.variable ? {vf: 1} : {}), w: entry.weights, lic: entry.license, by: entry.attribution, from: entry.origin,
    sub: Object.fromEntries(entry.subsets.map(s => [s, entry.unicodeRange[s] === null ? null : range(entry.unicodeRange[s])])), ...(bundled.length ? {here: bundled} : {}),
    files: Object.fromEntries(Object.entries(entry.files).map(([k, f]) => [k, [f.size, f.sha256]]))};
}
