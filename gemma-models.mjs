// The Gemma models the app offers, and how well each fits this PC. Sizes are Ollama's Windows downloads
// (ollama.com/library/gemma4, checked 2026-11-29); the plain tags (gemma4:12b) download the q4_K_M build there.
// Only Gemma models are listed: the app's prompts, tools and voice are built for Gemma 4.
import { execFile } from 'node:child_process';
import { totalmem } from 'node:os';

const GB = 1e9;

/** One row per size; `versions` are the other builds of that size, offered under "More versions". */
export const gemmaCatalog = Object.freeze([
  { size: 'e2b', label: 'Gemma 4 E2B', tag: 'gemma4:e2b', aliases: ['gemma4:e2b-it-q4_K_M'], gb: 4.6, note: 'Smallest; quick replies, basic reasoning.',
    versions: [['gemma4:e2b-it-qat', 4.3, 'smaller'], ['gemma4:e2b-it-q8_0', 6.0, 'higher quality'], ['gemma4:e2b-it-bf16', 10, 'full precision']] },
  { size: 'e4b', label: 'Gemma 4 E4B', tag: 'gemma4:e4b-it-q4_K_M', aliases: ['gemma4:e4b', 'gemma4:latest'], gb: 6.6, note: 'Good everyday model; hears audio for voice input.',
    versions: [['gemma4:e4b-it-qat', 6.1, 'smaller'], ['gemma4:e4b-it-q8_0', 9.0, 'higher quality'], ['gemma4:e4b-it-bf16', 16, 'full precision']] },
  { size: '12b', label: 'Gemma 4 12B', tag: 'gemma4:12b', aliases: ['gemma4:12b-it-q4_K_M'], gb: 8.0, note: 'Strong reasoning and tool use.',
    versions: [['gemma4:12b-it-qat', 7.2, 'smaller'], ['gemma4:12b-it-q8_0', 13, 'higher quality'], ['gemma4:12b-it-bf16', 24, 'full precision']] },
  { size: '26b', label: 'Gemma 4 26B (A4B)', tag: 'gemma4:26b', aliases: ['gemma4:26b-a4b', 'gemma4:26b-a4b-it-q4_K_M'], gb: 18, note: 'Mixture of experts: only 4B active per word, so it stays usable when part of it sits in system memory.',
    versions: [['gemma4:26b-a4b-it-qat', 16, 'smaller'], ['gemma4:26b-a4b-it-q8_0', 28, 'higher quality'], ['gemma4:26b-a4b-it-bf16', 52, 'full precision']] },
  { size: '31b', label: 'Gemma 4 31B', tag: 'gemma4:31b', aliases: ['gemma4:31b-it-q4_K_M'], gb: 20, note: 'Largest and most capable; needs a big graphics card to be quick.',
    versions: [['gemma4:31b-it-qat', 19, 'smaller'], ['gemma4:31b-it-q8_0', 34, 'higher quality'], ['gemma4:31b-it-bf16', 63, 'full precision']] }
].map(row => Object.freeze({ ...row, versions: row.versions.map(([tag, gb, kind]) => Object.freeze({ tag, gb, kind })) })));

/** Every tag the catalog knows, with its size row. */
export function catalogEntry(tag) {
  for (const row of gemmaCatalog) {
    if (row.tag === tag || row.aliases.includes(tag)) return { row, tag: row.tag, gb: row.gb, kind: 'standard' };
    const version = row.versions.find(item => item.tag === tag);
    if (version) return { row, tag: version.tag, gb: version.gb, kind: version.kind };
  }
  return null;
}

/** True when a model name is a Gemma model the app can run (any gemma4 tag, local, not a cloud tag). */
export function isGemmaModel(name) {
  return /^gemma4(?::[\w.-]+)?$/.test(String(name)) && !/cloud|mlx|mxfp8|nvfp4/.test(String(name));
}

/** How much smaller each Ollama KV cache type is than the default f16. */
export const kvCacheFactor = Object.freeze({ f16: 1, q8_0: 0.5, q4_0: 0.25 });

/**
 * Room the context needs, in GB: about 1.5 GB at 32K with the default f16 cache (the app's long-standing estimate),
 * growing with the context size and shrinking with a quantized cache. An estimate, not a measurement.
 */
export function kvCacheGb(numCtx = 32768, kvCacheType = 'f16') {
  return 1.5 * (numCtx / 32768) * (kvCacheFactor[kvCacheType] ?? 1);
}

/**
 * How a model of `gb` download size fits: 'fits' (all in graphics memory), 'slower' (part of it in system
 * memory), 'cpu' (no usable graphics card: runs on the processor) or 'too-big'. Room is left for the context at
 * numCtx with that KV cache type (32K and f16 unless given) and runtime overhead, so this is an estimate, said as one
 * in the app.
 */
export function rateFit(gb, { vramGb = 0, ramGb = 0, numCtx = 32768, kvCacheType = 'f16' } = {}) {
  const need = gb * 1.15 + kvCacheGb(numCtx, kvCacheType);
  const spare = Math.max(0, ramGb - 6);
  if (vramGb >= 4 && need <= vramGb) return 'fits';
  if (need <= (vramGb >= 4 ? vramGb : 0) + spare) return vramGb >= 4 ? 'slower' : 'cpu';
  return 'too-big';
}

export const fitLabels = Object.freeze({
  'fits': 'Fits your graphics card',
  'slower': 'Runs, slower (part in system memory)',
  'cpu': 'Runs on the processor (slow)',
  'too-big': 'Too big for this PC'
});

/**
 * The catalog rated for this PC, plus a suggested Smart and Fast pair: Smart is the largest model that fits
 * the graphics card (when none fits, E4B or the smallest that runs, since a model mostly in system memory is
 * very slow), Fast the next smaller one (E4B where possible, since it also handles voice).
 */
export function rateCatalog(hardware, { numCtx = 32768, kvCacheType = 'f16' } = {}) {
  const memory = { vramGb: (hardware?.gpu?.vram ?? 0) / GB, ramGb: (hardware?.ram ?? 0) / GB, numCtx, kvCacheType };
  const rows = gemmaCatalog.map(row => ({
    ...row, fit: rateFit(row.gb, memory),
    versions: row.versions.map(version => ({ ...version, fit: rateFit(version.gb, memory) }))
  }));
  const usable = rows.filter(row => row.fit !== 'too-big');
  const fitting = rows.filter(row => row.fit === 'fits');
  const smart = (fitting.at(-1) ?? usable.find(row => row.size === 'e4b') ?? usable[0] ?? rows[0]).tag;
  const smaller = rows.slice(0, rows.findIndex(row => row.tag === smart)).filter(row => row.fit !== 'too-big');
  const fast = (smaller.find(row => row.size === 'e4b') ?? smaller.at(-1) ?? rows.find(row => row.tag === smart)).tag;
  return { rows, suggested: { smart, fast }, memory };
}

/**
 * Parse the display adapters PowerShell read from the registry: the largest card with a known memory size.
 * Windows' usual adapter query caps memory at 4 GB, so the registry's 64-bit qwMemorySize is used instead.
 */
export function pickGpu(adapters) {
  const cards = (Array.isArray(adapters) ? adapters : [adapters]).filter(Boolean).map(entry => {
    const name = String(entry.DriverDesc ?? entry.name ?? '').trim();
    const raw = entry['HardwareInformation.qwMemorySize'] ?? entry['HardwareInformation.MemorySize'] ?? entry.vram;
    const vram = Number(Array.isArray(raw) ? Buffer.from(raw).readUInt32LE(0) : raw) || 0;
    const vendor = /nvidia|geforce|rtx|quadro/i.test(name) ? 'nvidia' : /amd|radeon/i.test(name) ? 'amd' : /intel|arc/i.test(name) ? 'intel' : 'other';
    return { name, vram, vendor };
  }).filter(card => card.name && card.vram > 0 && !/virtual|basic display|remote/i.test(card.name));
  return cards.sort((a, b) => b.vram - a.vram)[0] ?? null;
}

/** This PC's graphics card (name, memory, vendor) and system memory. */
export async function readHardware({ run = readAdapters, ram = totalmem() } = {}) {
  let gpu = null;
  try { gpu = pickGpu(JSON.parse(await run())); } catch { gpu = null; }
  return { gpu, ram };
}

function readAdapters() {
  const script = "$k='HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}';" +
    "@(Get-ChildItem $k -ErrorAction SilentlyContinue | ForEach-Object { Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue } | " +
    "Where-Object { $_.DriverDesc } | Select-Object DriverDesc,'HardwareInformation.qwMemorySize','HardwareInformation.MemorySize') | ConvertTo-Json -Compress";
  return new Promise((resolve, reject) => execFile('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
    { windowsHide: true, timeout: 15000 }, (error, stdout) => error ? reject(error) : resolve(stdout.trim() || '[]')));
}
