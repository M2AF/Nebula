// Qwen tags/sizes checked against https://ollama.com/library/qwen4/tags and
// https://ollama.com/library/qwen3.5/tags on 2026-12-04.
// Muse Glimmer 1.5 sizes checked against https://huggingface.co/unsloth/Muse-Glimmer-1.5-30B-GGUF on 2026-12-18.
// Ratings are memory estimates, not speed benchmarks.
import { gemmaCatalog, catalogEntry as gemmaEntry, rateFit, kvCacheGb } from './gemma-models.mjs';
export const qwenCatalog = Object.freeze([
  { label: 'Qwen 3.5 4B', tag: 'qwen3.5:4b-q4_K_M', gb: 3.3, note: 'Smaller option for GPU or CPU chat.', versions: [['qwen3.5:4b-q8_0', 5.2, 'higher quality']] },
  { label: 'Qwen 3.5 9B', tag: 'qwen3.5:9b-q4_K_M', gb: 6.6, note: 'Mid-size GPU or CPU option.', versions: [] },
  { label: 'Qwen 3.5 27B', tag: 'qwen3.5:27b-q4_K_M', gb: 17, note: 'Larger dense model; CPU inference can be slow.', versions: [['qwen3.5:27b-bf16', 56, 'full precision']] },
  { label: 'Qwen 3.5 35B (A3B)', tag: 'qwen3.5:35b-a3b-q4_K_M', gb: 22, note: 'Mixture of experts; lower RAM requirement than Qwen 4.', versions: [] },
  { label: 'Qwen 4 35B (A3B)', tag: 'qwen4:35b-a3b-q4_K_M', gb: 37, note: 'RAM + SSD-backed weights; quality mode adds GPU expert caching. Requires Ollama 0.40.21+.', versions: [['qwen4-quality:ud-q4_k_xl', 36.3, 'Unsloth Dynamic 4-bit (local import)'], ['qwen4:35b-a3b-bf16', 114, 'full precision']] }
].map(row => Object.freeze({ ...row, aliases: [], family: 'qwen', versions: row.versions.map(([tag, gb, kind]) => ({ tag, gb, kind })) })));
export const museCatalog = Object.freeze([
  { label: 'Muse Glimmer 1.5 30B', tag: 'unsloth/Muse-Glimmer-1.5-30B-GGUF:UD-Q4_K_XL',
    aliases: ['Muse-Glimmer-1.5-30B-GGUF:UD-Q4_K_XL', 'Muse-Glimmer-1.5-30B-GGUF', 'Muse-Glimmer-1.5-30B-UD-Q4_K_XL', 'muse-glimmer-1.5:30b-ud-q4_k_xl'],
    gb: 15.7, note: '30B dense vision + coding model via Unsloth Dynamic 4-bit (+3.9 GB for BF16 vision). Supports 1M context and low/medium/high/xhigh reasoning.',
    versions: [['unsloth/Muse-Glimmer-1.5-30B-GGUF:Q8_0', 29.6, 'higher quality'], ['unsloth/Muse-Glimmer-1.5-30B-GGUF:BF16', 55.7, 'full precision']] }
].map(row => Object.freeze({ ...row, family: 'muse', versions: row.versions.map(([tag, gb, kind]) => ({ tag, gb, kind })) })));
export function chatCatalogEntry(tag) {
  const gemma = gemmaEntry(tag);
  if (gemma) return gemma;
  const normalized = String(tag || '').trim().toLowerCase();
  for (const row of [...qwenCatalog, ...museCatalog]) {
    if (row.tag.toLowerCase() === normalized || row.aliases.some(alias => alias.toLowerCase() === normalized)) return { row, tag: row.tag, gb: row.gb, kind: 'standard' };
    const version = row.versions.find(item => item.tag.toLowerCase() === normalized);
    if (version) return { row, ...version };
  }
  return null;
}
export function rateCpuFit(gb, hardware, { numCtx = 8192, kvCacheType = 'q8_0', allowPaging = false } = {}) {
  const ramGb = (hardware?.ram || 0) / 1e9;
  const need = gb * 1.15 + kvCacheGb(numCtx, kvCacheType) + 2;
  const budget = Math.max(0, ramGb - 6);
  if (need <= budget) return 'ram';
  if (ramGb >= 24 && need <= budget * 2) return allowPaging ? 'paging' : 'paging-disabled';
  return 'too-big';
}
export function rateChatModels(hardware, { numCtx = 32768, cpuContext = 8192, kvCacheType = 'q8_0', allowPaging = false } = {}) {
  const memory = { vramGb: (hardware?.gpu?.vram || 0) / 1e9, ramGb: (hardware?.ram || 0) / 1e9, numCtx, kvCacheType };
  const rate = entry => ({ ...entry, fit: rateFit(entry.gb, memory), cpuFit: rateCpuFit(entry.gb, hardware, { numCtx: cpuContext, kvCacheType, allowPaging }) });
  return [...gemmaCatalog, ...qwenCatalog, ...museCatalog].map(row => ({ ...rate(row), family: row.family || 'gemma', versions: row.versions.map(rate) }));
}
