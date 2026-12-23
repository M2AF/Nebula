// Coordinate Unsloth model residency across chat, CPU helpers, swarm and GPU handoff.
// Uses Unsloth's authenticated management API; never kills an external process.
// Ownership: a model is Nebula's when Nebula asked Studio to load it and it was not resident before. Models that
// were already resident, or that someone else loaded in Studio, are external: Nebula never unloads them.
import { UnslothClient } from './unsloth.mjs';
import { loopbackListenerIdentity } from './unsloth-listener.mjs';

// Ownership recorded when the Unsloth server's process could not be identified (not Windows, not loopback).
const UNVERIFIED = Symbol('unverified listener');

export function unslothLoadProfile(settings) {
  const cpu = settings.cpuOnly === true;
  const model = settings.model;
  if (!model) throw new Error('Choose an Unsloth model in Dashboard > Models.');
  const pinned = !model.startsWith('ollama/') && /^(.*):((?:UD-|IQ\d|Q\d|BF16|F16|NVFP4)[\w.\-]*)$/i.exec(model);
  const body = { model_path: pinned ? pinned[1] : model,
    ...(pinned ? { gguf_variant: pinned[2] } : {}),
    max_seq_length: settings.numCtx || 32768, n_parallel: settings.unslothParallel || 1,
    force_cancel_active: false };
  if (settings.ollamaLongContext !== false) body.cache_type_kv = 'q8_0';
  if (cpu || Number.isInteger(settings.numGpu)) {
    body.gpu_memory_mode = 'manual'; body.gpu_layers = cpu ? 0 : settings.numGpu;
  } else body.gpu_memory_mode = 'auto';
  if (cpu) body.speculative_type = 'off';
  // Use Unsloth's fitter/expert-cache defaults for Quality mode. Explicit expert
  // offload uses the supported load schema; it does not depend on Ollama flags.
  if (!cpu && settings.qualityMode && /(?:qwen.*a3b|qwen4|moe)/i.test(model)) {
    body.gpu_memory_mode = 'manual'; body.gpu_layers = 999; body.n_cpu_moe = 999;
    body.llama_extra_args = ['--moe-cache-mib', String(settings.unslothExpertCacheMiB || 8192)];
  }
  return { model, body };
}

export class UnslothRuntime {
  constructor({ client = () => new UnslothClient(), onStatus = () => {}, identifyServer = loopbackListenerIdentity } = {}) {
    Object.assign(this, { client, onStatus, identifyServer });
    this.tail = Promise.resolve(); this.current = null; this.generation = 0;
    // Studio URL + "\n" + model id, for models Nebula loaded. Kept across invalidate(): the server still holds them.
    this.owned = new Map();
    // Keys of loads Nebula has asked for and Studio has not answered yet. Studio lists a model only once it has
    // loaded, so observe() must not end these claims: the Dashboard and status polls read the list mid-load.
    this.loading = new Set();
  }
  key(id) { return (this.client().url ?? '') + '\n' + id; }
  owns(id) { return this.owned.has(this.key(id)); }
  /** Forget ownership of models Studio no longer lists (unloaded elsewhere, or Studio restarted). */
  observe(resident) {
    const prefix = this.key(''), present = new Set(resident.map(model => this.key(model.id)));
    for (const key of this.owned.keys()) if (key.startsWith(prefix) && !present.has(key) && !this.loading.has(key)) this.owned.delete(key);
  }
  forget() { const prefix = this.key(''); for (const key of this.owned.keys()) if (key.startsWith(prefix)) this.owned.delete(key); }
  async confirmOwnership(signal) {
    const prefix = this.key('');
    if (![...this.owned.keys()].some(key => key.startsWith(prefix))) return;
    const identity = await this.identifyServer(this.client().url, signal);
    for (const [key, owner] of this.owned) {
      // A model loaded while the server could not be identified keeps the older rule: ownership ends when the
      // connection drops (see invalidate). One loaded under a known server ends when that identity changes or can
      // no longer be read, so a restart that kept the model ID never makes Nebula unload someone else's model.
      if (key.startsWith(prefix) && owner !== UNVERIFIED && owner !== identity) {
        this.owned.delete(key);
        this.current = null;
      }
    }
  }
  /** Which resident models Nebula loaded and which belong to someone else. */
  ownership(signal) {
    return this.exclusive(signal, async () => {
      const resident = await this.loaded(signal);
      await this.confirmOwnership(signal);
      return { nebula: resident.filter(model => this.owns(model.id)).map(model => model.id),
        external: resident.filter(model => !this.owns(model.id)).map(model => model.id) };
    });
  }
  invalidate() { this.current = null; this.generation++; }
  async exclusive(signal, work) {
    signal?.throwIfAborted();
    let started = false;
    const run = this.tail.then(() => { signal?.throwIfAborted(); started = true; return work(); });
    this.tail = run.then(() => {}, () => {});
    if (!signal) return run;
    let aborted;
    const cancelled = new Promise((_, reject) => {
      aborted = () => { if (!started) reject(signal.reason || new Error('Stopped.')); };
      signal.addEventListener('abort', aborted, { once: true });
      if (signal.aborted) aborted();
    });
    try { return await Promise.race([run, cancelled]); }
    finally { signal.removeEventListener('abort', aborted); }
  }
  async loaded(signal) {
    let response;
    try { response = await this.client().request('/api/inference/loaded-models', { signal }); }
    catch (error) {
      // A refused or reset connection means Studio stopped or restarted; whatever runs there now holds none of
      // Nebula's models. Forgetting errs safe: Nebula may report its own model as external, never the reverse.
      if (['ECONNREFUSED', 'ECONNRESET'].includes(error.cause?.code)) this.forget();
      throw error;
    }
    const data = await response.json();
    if (!Array.isArray(data.data)) throw new Error('Unsloth returned an invalid loaded-model list. Update Unsloth to enable model management.');
    const resident = data.data.filter(model => typeof model.id === 'string');
    this.observe(resident);
    return resident;
  }
  async activate(settings, signal) {
    const profile = unslothLoadProfile(settings), signature = JSON.stringify(profile);
    const resident = await this.loaded(signal);
    // Warm automatic inference does not change server residency. Check before
    // applying a placement or before a switch can unload a previous model.
    if (this.current?.signature !== signature || profile.body.gpu_memory_mode === 'manual') await this.confirmOwnership(signal);
    const mine = resident.filter(model => this.owns(model.id));
    const external = resident.find(model => model.id === profile.model && !this.owns(model.id));
    if (external) {
      if (profile.body.gpu_memory_mode === 'manual') {
        throw new Error('Unsloth Studio already has ' + profile.model +
          ' loaded outside Nebula. Use automatic placement or unload it in Studio so Nebula can apply the requested placement.');
      }
      // Do not send /load for an external model. That could reconfigure it.
      this.current = { signature, settings: { ...settings }, model: profile.model };
      return;
    }
    if (this.current?.signature === signature) {
      if (mine.length === 1 && mine[0].id === profile.model) return;
    }
    // An Unsloth server can keep multiple slots resident. Explicitly step Nebula's
    // old models aside so CPU fallback, Quality and swarm get its memory back.
    // Models loaded outside Nebula stay; Studio places the new model around them.
    for (const model of mine) {
      if (!await this.unload(model.id, signal)) throw Error('Unsloth restarted or its ownership became uncertain during the model switch.');
    }
    // Claim the model before asking: if this load is cancelled but Studio finishes it, the copy is still Nebula's.
    // A model that was already resident (someone else's) is never claimed.
    const identity = await this.identifyServer(this.client().url, signal);
    const claim = this.key(profile.model);
    this.owned.set(claim, identity ?? UNVERIFIED);
    this.loading.add(claim);
    this.onStatus('Unsloth: loading ' + profile.model + (settings.cpuOnly ? ' on CPU' : '') + '…');
    let accepted = false;
    try {
      // Public Ollama aliases and local models_dir GGUF folders work for OpenAI chat,
      // while the management load endpoint needs the local inventory handle (ref:...)
      // to load local weights instead of trying to download from Hugging Face.
      const needsLocalRef = profile.model.startsWith('ollama/') || (!profile.body.model_path.includes('/') && Boolean(profile.body.gguf_variant));
      if (needsLocalRef) {
        const catalogResponse = await this.client().request('/api/models/local', { signal, timeout: 120000 });
        const catalog = await catalogResponse.json();
        const local = catalog.models?.find(model => /^ref:[a-f0-9]+$/i.test(model.id) && (
          model.model_id === profile.model ||
          (!profile.model.startsWith('ollama/') && (model.model_id === profile.body.model_path || model.display_name === profile.body.model_path))
        ));
        if (local) profile.body.model_path = local.id;
        else if (profile.model.startsWith('ollama/')) throw new Error('The reused Ollama model is no longer available in Unsloth. Refresh its local model folders.');
      }
      const loadStart = Date.now();
      const response = await this.client().request('/api/inference/load', { method: 'POST', body: JSON.stringify(profile.body), signal, timeout: 3600000 });
      const result = await response.json();
      if (!(result.success === true || ['loaded', 'already_loaded'].includes(result.status)) || result.error)
        throw new Error(typeof result.error === 'string' ? result.error : 'Model load failed.');
      accepted = result.status !== 'already_loaded';
      if (!accepted) this.owned.delete(this.key(profile.model));
      // The server echoes requested placement separately from actual offloaded layers.
      // Refuse a CPU helper if it reports any actual GPU layers.
      if (settings.cpuOnly && (result.gpu_layers !== 0 || (result.offloaded_layers != null && result.offloaded_layers !== 0)))
        throw new Error('Unsloth did not honor CPU-only placement. Choose a GGUF model with CPU placement support.');
      if (accepted) this.onLoaded?.(profile.model, Date.now()-loadStart);
      this.current = { signature, settings: { ...settings }, model: profile.model };
    } catch (error) {
      this.current = null;
      if (signal?.aborted) throw signal.reason;
      if (!accepted) this.owned.delete(this.key(profile.model));
      throw new Error('Unsloth model management: ' + error.message + ' Use a current Unsloth version and a full access key from Settings > API.');
    } finally { this.loading.delete(claim); }
  }
  async unload(model, signal) {
    await this.confirmOwnership(signal);
    if (!this.owns(model)) return false;
    const response = await this.client().request('/models/unload', { method: 'POST', body: JSON.stringify({ model }), signal, timeout: 120000 });
    const result = await response.json();
    if (result.success !== true) throw new Error('Unsloth did not confirm unloading ' + model + '.');
    if (this.current?.model === model) this.current = null;
    const loaded = await this.loaded(signal);
    if (loaded.some(entry => entry.id === model)) throw new Error('Unsloth still reports ' + model + ' loaded; GPU handoff stopped.');
    return true;
  }
  /**
   * Unload the models Nebula loaded and return their ids. External models are never unloaded.
   * external 'block' (default, for GPU handoffs): when an external model is resident, throw a blocker
   * (code UNSLOTH_EXTERNAL_MODELS, .models) before unloading anything. 'keep': release Nebula's models only.
   */
  async releaseUnlocked(signal, { external = 'block' } = {}) {
    const resident = await this.loaded(signal);
    await this.confirmOwnership(signal);
    const blocker = models => Object.assign(new Error('Unsloth Studio has models Nebula did not load (' + models.join(', ') +
      '). Nebula left them loaded, so it cannot free the GPU. Unload them in Unsloth Studio or choose a CPU preview.'),
      { code: 'UNSLOTH_EXTERNAL_MODELS', models });
    const others = resident.filter(model => !this.owns(model.id)).map(model => model.id);
    if (others.length && external === 'block') throw blocker(others);
    const mine = resident.filter(model => this.owns(model.id)).map(model => model.id);
    const released = [];
    for (const id of mine) if (await this.unload(id, signal)) released.push(id);
    this.current = null;
    const after = await this.loaded(signal);
    if (after.some(model => this.owns(model.id))) throw new Error('Unsloth still has loaded models; GPU handoff stopped.');
    const appeared = after.filter(model => !this.owns(model.id)).map(model => model.id);
    if (appeared.length && external === 'block') throw blocker(appeared);
    return released;
  }
  release(signal, options) { return this.exclusive(signal, () => this.releaseUnlocked(signal, options)); }
  async withModel(settings, signal, work, { restore = false } = {}) {
    return this.exclusive(signal, async () => {
      const previous = this.current, generation = this.generation;
      try { await this.activate(settings, signal); return await work(this.client()); }
      finally {
        if (restore) {
          // A cancelled CPU helper or swarm releases residency without restarting a large model.
          await this.releaseUnlocked(undefined, { external: 'keep' });
          if (previous && !signal?.aborted && generation === this.generation) await this.activate(previous.settings);
        }
      }
    });
  }
  chat(options) {
    if (options.settings.unslothManageModels === false) {
      if (options.settings.cpuOnly || options.settings.qualityMode) throw new Error('Enable Unsloth model management for CPU placement and Quality mode.');
      return this.client().chat(options);
    }
    return this.withModel(options.settings, options.signal, client => client.chat(options), { restore: options.restore === true });
  }
  async embeddings({ model, input, signal }) {
    return this.exclusive(signal, async () => {
      const response = await this.client().request('/v1/embeddings', { method: 'POST',
        body: JSON.stringify({ model, input, encoding_format: 'float' }), signal, timeout: 120000 });
      const result = await response.json();
      if (!Array.isArray(result.data) || result.data.length !== input.length) throw new Error('Unsloth returned an invalid embedding batch.');
      const data = [...result.data].sort((a, b) => a.index - b.index);
      if (data.some((entry, index) => entry.index !== index || !Array.isArray(entry.embedding) || !entry.embedding.length || entry.embedding.some(value => !Number.isFinite(value))))
        throw new Error('Unsloth returned invalid embedding vectors.');
      if (data.some(entry => entry.embedding.length !== data[0].embedding.length)) throw new Error('Unsloth returned mixed embedding dimensions.');
      return data.map(entry => entry.embedding);
    });
  }
}
export const unslothRuntime = new UnslothRuntime();
