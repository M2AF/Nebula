// Model-author inference recommendations. Keep this independent of runtime ownership/routing.
// Qwen: https://huggingface.co/Qwen/Qwen4-35B-A3B#api-usage
// Gemma: https://gemma.ai/models/gemma-4/model-card/#best-practices
// Muse Glimmer: https://unsloth.ai/docs/models/muse-glimmer
export const qualityHost = 'http://127.0.0.1:11437';
export const qualityQwenTag = 'qwen4-quality:ud-q4_k_xl';
export const museGlimmerTag = 'unsloth/Muse-Glimmer-1.5-30B-GGUF:UD-Q4_K_XL';
// Custom servers retain their own placement and lifecycle policy.
export function qualityEnabled(settings, host = 'http://127.0.0.1:11434') {
  if (settings.inferenceBackend === 'unsloth') return false;
  if (!settings.qualityMode) return false;
  try { const url = new URL(settings.ollamaUrl || host); return ['localhost','127.0.0.1'].includes(url.hostname) && url.port === '11434'; }
  catch { return false; }
}
export function isQwen4(model) { return /(?:^|\/)qwen4(?:[:/-]|$)/i.test(model || ''); }
export function usesExpertCache(model) { return isQwen4(model) || /qwen.*a3b/i.test(model || ''); }
export function isGemma4(model) { return /(?:^|\/)gemma4(?:[:/-]|$)/i.test(model || ''); }
export function isMuseGlimmer(model) { return /(?:^|[\\/])muse[-_]?glimmer(?:[:._/-]|$)/i.test(model || ''); }
export function modelSampling(settings) {
  const thinking = settings.think !== false;
  let options = {};
  if (isQwen4(settings.model)) options = { temperature: thinking ? 1 : 0.7, top_p: thinking ? 0.95 : 0.8,
    top_k: 20, min_p: 0, presence_penalty: thinking ? 0 : 1.5, repeat_penalty: 1, draft_num_predict: 2 };
  else if (isGemma4(settings.model) || isMuseGlimmer(settings.model)) options = { temperature: 1, top_p: 0.95, top_k: 64 };
  if (settings.temperature !== null && settings.temperature !== undefined) options.temperature = settings.temperature;
  return options;
}
export function modelThinking(settings) {
  if (settings.think === false) return false;
  if (isMuseGlimmer(settings.model)) return ['low','medium','high','xhigh'].includes(settings.qwenReasoningEffort) ? settings.qwenReasoningEffort : 'xhigh';
  if (isQwen4(settings.model)) return ['low','high','xhigh'].includes(settings.qwenReasoningEffort) ? settings.qwenReasoningEffort : 'high';
  return settings.think;
}
export function preserveThinking(model, reply, { toolTurn = false } = {}) {
  return reply.thinking && (isQwen4(model) || isMuseGlimmer(model) || (isGemma4(model) && toolTurn)) ? { thinking: reply.thinking } : {};
}
