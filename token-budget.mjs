// Pure hardware-fit estimates for model token settings (browser- and Node-safe; no Node builtins).
export const contextChoices = [8192, 16384, 32768, 65536, 131072];
export const qwenOutputChoices = [4096, 8192, 16384, 24576, 32768];
export const cpuContextChoices = [4096, 8192, 12288, 16384];

const knownModelGb = Object.freeze({
  'gemma4:e2b': 4.6, 'gemma4:e2b-it-q4_K_M': 4.6, 'gemma4:e2b-it-qat': 4.3, 'gemma4:e2b-it-q8_0': 6.0, 'gemma4:e2b-it-bf16': 10,
  'gemma4:e4b': 6.6, 'gemma4:e4b-it-q4_K_M': 6.6, 'gemma4:latest': 6.6, 'gemma4:e4b-it-qat': 6.1, 'gemma4:e4b-it-q8_0': 9.0, 'gemma4:e4b-it-bf16': 16,
  'gemma4:12b': 8.0, 'gemma4:12b-it-q4_K_M': 8.0, 'gemma4:12b-it-qat': 7.2, 'gemma4:12b-it-q8_0': 13, 'gemma4:12b-it-bf16': 24,
  'gemma4:26b': 18, 'gemma4:26b-a4b': 18, 'gemma4:26b-a4b-it-q4_K_M': 18, 'gemma4:26b-a4b-it-qat': 16, 'gemma4:26b-a4b-it-q8_0': 28, 'gemma4:26b-a4b-it-bf16': 52,
  'gemma4:31b': 20, 'gemma4:31b-it-q4_K_M': 20, 'gemma4:31b-it-qat': 19, 'gemma4:31b-it-q8_0': 34, 'gemma4:31b-it-bf16': 63,
  'qwen3.5:4b-q4_K_M': 3.3, 'qwen3.5:4b-q8_0': 5.2, 'qwen3.5:9b-q4_K_M': 6.6, 'qwen3.5:27b-q4_K_M': 17, 'qwen3.5:27b-bf16': 56,
  'qwen3.5:35b-a3b-q4_K_M': 22, 'qwen4:35b-a3b-q4_K_M': 37, 'qwen4-quality:ud-q4_k_xl': 36.3, 'qwen4:35b-a3b-bf16': 114,
  'unsloth/Muse-Glimmer-1.5-30B-GGUF:UD-Q4_K_XL': 15.7, 'Muse-Glimmer-1.5-30B-GGUF:UD-Q4_K_XL': 15.7,
  'Muse-Glimmer-1.5-30B-GGUF': 15.7, 'unsloth/Muse-Glimmer-1.5-30B-GGUF:Q8_0': 29.6, 'unsloth/Muse-Glimmer-1.5-30B-GGUF:BF16': 55.7
});

const kvFactor = { f16: 1, q8_0: 0.5, q4_0: 0.25 };

export function estimateKvGb(tokens, kvType = 'q8_0') {
  const n = Math.max(0, Number(tokens) || 0);
  return 1.5 * (n / 32768) * (kvFactor[kvType] ?? 1);
}

export function estimateModelGb(tag, installedModels = []) {
  // Unsloth lists models it reuses from Ollama as ollama/<tag>; the weights, and so the size, are the same.
  const key = String(tag || '').trim().replace(/^ollama\//, '');
  if (!key) return 8;
  const found = (installedModels || []).find(entry => entry?.name === key || entry?.name === key + ':latest');
  if (found && Number(found.size) > 0) return Number(found.size) / 1e9;
  if (Object.hasOwn(knownModelGb, key)) return knownModelGb[key];
  const bare = key.endsWith(':latest') ? key.slice(0, -7) : key;
  if (Object.hasOwn(knownModelGb, bare)) return knownModelGb[bare];
  return /35b|qwen4/i.test(key) ? 36 : /muse[-_]?glimmer/i.test(key) ? 15.7 : /31b|27b|26b/i.test(key) ? 18 : /12b|14b/i.test(key) ? 8 : 6;
}

const fmtGb = gb => (gb < 1 ? gb.toFixed(1) : gb >= 10 ? gb.toFixed(0) : gb.toFixed(1)) + ' GB';
const fmtK = tokens => tokens >= 1024 ? Math.round(tokens / 1024) + 'K' : String(Math.max(0, Math.round(tokens)));

export function rateTokenBudgets({
  hardware = null,
  smartModel = 'gemma4:12b',
  qwenModel = 'qwen4:35b-a3b-q4_K_M',
  numCtx = 32768,
  qwenContext = 65536,
  qwenOutput = 16384,
  cpuContext = 8192,
  ollamaLongContext = true,
  cpuAllowPaging = false,
  installedModels = []
} = {}) {
  const vramGb = (hardware?.gpu?.vram || 0) / 1e9;
  const ramGb = (hardware?.ram || 0) / 1e9;
  const hasHardware = ramGb > 0;
  const kvType = ollamaLongContext ? 'q8_0' : 'f16';

  // 1. Smart / Fast context size
  const smartGb = estimateModelGb(smartModel, installedModels);
  const smartKv = estimateKvGb(numCtx, kvType);
  let smartContext;
  if (!hasHardware) {
    smartContext = { fit: 'fits', label: '~' + fmtGb(smartKv) + ' KV cache' };
  } else {
    const need = smartGb * 1.15 + smartKv;
    const spare = Math.max(0, ramGb - 6);
    if (vramGb >= 4 && need <= vramGb) {
      smartContext = { fit: 'fits', label: 'Good for this PC · fits GPU (~' + fmtGb(smartKv) + ' KV)' };
    } else if (need <= (vramGb >= 4 ? vramGb : 0) + spare) {
      smartContext = { fit: 'slower', label: vramGb >= 4 ? 'Tight · uses GPU + RAM (~' + fmtGb(smartKv) + ' KV)' : 'CPU only · slower (~' + fmtGb(smartKv) + ' KV)' };
    } else {
      smartContext = { fit: 'too-big', label: 'Too large for this PC (~' + fmtGb(smartKv) + ' KV)' };
    }
  }

  // 2. Qwen Quality mode context tokens (Quality mode always enables flash attention + q8_0 KV)
  const qwenKv = estimateKvGb(qwenContext, 'q8_0');
  const qwenIsMoe = /qwen4|a3b/i.test(String(qwenModel || ''));
  let qwenContextFit;
  if (!hasHardware) {
    qwenContextFit = { fit: 'fits', label: '~' + fmtGb(qwenKv) + ' KV cache' };
  } else if (qwenIsMoe) {
    // MoE Quality mode keeps ~2.4 GB base + 8 GiB expert cache + KV on GPU, experts in RAM, engram on SSD.
    const gpuNeed = 11 + qwenKv;
    if (vramGb >= gpuNeed && ramGb >= 28) {
      qwenContextFit = { fit: 'fits', label: 'Good for this PC (~' + fmtGb(qwenKv) + ' KV)' };
    } else if (vramGb >= 12 && ramGb >= 24 && qwenContext <= 131072) {
      qwenContextFit = { fit: 'slower', label: 'Tight on ' + Math.round(vramGb) + ' GB GPU (~' + fmtGb(qwenKv) + ' KV)' };
    } else {
      qwenContextFit = { fit: 'too-big', label: 'Heavy for this PC · lower context recommended' };
    }
  } else {
    const qwenGb = estimateModelGb(qwenModel, installedModels);
    const need = qwenGb * 1.15 + qwenKv;
    const spare = Math.max(0, ramGb - 6);
    if (vramGb >= 4 && need <= vramGb) qwenContextFit = { fit: 'fits', label: 'Good for this PC · fits GPU (~' + fmtGb(qwenKv) + ' KV)' };
    else if (need <= (vramGb >= 4 ? vramGb : 0) + spare) qwenContextFit = { fit: 'slower', label: 'Tight · uses GPU + RAM (~' + fmtGb(qwenKv) + ' KV)' };
    else qwenContextFit = { fit: 'too-big', label: 'Too large for this PC' };
  }

  // 3. Qwen reply + thinking budget (runtime clamps to half of qwenContext)
  const safeMax = Math.floor((Number(qwenContext) || 65536) / 2);
  const outVal = Number(qwenOutput) || 0;
  let qwenOutputFit;
  if (outVal > safeMax) {
    qwenOutputFit = { fit: 'too-big', label: 'Clamped to ' + safeMax.toLocaleString() + ' (half of Qwen context)' };
  } else if (outVal >= Math.floor((Number(qwenContext) || 65536) * 0.4)) {
    qwenOutputFit = { fit: 'slower', label: 'Large reply share · leaves ' + fmtK(qwenContext - outVal) + ' for prompt' };
  } else {
    qwenOutputFit = { fit: 'fits', label: 'Good balance · leaves ' + fmtK(qwenContext - outVal) + ' for prompt' };
  }

  // 4. CPU fallback context
  const qwenGb = estimateModelGb(qwenModel, installedModels);
  const cpuKv = estimateKvGb(cpuContext, kvType);
  let cpuContextFit;
  if (!hasHardware) {
    cpuContextFit = { fit: 'fits', label: '~' + fmtGb(cpuKv) + ' KV cache' };
  } else {
    const need = qwenGb * 1.15 + cpuKv + 2;
    const budget = Math.max(0, ramGb - 6);
    if (need <= budget) cpuContextFit = { fit: 'fits', label: 'Good for this PC · fits RAM' };
    else if (ramGb >= 24 && need <= budget * 2) {
      cpuContextFit = cpuAllowPaging
        ? { fit: 'slower', label: 'Uses SSD paging · slower' }
        : { fit: 'too-big', label: 'Needs SSD paging enabled below' };
    } else {
      cpuContextFit = { fit: 'too-big', label: 'Too large for system RAM' };
    }
  }

  return { smartContext, qwenContext: qwenContextFit, qwenOutput: qwenOutputFit, cpuContext: cpuContextFit };
}
