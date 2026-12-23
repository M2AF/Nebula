// Streaming client for Ollama /api/chat with thinking and tool-call support.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { basename } from 'node:path';
import { normalizeOllamaUrl, ollamaHost } from './ollama-host.mjs';
import { modelSampling, modelThinking, qualityEnabled, qualityHost, usesExpertCache } from './model-profiles.mjs';
import { DEFAULT_KOKORO_VOICE, normalizeKokoroVoice, normalizeTtsEngine, normalizeTtsQuality, normalizeTtsSpeed } from './tts-catalog.mjs';
import { defaultUnslothUrl, normalizeUnslothUrl, UnslothClient, isUnslothHost } from './unsloth.mjs';
import { unslothRuntime } from './unsloth-runtime.mjs';
import { OllamaLedger } from './ollama-ledger.mjs';

const refusedOrReset = error => /ECONNREFUSED|ECONNRESET/.test(String(error?.cause?.code ?? '') + ' ' + String(error?.message ?? ''));
/** Raw /api/ps for the ownership ledger: null when Ollama cannot say (unreachable or an error reply). */
async function residentModels(host, signal) {
  const response = await fetch(host + '/api/ps', { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(3000)]) : AbortSignal.timeout(3000) })
    .catch(error => { if (refusedOrReset(error)) ollamaLedger.forget(host); throw error; });
  if (!response.ok) return null;
  return ((await response.json()).models ?? []).map(model => ({ name: model.name, digest: model.digest ?? null, expiresAt: model.expires_at ?? null }));
}
/** Which Ollama models Nebula loaded itself (see ollama-ledger.mjs). Desktop attaches it to a file in its data folder. */
export const ollamaLedger = new OllamaLedger({ ps: residentModels });
const claimOllama = (host, model, signal) => isUnslothHost(host) || host === qualityHost ? null : ollamaLedger.claim(host, model, signal);

export const defaultSettings = Object.freeze({
  inferenceBackend: 'ollama',
  unslothUrl: defaultUnslothUrl,
  unslothModel: '',
  unslothFastModel: '',
  unslothReviewModel: '',
  assistantModel: 'qwen3.5:2b-q4_K_M',
  unslothAssistantModel: '',
  unslothEmbeddingModel: 'google/embeddinggemma-300m',
  unslothManageModels: true,
  unslothAutoStart: true,
  unslothExpertCacheMiB: 8192,
  model: 'gemma4:12b',
  numCtx: 32768,
  think: true,
  // auto: concise for a short, self-contained chat turn and full for real tasks (resolved per turn, see
  // autoThinkingEffort); full: think freely; concise: brief thinking, cut off past conciseThinkingChars; off: none.
  thinkingEffort: 'auto',
  // 2: Auto became the default. Settings saved before then with Full are moved to Auto once.
  thinkingDefaultVersion: 2,
  numPredict: 8192,
  keepAlive: '30m',
  maxSteps: 100,
  temperature: null,
  voiceModel: '',
  readAloud: false,
  ttsEngine: 'system',
  ttsVoice: DEFAULT_KOKORO_VOICE,
  ttsSystemVoice: '',
  ttsSpeed: 1,
  ttsQuality: 'fp32',
  comfyUrl: 'http://127.0.0.1:8188',
  imageWorkflow: null,
  freeGpuForImages: true,
  fastModel: 'gemma4:e4b-it-q4_K_M',
  fastContext: 0, // 0 inherits the Smart context; an explicit Fast limit is opt-in.
  fastNumGpu: null, // null inherits placement; limited Fast offload can keep a pair resident.
  keepModelsWarm: false,
  preloadOnStart: false,
  compactChatContext: false,
  comfyAutoStart: true,
  useReferenceModel: true,
  comfyIdleMinutes: 10,
  useFast: false,
  useCpuModel: false,
  qualityMode: false,
  qwenContext: 65536,
  qwenOutput: 16384,
  qwenReasoningEffort: 'high',
  ollamaPath: '',
  ollamaAutoStart: true,
  ollamaLongContext: true,
  ollamaUrl: '',
  numGpu: null,
  pcAssistantEnabled: true,
  cpuAdvisor: false,
  cpuModel: 'qwen4:35b-a3b-q4_K_M',
  cpuContext: 8192,
  cpuOllamaPath: '',
  cpuAllowPaging: false,
  // How many Fast-model workers the swarm runs at once (0 turns the swarm off). 8 was fastest on a 16 GB card.
  swarmWorkers: 8,
  comfyPath: '',
  setupDone: false,
  checkForUpdates: true,
  artifactsFolder: ''
});

export const contextChoices = [8192, 16384, 32768, 65536, 131072];
export const qwenOutputChoices = [4096, 8192, 16384, 24576, 32768];
export const cpuContextChoices = [4096, 8192, 12288, 16384];

/** With concise thinking, thinking longer than this (about 500 tokens) in one step is stopped and Gemma told to act. */
export const conciseThinkingChars = 2000;

export function normalizeSettings(value = {}) {
  const settings = { ...defaultSettings, ...value };
  // Keys belong in secrets.bin, never workspace state or renderer snapshots.
  delete settings.unslothApiKey;
  settings.inferenceBackend = settings.inferenceBackend === 'unsloth' ? 'unsloth' : 'ollama';
  settings.assistantModel = typeof settings.assistantModel === 'string' && /^[\w.:/-]{1,100}$/.test(settings.assistantModel) ? settings.assistantModel : 'qwen3.5:2b-q4_K_M';
  settings.unslothUrl = normalizeUnslothUrl(settings.unslothUrl);
  settings.unslothManageModels = settings.unslothManageModels !== false;
  settings.unslothAutoStart = settings.unslothAutoStart !== false;
  settings.unslothExpertCacheMiB = Number.isInteger(settings.unslothExpertCacheMiB) && settings.unslothExpertCacheMiB >= 0 && settings.unslothExpertCacheMiB <= 65536 ? settings.unslothExpertCacheMiB : 8192;
  for (const key of ['unslothModel', 'unslothFastModel', 'unslothReviewModel', 'unslothAssistantModel', 'unslothEmbeddingModel']) {
    settings[key] = typeof settings[key] === 'string' && /^[\w.:/@+\-]{0,300}$/.test(settings[key]) ? settings[key] : '';
  }
  settings.numGpu = Number.isInteger(settings.numGpu) && settings.numGpu >= 0 && settings.numGpu <= 999 ? settings.numGpu : null;
  settings.pcAssistantEnabled = settings.pcAssistantEnabled !== false;
  settings.cpuAdvisor = settings.cpuAdvisor === true;
  if (!['off', 'ask', 'full'].includes(settings.agentWsl)) settings.agentWsl = 'off';
  settings.useCpuModel = settings.useCpuModel === true;
  settings.qualityMode = settings.qualityMode === true;
  if (!Number.isInteger(settings.qwenContext) || settings.qwenContext < 8192 || settings.qwenContext > 131072) settings.qwenContext = defaultSettings.qwenContext;
  if (!Number.isInteger(settings.qwenOutput) || settings.qwenOutput < 2048 || settings.qwenOutput > 32768) settings.qwenOutput = defaultSettings.qwenOutput;
  if (!['low','medium','high','xhigh'].includes(settings.qwenReasoningEffort)) settings.qwenReasoningEffort = 'high';
  settings.cpuAllowPaging = settings.cpuAllowPaging === true;
  if (typeof settings.cpuModel !== 'string' || !/^[\w.:/-]{1,100}$/.test(settings.cpuModel)) settings.cpuModel = defaultSettings.cpuModel;
  if (!Number.isInteger(settings.cpuContext) || settings.cpuContext < 4096 || settings.cpuContext > 16384) settings.cpuContext = defaultSettings.cpuContext;
  if (typeof settings.cpuOllamaPath !== 'string' || settings.cpuOllamaPath.length > 500) settings.cpuOllamaPath = '';
  if (typeof settings.model !== 'string' || !(settings.inferenceBackend === 'unsloth'
    ? /^[\w.:/@+\-]{1,300}$/ : /^[\w.:/-]{1,100}$/).test(settings.model)) settings.model = defaultSettings.model;
  if (!Number.isInteger(settings.numCtx) || settings.numCtx < 8192 || settings.numCtx > 131072) settings.numCtx = defaultSettings.numCtx;
  // Older settings only had the on/off switch: off becomes 'off', on keeps its effort or 'full'.
  if (!['auto', 'full', 'concise', 'off'].includes(settings.thinkingEffort)) settings.thinkingEffort = value.think === false ? 'off' : 'auto';
  if (value.think === false && value.thinkingEffort === undefined) settings.thinkingEffort = 'off';
  // Full was the default before Auto; an older saved Full moves to Auto once. Choosing Full again afterwards sticks.
  if (value.thinkingDefaultVersion !== 2 && settings.thinkingEffort === 'full') settings.thinkingEffort = 'auto';
  settings.thinkingDefaultVersion = 2;
  settings.think = settings.thinkingEffort !== 'off';
  if (!Number.isInteger(settings.maxSteps) || settings.maxSteps < 4 || settings.maxSteps > 200) settings.maxSteps = defaultSettings.maxSteps;
  if (!Number.isInteger(settings.numPredict) || settings.numPredict < 256 || settings.numPredict > 32768) settings.numPredict = defaultSettings.numPredict;
  if (settings.temperature !== null && !(typeof settings.temperature === 'number' && settings.temperature >= 0 && settings.temperature <= 2)) settings.temperature = null;
  if (typeof settings.voiceModel !== 'string' || (settings.voiceModel && !/^[\w.:/-]{1,100}$/.test(settings.voiceModel))) settings.voiceModel = '';
  settings.readAloud = settings.readAloud === true;
  settings.ttsEngine = normalizeTtsEngine(settings.ttsEngine);
  settings.ttsVoice = normalizeKokoroVoice(settings.ttsVoice);
  settings.ttsSystemVoice = typeof settings.ttsSystemVoice === 'string' ? settings.ttsSystemVoice.slice(0, 120) : '';
  settings.ttsSpeed = normalizeTtsSpeed(settings.ttsSpeed);
  settings.ttsQuality = normalizeTtsQuality(settings.ttsQuality);
  settings.freeGpuForImages = settings.freeGpuForImages !== false;
  if (typeof settings.fastModel !== 'string' || !/^[\w.:/-]{1,100}$/.test(settings.fastModel)) settings.fastModel = defaultSettings.fastModel;
  settings.useFast = settings.useFast === true;
  if (!Number.isInteger(settings.fastContext) || (settings.fastContext !== 0 && (settings.fastContext < 8192 || settings.fastContext > 131072))) settings.fastContext = 0;
  settings.fastNumGpu = Number.isInteger(settings.fastNumGpu) && settings.fastNumGpu >= 0 && settings.fastNumGpu <= 999 ? settings.fastNumGpu : null;
  for (const key of ['keepModelsWarm','preloadOnStart','compactChatContext']) settings[key] = settings[key] === true;
  settings.comfyAutoStart = settings.comfyAutoStart !== false;
  settings.ollamaAutoStart = settings.ollamaAutoStart !== false;
  settings.ollamaLongContext = settings.ollamaLongContext !== false;
  // Empty means this PC (or OLLAMA_HOST); anything else must be a usable http(s) address.
  settings.ollamaUrl = typeof settings.ollamaUrl === 'string' ? normalizeOllamaUrl(settings.ollamaUrl) : '';
  if (!Number.isInteger(settings.swarmWorkers) || settings.swarmWorkers < 0 || settings.swarmWorkers > 12) settings.swarmWorkers = defaultSettings.swarmWorkers;
  if (typeof settings.ollamaPath !== 'string' || settings.ollamaPath.length > 500) settings.ollamaPath = '';
  if (typeof settings.comfyPath !== 'string' || settings.comfyPath.length > 500) settings.comfyPath = '';
  settings.setupDone = settings.setupDone === true;
  settings.checkForUpdates = settings.checkForUpdates !== false;
  if (typeof settings.artifactsFolder !== 'string' || settings.artifactsFolder.length > 500) settings.artifactsFolder = '';
  settings.useReferenceModel = settings.useReferenceModel !== false;
  if (!Number.isInteger(settings.comfyIdleMinutes) || settings.comfyIdleMinutes < 0 || settings.comfyIdleMinutes > 240) settings.comfyIdleMinutes = defaultSettings.comfyIdleMinutes;
  try {
    const url = new URL(settings.comfyUrl);
    settings.comfyUrl = /^https?:$/.test(url.protocol) ? url.origin : defaultSettings.comfyUrl;
  } catch { settings.comfyUrl = defaultSettings.comfyUrl; }
  if (settings.imageWorkflow !== null && (typeof settings.imageWorkflow !== 'object' || Array.isArray(settings.imageWorkflow))) settings.imageWorkflow = null;
  return settings;
}

/** The chat model in use: the Fast model when the header switch is on Fast, otherwise the Smart model. */
export function activeModel(settings) {
  if (settings.inferenceBackend === 'unsloth') return settings.useCpuModel
    ? settings.unslothReviewModel || settings.unslothModel
    : settings.useFast ? settings.unslothFastModel || settings.unslothModel : settings.unslothModel;
  if (settings.useCpuModel) return settings.cpuModel;
  return settings.useFast ? settings.fastModel : settings.model;
}

/** Settings for a chat run, with `model` set to the active model. */
export function chatSettings(settings) {
  if (settings.inferenceBackend === 'unsloth') return { ...settings, model: activeModel(settings),
    host: normalizeUnslothUrl(settings.unslothUrl), cpuOnly: settings.useCpuModel && !settings.qualityMode,
    numCtx: settings.useCpuModel ? (settings.qualityMode ? settings.qwenContext : settings.cpuContext) : settings.numCtx,
    numPredict: settings.useCpuModel ? Math.min(settings.qwenOutput, Math.floor((settings.qualityMode ? settings.qwenContext : settings.cpuContext) / 2)) : settings.numPredict };
  if (qualityEnabled(settings, ollamaHost())) return { ...settings, model: activeModel(settings), cpuOnly: false,
    host: qualityHost, numCtx: settings.useCpuModel ? settings.qwenContext : settings.numCtx,
    numPredict: settings.useCpuModel ? Math.min(settings.qwenOutput, Math.floor(settings.qwenContext / 2)) : settings.numPredict,
    numGpu: settings.useCpuModel ? (usesExpertCache(settings.cpuModel) ? 999 : null) : settings.numGpu, numThread: 8, requestTimeoutMs: 3600000 };
  if (settings.useCpuModel) return { ...settings, cpuOnly: true, model: settings.cpuModel, numCtx: settings.cpuContext,
    numPredict: Math.min(settings.numPredict, Math.floor(settings.cpuContext / 2)),
    numGpu: 0, numThread: 8, host: 'http://127.0.0.1:11436', requestTimeoutMs: 3600000 };
  return { ...settings, model: activeModel(settings), numCtx: settings.useFast && settings.fastContext ? settings.fastContext : settings.numCtx,
    numGpu: settings.useFast && Number.isInteger(settings.fastNumGpu) ? settings.fastNumGpu : settings.numGpu };
}

/**
 * The models Ollama has downloaded, as names with and without ":latest", or null when Ollama is not answering
 * (not installed or not running).
 */
export async function installedModels({ host = ollamaHost(), signal, fetchImpl = fetch } = {}) {
  if (isUnslothHost(host)) return new Set((await new UnslothClient({ fetchImpl }).models({ signal })).map(model => model.id));
  try {
    const response = await fetchImpl(host + '/api/tags', { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(4000)]) : AbortSignal.timeout(4000) });
    if (!response.ok) return null;
    const { models } = await response.json();
    const names = new Set();
    for (const entry of Array.isArray(models) ? models : []) {
      for (const name of [entry?.name, entry?.model]) {
        if (typeof name !== 'string') continue;
        names.add(name);
        if (name.endsWith(':latest')) names.add(name.slice(0, -7));
      }
    }
    return names;
  } catch {
    return null;
  }
}

/**
 * Which of the app's models are missing: { ollama: boolean, missing: [{ name, role }] }. Roles: smart and fast
 * are chat models; embed is the small model used to pick skills and search memory (optional, the app falls back
 * to keyword matching without it).
 */
/** Download sizes of the default models, shown before a download starts. */
const knownSizes = { 'gemma4:12b': 'about 8 GB', 'gemma4:e4b-it-q4_K_M': 'about 7 GB', 'embeddinggemma': 'about 0.6 GB' };

export async function checkModels(settings, { embedModel, installed = installedModels, host } = {}) {
  const names = await installed({ host });
  if (!names) return { ollama: false, missing: [] };
  const wanted = [{ name: settings.model, role: 'smart' }, { name: settings.fastModel, role: 'fast' }];
  if (embedModel) wanted.push({ name: embedModel, role: 'embed' });
  const seen = new Set();
  const missing = wanted.filter(({ name }) => {
    if (!name || seen.has(name)) return false;
    seen.add(name);
    return !names.has(name) && !names.has(name + ':latest');
  });
  return { ollama: true, missing: missing.map(model => knownSizes[model.name] ? { ...model, size: knownSizes[model.name] } : model) };
}

/**
 * Download a model with Ollama. onProgress({ status, completed, total }) is called as layers arrive.
 * Resolves when Ollama reports success; rejects with Ollama's error (for example an unknown model name).
 */
export async function pullModel(model, { onProgress, signal, host = ollamaHost(), fetchImpl = fetch } = {}) {
  const response = await fetchImpl(host + '/api/pull', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model, stream: true }), signal
  });
  if (!response.ok || !response.body) {
    const text = await response.text().catch(() => '');
    let detail = text;
    try { detail = JSON.parse(text).error || text; } catch {}
    throw new Error('Ollama could not download ' + model + ': ' + (detail || 'HTTP ' + response.status));
  }
  const decoder = new TextDecoder();
  let buffer = '';
  let done = false;
  const handle = line => {
    if (!line.trim()) return;
    let event;
    try { event = JSON.parse(line); } catch { return; }
    if (event.error) throw new Error('Ollama could not download ' + model + ': ' + event.error);
    if (event.status === 'success') done = true;
    onProgress?.({ status: String(event.status ?? ''), completed: Number(event.completed) || 0, total: Number(event.total) || 0 });
  };
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) handle(line);
  }
  handle(buffer + decoder.decode());
  if (!done) throw new Error('The download of ' + model + ' stopped before it finished. Try again.');
}

/**
 * Detailed list of models Ollama has downloaded on this server, or null when Ollama is not answering.
 */
export async function installedModelDetails({ host = ollamaHost(), signal, fetchImpl = fetch } = {}) {
  try {
    const response = await fetchImpl(host + '/api/tags', { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(4000)]) : AbortSignal.timeout(4000) });
    if (!response.ok) return null;
    const { models } = await response.json();
    return (Array.isArray(models) ? models : []).map(entry => ({
      name: String(entry?.name || entry?.model || '').trim(),
      size: Number(entry?.size) || 0,
      modifiedAt: typeof entry?.modified_at === 'string' ? entry.modified_at : '',
      family: String(entry?.details?.family || ''),
      parameterSize: String(entry?.details?.parameter_size || ''),
      quantization: String(entry?.details?.quantization_level || '')
    })).filter(entry => entry.name).sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return null;
  }
}

/** Delete an installed model from Ollama. */
export async function deleteModel(model, { host = ollamaHost(), signal, fetchImpl = fetch } = {}) {
  const name = String(model ?? '').trim();
  if (!name || !/^[\w.:/-]{1,100}$/.test(name)) throw new Error('Invalid model name.');
  const response = await fetchImpl(host + '/api/delete', {
    method: 'DELETE', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: name }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000)
  });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    let detail = text;
    try { detail = JSON.parse(text).error || text; } catch {}
    throw new Error('Ollama could not delete ' + name + ': ' + (detail || 'HTTP ' + response.status));
  }
}

/**
 * Import a local .gguf file (and optional mmproj .gguf vision projector) into Ollama via /api/blobs + /api/create.
 * Reports progress via onProgress({ step: 'hash' | 'upload' | 'create', name, status, completed, total }).
 */
export async function importGgufModel({ name, ggufPath, projectorPath = '', preset = 'auto', host = ollamaHost(), signal, onProgress, fetchImpl = fetch } = {}) {
  const modelName = String(name ?? '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}(?::[A-Za-z0-9._-]{1,40})?$/.test(modelName)) {
    throw new Error('Choose a valid model name (letters, numbers, dots, dashes, and an optional :tag, e.g. my-model:q4).');
  }
  const mainPath = String(ggufPath ?? '').trim();
  if (!mainPath || !/\.gguf$/i.test(mainPath)) throw new Error('Choose a .gguf model file to import.');
  const projPath = String(projectorPath ?? '').trim();
  if (projPath && !/\.gguf$/i.test(projPath)) throw new Error('The optional vision projector must be a .gguf file.');

  async function hashAndUpload(filePath, label) {
    const info = await stat(filePath).catch(() => null);
    if (!info || !info.isFile() || info.size <= 0) throw new Error('Could not read ' + label + '.');
    const total = info.size;
    let hashed = 0;
    const hash = createHash('sha256');
    onProgress?.({ step: 'hash', name: label, status: 'hashing ' + label, completed: 0, total });
    await new Promise((resolve, reject) => {
      const stream = createReadStream(filePath, { highWaterMark: 4 * 1024 * 1024 });
      const onAbort = () => { stream.destroy(signal.reason || new Error('Cancelled.')); };
      if (signal?.aborted) { stream.destroy(); return reject(signal.reason || new Error('Cancelled.')); }
      signal?.addEventListener('abort', onAbort, { once: true });
      let lastReport = 0;
      stream.on('data', chunk => {
        hash.update(chunk);
        hashed += chunk.length;
        const now = Date.now();
        if (now - lastReport >= 150 || hashed === total) {
          lastReport = now;
          onProgress?.({ step: 'hash', name: label, status: 'hashing ' + label, completed: hashed, total });
        }
      });
      stream.on('error', err => { signal?.removeEventListener('abort', onAbort); reject(err); });
      stream.on('end', () => { signal?.removeEventListener('abort', onAbort); resolve(); });
    });
    const digest = 'sha256:' + hash.digest('hex');
    signal?.throwIfAborted();
    const head = await fetchImpl(host + '/api/blobs/' + digest, { method: 'HEAD', signal }).catch(() => ({ ok: false }));
    if (head.ok) {
      onProgress?.({ step: 'upload', name: label, status: 'already stored in Ollama', completed: total, total });
      return digest;
    }
    const targetUrl = new URL(host + '/api/blobs/' + digest);
    const transport = targetUrl.protocol === 'https:' ? httpsRequest : httpRequest;
    onProgress?.({ step: 'upload', name: label, status: 'importing ' + label, completed: 0, total });
    await new Promise((resolve, reject) => {
      let uploaded = 0;
      let lastReport = 0;
      const req = transport(targetUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream', 'content-length': String(total) }
      }, response => {
        let text = '';
        response.on('data', chunk => { text += chunk; });
        response.on('error', reject);
        response.on('end', () => {
          signal?.removeEventListener('abort', onAbort);
          if (response.statusCode && response.statusCode >= 200 && response.statusCode < 300) resolve();
          else reject(new Error('Ollama rejected ' + label + ' (HTTP ' + response.statusCode + (text ? ': ' + text.slice(0, 200) : '') + ').'));
        });
      });
      const stream = createReadStream(filePath, { highWaterMark: 4 * 1024 * 1024 });
      const onAbort = () => {
        const err = signal.reason || new Error('Import cancelled.');
        stream.destroy(err);
        req.destroy(err);
      };
      if (signal?.aborted) { onAbort(); return reject(signal.reason || new Error('Import cancelled.')); }
      signal?.addEventListener('abort', onAbort, { once: true });
      req.on('error', err => { signal?.removeEventListener('abort', onAbort); stream.destroy(); reject(err); });
      req.setTimeout(3600000, () => req.destroy(new Error('Timed out while importing ' + label + '.')));
      stream.on('error', err => { signal?.removeEventListener('abort', onAbort); req.destroy(err); reject(err); });
      stream.on('data', chunk => {
        uploaded += chunk.length;
        const now = Date.now();
        if (now - lastReport >= 150 || uploaded === total) {
          lastReport = now;
          onProgress?.({ step: 'upload', name: label, status: 'importing ' + label, completed: uploaded, total });
        }
      });
      stream.pipe(req);
    });
    return digest;
  }

  const mainDigest = await hashAndUpload(mainPath, basename(mainPath));
  const files = { [basename(mainPath)]: mainDigest };
  let projDigest = '';
  if (projPath) {
    projDigest = await hashAndUpload(projPath, basename(projPath));
    files[basename(projPath)] = projDigest;
  }

  const payload = { model: modelName, files, stream: true };
  if (preset === 'qwen4') {
    Object.assign(payload, {
      renderer: 'qwen4', parser: 'qwen4', requires: '0.40.21',
      capabilities: ['completion', 'tools', 'thinking', ...(projDigest ? ['vision'] : [])],
      parameters: { temperature: 1, top_p: 0.95, top_k: 20, min_p: 0, presence_penalty: 0, repeat_penalty: 1, draft_num_predict: 2 }
    });
  } else if (preset === 'gemma4') {
    Object.assign(payload, {
      capabilities: ['completion', 'tools', 'thinking', ...(projDigest ? ['vision'] : [])],
      parameters: { temperature: 1, top_p: 0.95, top_k: 64 }
    });
  }

  onProgress?.({ step: 'create', name: modelName, status: 'registering ' + modelName + ' in Ollama…', completed: 0, total: 0 });
  const response = await fetchImpl(host + '/api/create', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload), signal
  });
  if (!response.ok || !response.body) {
    const text = await response.text().catch(() => '');
    let detail = text;
    try { detail = JSON.parse(text).error || text; } catch {}
    throw new Error('Ollama could not create ' + modelName + ': ' + (detail || 'HTTP ' + response.status));
  }
  const decoder = new TextDecoder();
  let buffer = '';
  let done = false;
  const handle = line => {
    if (!line.trim()) return;
    let event;
    try { event = JSON.parse(line); } catch { return; }
    if (event.error) throw new Error('Ollama could not create ' + modelName + ': ' + event.error);
    if (event.status === 'success') done = true;
    onProgress?.({ step: 'create', name: modelName, status: String(event.status || 'creating…'), completed: 0, total: 0 });
  };
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) handle(line);
  }
  handle(buffer + decoder.decode());
  if (!done) throw new Error('Creating ' + modelName + ' stopped before finishing.');
  return { name: modelName, digest: mainDigest, projectorDigest: projDigest || null };
}

/**
 * Load a model into memory ahead of the next message, with the same context size chats use so Ollama
 * does not reload it. Resolves with the seconds it took.
 */
export async function preloadModel(model, { numCtx, numGpu, keepAlive = '30m', host = ollamaHost(), signal, requestTimeoutMs = 300000, ...settings } = {}) {
  if (isUnslothHost(host)) return unslothRuntime.withModel({ ...settings, model, numCtx, numGpu }, signal, async () => 0);
  const started = Date.now();
  await claimOllama(host, model, signal);
  const response = await fetch(host + '/api/generate', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model, keep_alive: keepAlive, options: { ...(numCtx ? { num_ctx: numCtx } : {}), ...(Number.isInteger(numGpu) ? { num_gpu: numGpu } : {}) } }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(requestTimeoutMs)]) : AbortSignal.timeout(requestTimeoutMs)
  });
  const text = await response.text().catch(() => '');
  if (!response.ok) {
    let detail = text;
    try { detail = JSON.parse(text).error || text; } catch {}
    throw new Error('Ollama could not load ' + model + ': ' + (detail || 'HTTP ' + response.status));
  }
  ollamaLedger.used(host, model, keepAlive);
  return Math.round((Date.now() - started) / 100) / 10;
}

/**
 * Where a reply starts repeating itself, or -1. A small model can fall into saying the same sentence over and over
 * ("I'll call them now.") without ever calling a tool; that is caught when one sentence of 12 or more characters
 * appears 5 times among the last 40 sentences. Also catches a long prose passage repeated twice, which may never
 * reach that short-sentence threshold. Returns the first repeated passage's offset so the reply can be cut back.
 * @param {string} text
 */
export function repetitionStart(text) {
  // Window long outputs so streaming checks stay O(1) instead of rescanning from offset 0.
  const maxScan = 16000;
  const baseOffset = text.length > maxScan ? text.length - maxScan : 0;
  const slice = baseOffset ? text.slice(baseOffset) : text;
  const sentences = [];
  const pattern = /[^\n.!?]+[.!?]*/g;
  for (let match; (match = pattern.exec(slice));) {
    const sentence = match[0].trim();
    if (sentence.length >= 12) sentences.push({ sentence: sentence.replace(/\s+/g, ' '), at: baseOffset + match.index + match[0].indexOf(sentence),
      proseEnd: /[.!?]$/.test(sentence) && (pattern.lastIndex === slice.length || /\s/.test(slice[pattern.lastIndex])) });
  }
  const recent = sentences.slice(-40);
  const counts = new Map();
  for (const { sentence } of recent) counts.set(sentence, (counts.get(sentence) ?? 0) + 1);
  const looping = [...counts].filter(([, count]) => count >= 5).map(([sentence]) => sentence);
  if (looping.length) return Math.min(...recent.filter(entry => looping.includes(entry.sentence)).map(entry => entry.at));
  // Require a substantial multi-sentence prose passage, not repeated HTML tags, JSON rows, or a shared heading.
  const passages = sentences.slice(-120);
  for (let width = 4; width <= 16 && width * 2 <= passages.length; width++) {
    const seen = new Map();
    for (let index = 0; index + width <= passages.length; index++) {
      const window = passages.slice(index, index + width);
      if (window.filter(entry => entry.proseEnd).length < 2) continue;
      const key = window.map(entry => entry.sentence).join(' ');
      if (key.length < 240 || key.split(/\s+/).length < 40) continue;
      const previous = seen.get(key);
      if (previous !== undefined && index - previous >= width) return passages[previous].at;
      if (previous === undefined) seen.set(key, index);
    }
  }
  return -1;
}

/**
 * Send one chat request and stream the reply.
 * onDelta receives { thinking?: string, content?: string } fragments as they arrive.
 * Resolves to { content, thinking, tool_calls, promptTokens, outputTokens, doneReason, outputSeconds, promptSeconds }.
 * A reply whose answer or thinking falls into repeating itself is cut there, with doneReason 'repetition'.
 */
export async function streamChat({ messages, tools = [], settings, signal, onDelta, host = ollamaHost(), format = null, restore = false }) {
  if (settings.inferenceBackend === 'unsloth') return unslothRuntime.chat({
    messages, tools, settings, signal, onDelta, format, restore, repetitionStart, conciseThinkingChars });
  const options = { ...modelSampling(settings), num_ctx: settings.numCtx, num_predict: settings.numPredict };
  if (Number.isInteger(settings.numGpu)) options.num_gpu = settings.numGpu;
  if (Number.isInteger(settings.numThread)) options.num_thread = settings.numThread;
  if (settings.temperature !== null && settings.temperature !== undefined) options.temperature = settings.temperature;
  const timeout = AbortSignal.timeout(settings.requestTimeoutMs ?? 600000);
  // Stops this reply alone (not the whole task) when it starts repeating itself.
  const stopReply = new AbortController();
  await claimOllama(host, settings.model, signal);
  const response = await fetch(host + '/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: settings.model, messages, tools: tools.length ? tools : undefined,
      ...(format ? { format } : {}),
      stream: true, think: modelThinking(settings), keep_alive: settings.keepAlive, options
    }),
    signal: AbortSignal.any([signal, timeout, stopReply.signal].filter(Boolean))
  });
  if (!response.ok || !response.body) {
    const text = await response.text().catch(() => '');
    let detail = text;
    try { detail = JSON.parse(text).error || text; } catch { /* plain text */ }
    throw new Error('Ollama: ' + (detail || 'HTTP ' + response.status));
  }

  const reply = { content: '', thinking: '', tool_calls: [], promptTokens: null, outputTokens: null, doneReason: null, outputSeconds: null, promptSeconds: null };
  const decoder = new TextDecoder();
  let buffer = '';
  const consume = line => {
    if (!line.trim()) return;
    const chunk = JSON.parse(line);
    if (chunk.error) throw new Error('Ollama: ' + chunk.error);
    const message = chunk.message || {};
    if (message.thinking) { reply.thinking += message.thinking; onDelta?.({ thinking: message.thinking }); }
    if (message.content) { reply.content += message.content; onDelta?.({ content: message.content }); }
    if (message.tool_calls?.length) reply.tool_calls.push(...message.tool_calls);
    if (chunk.done) {
      // Ollama reports a duration even for cache hits. Flag long loads as estimates.
      if (chunk.load_duration > 1e9) { reply.modelLoaded = true; reply.loadMs = chunk.load_duration / 1e6; }
      reply.promptTokens = chunk.prompt_eval_count ?? null;
      reply.outputTokens = chunk.eval_count ?? null;
      reply.doneReason = chunk.done_reason ?? null;
      // Ollama reports durations in nanoseconds: how long it took to read the prompt and to write the reply.
      reply.outputSeconds = chunk.eval_duration ? chunk.eval_duration / 1e9 : null;
      reply.promptSeconds = chunk.prompt_eval_duration ? chunk.prompt_eval_duration / 1e9 : null;
    }
  };
  let checkedAt = 0;
  let thoughtAt = 0;
  try {
    for await (const part of response.body) {
      buffer += decoder.decode(part, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) consume(line);
      if (reply.content.length - checkedAt >= 300) {
        checkedAt = reply.content.length;
        const start = repetitionStart(reply.content);
        if (start >= 0) {
          reply.content = reply.content.slice(0, start).trimEnd();
          reply.doneReason = 'repetition';
          stopReply.abort();
          return reply;
        }
      }
      // Concise thinking: a step that keeps thinking without acting is stopped, and the agent asks it to act.
      if (settings.thinkingEffort === 'concise' && !reply.content && !reply.tool_calls.length && reply.thinking.length > conciseThinkingChars) {
        reply.doneReason = 'thinking-limit';
        stopReply.abort();
        return reply;
      }
      // Small models can also loop inside their thinking, which would burn the whole token budget before any answer.
      if (reply.thinking.length - thoughtAt >= 500) {
        thoughtAt = reply.thinking.length;
        const start = repetitionStart(reply.thinking);
        if (start >= 0) {
          reply.thinking = reply.thinking.slice(0, start).trimEnd();
          reply.doneReason = 'repetition';
          stopReply.abort();
          return reply;
        }
      }
    }
  } catch (error) {
    if (reply.doneReason !== 'repetition' && reply.doneReason !== 'thinking-limit') throw error;
    return reply;
  } finally {
    // Ollama restarts the model's keep_alive when this request ends, however it ends.
    ollamaLedger.used(host, settings.model, settings.keepAlive);
  }
  consume(buffer + decoder.decode());
  return reply;
}

/** Ask Ollama to drop a model from memory now (keep_alive 0), freeing GPU memory for other work. */
export async function unloadModel(model, { host = ollamaHost(), signal } = {}) {
  if (isUnslothHost(host)) return unslothRuntime.exclusive(signal, () => unslothRuntime.unload(model, signal));
  const response = await fetch(host + '/api/generate', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model, keep_alive: 0 }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000)
  });
  await response.text().catch(() => '');
  if (!response.ok) throw new Error('Ollama could not unload ' + model + ' (HTTP ' + response.status + ').');
  ollamaLedger.unloaded(host, model);
}

/** Models currently loaded by Ollama, with how much of each sits in GPU memory. */
export async function loadedModels({ host = ollamaHost(), signal } = {}) {
  if (isUnslothHost(host)) return (await unslothRuntime.loaded(signal))
    .map(model => ({ name: model.id, size: null, vram: null }));
  const response = await fetch(host + '/api/ps', { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(5000)]) : AbortSignal.timeout(5000) })
    .catch(error => { if (refusedOrReset(error)) ollamaLedger.forget(host); throw error; });
  if (!response.ok) return [];
  return ((await response.json()).models ?? []).map(model => ({ name: model.name, size: model.size, vram: model.size_vram,
    digest: model.digest ?? null, expiresAt: model.expires_at ?? null, ...(Number.isInteger(model.context_length) ? { numCtx: model.context_length } : {}) }));
}

/**
 * Transcribe a WAV clip with an audio-capable Gemma model. Ollama accepts audio in the images field.
 * Returns the transcript text ('' when the clip has no speech).
 */
export async function transcribe({ wav, model, signal, host = ollamaHost(), keepAlive = '30m' }) {
  const timeout = AbortSignal.timeout(300000);
  await claimOllama(host, model, signal);
  const response = await fetch(host + '/api/chat', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model, stream: false, think: false, keep_alive: keepAlive, options: { temperature: 0, num_predict: 1024 },
      messages: [{ role: 'user', images: [Buffer.from(wav).toString('base64')],
        content: 'Transcribe this audio exactly as spoken, in the language spoken. Output only the transcript, with normal punctuation. If there is no speech, output exactly: [no speech]' }]
    }),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout
  });
  const text = await response.text();
  ollamaLedger.used(host, model, keepAlive);
  let data;
  try { data = JSON.parse(text); } catch { data = { error: text }; }
  if (!response.ok || data.error) {
    const detail = data.error || 'HTTP ' + response.status;
    throw new Error(/does not support|audio|image/i.test(detail) ? 'The model ' + model + ' cannot hear audio (' + detail + '). Choose an audio-capable Gemma 4 model for voice.' : 'Ollama: ' + detail);
  }
  const transcript = (data.message?.content || '').trim();
  return /^\[no speech\]$/i.test(transcript) ? '' : transcript;
}
