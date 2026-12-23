// ComfyUI client for local image generation. Talks to ComfyUI's HTTP API (/prompt, /history, /view)
// and its WebSocket for progress. The default workflow mirrors ComfyUI's bundled
// "image_z_image_turbo" template, flattened to API format.
import { randomUUID } from 'node:crypto';

export const defaultComfyUrl = 'http://127.0.0.1:8188';
export const zImageModels = { unet: 'z_image_turbo_bf16.safetensors', clip: 'qwen_3_4b.safetensors', vae: 'ae.safetensors' };
const sizeLimit = { min: 256, max: 2048 };

/** Z-Image Turbo text-to-image in ComfyUI API format (same nodes and settings as the bundled template). */
export function zImageTurboWorkflow({ prompt, width = 1024, height = 1024, seed = 0, steps = 8, prefix = 'gemma' }, models = zImageModels) {
  return {
    28: { class_type: 'UNETLoader', inputs: { unet_name: models.unet, weight_dtype: 'default' } },
    30: { class_type: 'CLIPLoader', inputs: { clip_name: models.clip, type: 'lumina2', device: 'default' } },
    29: { class_type: 'VAELoader', inputs: { vae_name: models.vae } },
    11: { class_type: 'ModelSamplingAuraFlow', inputs: { shift: 3, model: ['28', 0] } },
    27: { class_type: 'CLIPTextEncode', inputs: { text: prompt, clip: ['30', 0] } },
    33: { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['27', 0] } },
    13: { class_type: 'EmptySD3LatentImage', inputs: { width, height, batch_size: 1 } },
    3: { class_type: 'KSampler', inputs: { seed, steps, cfg: 1, sampler_name: 'res_multistep', scheduler: 'simple', denoise: 1,
      model: ['11', 0], positive: ['27', 0], negative: ['33', 0], latent_image: ['13', 0] } },
    8: { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['29', 0] } },
    9: { class_type: 'SaveImage', inputs: { filename_prefix: prefix, images: ['8', 0] } }
  };
}

export const kleinModels = { unet: 'flux-2-klein-4b-fp8.safetensors', clip: 'qwen_3_4b.safetensors', vae: 'flux2-vae.safetensors' };

/**
 * FLUX.2 Klein 4B (distilled) generation guided by real reference images, in ComfyUI API format. Mirrors the
 * bundled "image_flux2_klein_image_edit_4b_distilled" template: each reference is scaled to about 1 MP,
 * VAE-encoded and attached to both conditionings with ReferenceLatent. `images` are names returned by
 * uploadImage. The output size is the requested size, not the reference's.
 */
export function kleinReferenceWorkflow({ prompt, width = 1024, height = 1024, seed = 0, steps = 4, images = [], prefix = 'gemma' }, models = kleinModels) {
  const workflow = {
    1: { class_type: 'UNETLoader', inputs: { unet_name: models.unet, weight_dtype: 'default' } },
    2: { class_type: 'CLIPLoader', inputs: { clip_name: models.clip, type: 'flux2', device: 'default' } },
    3: { class_type: 'VAELoader', inputs: { vae_name: models.vae } },
    4: { class_type: 'CLIPTextEncode', inputs: { text: prompt, clip: ['2', 0] } },
    5: { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['4', 0] } }
  };
  let positive = ['4', 0];
  let negative = ['5', 0];
  images.forEach((image, index) => {
    const id = 100 + index * 10;
    workflow[id] = { class_type: 'LoadImage', inputs: { image } };
    workflow[id + 1] = { class_type: 'ImageScaleToTotalPixels', inputs: { image: [String(id), 0], upscale_method: 'nearest-exact', megapixels: 1, resolution_steps: 1 } };
    workflow[id + 2] = { class_type: 'VAEEncode', inputs: { pixels: [String(id + 1), 0], vae: ['3', 0] } };
    workflow[id + 3] = { class_type: 'ReferenceLatent', inputs: { conditioning: positive, latent: [String(id + 2), 0] } };
    workflow[id + 4] = { class_type: 'ReferenceLatent', inputs: { conditioning: negative, latent: [String(id + 2), 0] } };
    positive = [String(id + 3), 0];
    negative = [String(id + 4), 0];
  });
  Object.assign(workflow, {
    10: { class_type: 'EmptyFlux2LatentImage', inputs: { width, height, batch_size: 1 } },
    11: { class_type: 'Flux2Scheduler', inputs: { steps, width, height } },
    12: { class_type: 'RandomNoise', inputs: { noise_seed: seed } },
    13: { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } },
    14: { class_type: 'CFGGuider', inputs: { model: ['1', 0], positive, negative, cfg: 1 } },
    15: { class_type: 'SamplerCustomAdvanced', inputs: { noise: ['12', 0], guider: ['14', 0], sampler: ['13', 0], sigmas: ['11', 0], latent_image: ['10', 0] } },
    16: { class_type: 'VAEDecode', inputs: { samples: ['15', 0], vae: ['3', 0] } },
    17: { class_type: 'SaveImage', inputs: { filename_prefix: prefix, images: ['16', 0] } }
  });
  return workflow;
}

/**
 * Fill a user workflow (ComfyUI "Export (API)" JSON) whose inputs contain {{prompt}}, {{width}},
 * {{height}}, {{seed}} or {{steps}}. A value that is exactly one placeholder keeps the value's type.
 */
export function fillWorkflow(template, values) {
  const walk = value => {
    if (typeof value === 'string') {
      const whole = /^\{\{(\w+)\}\}$/.exec(value);
      if (whole && Object.hasOwn(values, whole[1])) return values[whole[1]];
      return value.replace(/\{\{(\w+)\}\}/g, (match, key) => Object.hasOwn(values, key) ? String(values[key]) : match);
    }
    if (Array.isArray(value)) return value.map(walk);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, walk(item)]));
    return value;
  };
  return walk(template);
}

/** Check that a parsed workflow is in API format and has a prompt placeholder and an image output. */
export function validateWorkflow(workflow) {
  if (!workflow || typeof workflow !== 'object' || Array.isArray(workflow)) throw new Error('The workflow must be a JSON object.');
  if (Array.isArray(workflow.nodes)) throw new Error('This is a UI workflow. In ComfyUI use Workflow → Export (API) and import that file.');
  const nodes = Object.values(workflow);
  if (!nodes.length || !nodes.every(node => node && typeof node.class_type === 'string' && node.inputs && typeof node.inputs === 'object')) {
    throw new Error('Every node needs class_type and inputs (ComfyUI API format).');
  }
  if (!JSON.stringify(workflow).includes('{{prompt}}')) throw new Error('Put {{prompt}} in the text input that should receive Gemma\'s prompt.');
  if (!nodes.some(node => /SaveImage|PreviewImage/.test(node.class_type))) throw new Error('The workflow needs a SaveImage node.');
  return workflow;
}

export function normalizeImageRequest(args) {
  const snap = value => Math.round(Math.min(sizeLimit.max, Math.max(sizeLimit.min, Number(value) || 1024)) / 64) * 64;
  const prompt = String(args.prompt ?? '').trim();
  if (prompt.length < 3) throw new Error('Describe the image in the prompt.');
  return {
    prompt: prompt.slice(0, 4000),
    width: snap(args.width ?? 1024),
    height: snap(args.height ?? 1024),
    seed: Number.isSafeInteger(args.seed) && args.seed >= 0 ? args.seed : Math.floor(Math.random() * 2 ** 32),
    steps: Math.min(30, Math.max(1, Math.round(Number(args.steps) || 8)))
  };
}

export class ComfyClient {
  constructor(baseUrl = defaultComfyUrl, { fetch: fetcher = globalThis.fetch, WebSocket: Socket = globalThis.WebSocket, canInterrupt = () => true } = {}) {
    const url = new URL(baseUrl);
    if (!/^https?:$/.test(url.protocol)) throw new Error('ComfyUI address must start with http:// or https://.');
    this.base = url.origin;
    this.fetch = fetcher;
    this.Socket = Socket;
    this.canInterrupt = canInterrupt;
  }

  async request(path, { method = 'GET', body, signal, timeout = 15000 } = {}) {
    const timer = AbortSignal.timeout(timeout);
    const response = await this.fetch(this.base + path, {
      method, signal: signal ? AbortSignal.any([signal, timer]) : timer,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body)
    }).catch(error => {
      if (signal?.aborted) throw error;
      throw new Error('ComfyUI is not reachable at ' + this.base + '. Start ComfyUI Desktop and try again. (' + (error.cause?.code || error.message) + ')');
    });
    return response;
  }

  async json(path, options) {
    const response = await this.request(path, options);
    const text = await response.text();
    let data;
    try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
    if (!response.ok) throw new Error(describeError(data) || 'ComfyUI returned HTTP ' + response.status + '.');
    return data;
  }

  /** Returns { ok, version, device, vram, freeVram, models } or { ok: false, error }. */
  async status(signal) {
    try {
      const stats = await this.json('/system_stats', { signal, timeout: 4000 });
      const device = stats.devices?.[0];
      const models = await this.json('/models/diffusion_models', { signal, timeout: 4000 }).catch(() => []);
      return { ok: true, version: stats.system?.comfyui_version || '', device: device?.name || '', vram: device?.vram_total || 0,
        freeVram: device?.vram_free || 0, models: Array.isArray(models) ? models : [] };
    } catch (error) {
      if (signal?.aborted) throw error;
      return { ok: false, error: error.message };
    }
  }

  /** Model files ComfyUI can see in one of its folders (diffusion_models, vae, text_encoders, …). */
  async models(folder, signal) {
    const list = await this.json('/models/' + encodeURIComponent(folder), { signal, timeout: 5000 }).catch(() => []);
    return Array.isArray(list) ? list : [];
  }

  /** True when every model of a set (unet, clip, vae) is installed. */
  async hasModels(models, signal) {
    const [unets, clips, vaes] = await Promise.all([this.models('diffusion_models', signal), this.models('text_encoders', signal), this.models('vae', signal)]);
    return unets.includes(models.unet) && clips.includes(models.clip) && vaes.includes(models.vae);
  }

  /** Upload an image to ComfyUI's input folder. Returns the name LoadImage expects ("subfolder/file.png"). */
  async uploadImage(bytes, filename, { subfolder = 'gemma-harness', signal } = {}) {
    const form = new FormData();
    form.append('image', new Blob([bytes]), filename);
    form.append('subfolder', subfolder);
    form.append('type', 'input');
    form.append('overwrite', 'true');
    const response = await this.fetch(this.base + '/upload/image', {
      method: 'POST', body: form, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(60000)]) : AbortSignal.timeout(60000)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.name) throw new Error('ComfyUI did not accept the reference image (HTTP ' + response.status + ').');
    return data.subfolder ? data.subfolder + '/' + data.name : data.name;
  }

  /** Inspect ComfyUI's queue without throwing. Returns { reachable, idle, running, pending }. */
  async queueIdle({ signal, timeout = 2500 } = {}) {
    try {
      const queue = await this.json('/queue', { signal, timeout });
      if (!Array.isArray(queue?.queue_running) || !Array.isArray(queue?.queue_pending)) {
        return { reachable: true, idle: false, running: 0, pending: 0 };
      }
      const running = queue.queue_running.length;
      const pending = queue.queue_pending.length;
      return { reachable: true, idle: running === 0 && pending === 0, running, pending };
    } catch (error) {
      if (signal?.aborted) throw error;
      return { reachable: false, idle: false, running: 0, pending: 0 };
    }
  }

  /** Wait briefly for an interrupted or finishing ComfyUI queue to become idle. */
  async waitUntilIdle({ timeout = 6000, pollMs = 250 } = {}) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const state = await this.queueIdle({ timeout: Math.min(2000, Math.max(500, deadline - Date.now())) }).catch(() => ({ reachable: false, idle: false }));
      if (!state.reachable || state.idle) return state;
      await new Promise(resolve => setTimeout(resolve, pollMs));
    }
    return this.queueIdle({ timeout: 1500 }).catch(() => ({ reachable: false, idle: false }));
  }

  /** Release ComfyUI's models from GPU/host memory so the chat model can reload cleanly. */
  async free({ waitForIdle = false, timeout = 6000, pollMs = 250 } = {}) {
    if (waitForIdle) await this.waitUntilIdle({ timeout, pollMs }).catch(() => {});
    await this.request('/free', { method: 'POST', body: { unload_models: true, free_memory: true }, timeout: 10000 }).catch(() => {});
  }

  /**
   * Queue a workflow and wait for its first image.
   * Returns { image: Buffer, filename, promptId, seconds }. With output: '3d' it waits for the first saved 3D model
   * (SaveGLB) instead and returns { model: Buffer, modelName, image: Buffer | null, filename, promptId, seconds }, where
   * image is the workflow's first preview image, if any.
   */
  async generate(workflow, { signal, onProgress, timeout = 600000, output: kind = 'image' } = {}) {
    const clientId = randomUUID();
    const started = Date.now();
    const socket = this.watch(clientId, onProgress);
    let promptId;
    let stopPromise = null;
    const stop = () => {
      if (!promptId) return;
      stopPromise = Promise.allSettled([
        this.request('/queue', { method: 'POST', body: { delete: [promptId] }, timeout: 4000 }),
        Promise.resolve().then(async () => {
          // Older ComfyUI versions may treat /interrupt as a server-wide operation.
          if (await this.canInterrupt(this)) {
            await this.request('/interrupt', { method: 'POST', body: { prompt_id: promptId }, timeout: 4000 });
          }
        })
      ]);
    };
    signal?.addEventListener('abort', stop, { once: true });
    try {
      const queued = await this.json('/prompt', { method: 'POST', body: { prompt: workflow, client_id: clientId }, signal });
      promptId = queued.prompt_id;
      if (!promptId) throw new Error('ComfyUI did not accept the workflow. ' + (describeError(queued) || ''));
      onProgress?.({ stage: 'queued', position: queued.number });
      let entry;
      while (Date.now() - started < timeout) {
        signal?.throwIfAborted();
        const history = await this.json('/history/' + encodeURIComponent(promptId), { signal });
        entry = history[promptId];
        if (entry?.status?.completed || entry?.status?.status_str === 'error') break;
        await delay(700, signal);
      }
      if (!entry) throw new Error('ComfyUI did not finish within ' + Math.round(timeout / 1000) + ' s.');
      if (entry.status?.status_str === 'error') throw new Error('ComfyUI failed: ' + executionError(entry.status.messages));
      if (kind === '3d') {
        const saved = Object.values(entry.outputs ?? {}).flatMap(node => node['3d'] ?? []).find(item => item?.filename);
        if (!saved) throw new Error('The workflow finished without saving a 3D model.');
        const model = await this.download(saved, signal, '3D model');
        const preview = Object.values(entry.outputs ?? {}).flatMap(node => node.images ?? [])[0];
        const image = preview ? await this.download(preview, signal, 'preview image').catch(() => null) : null;
        return { model, modelName: saved.filename, image, filename: preview?.filename ?? null, promptId, seconds: Math.round((Date.now() - started) / 100) / 10 };
      }
      const output = Object.values(entry.outputs ?? {}).flatMap(node => node.images ?? []).find(item => item.type === 'output') ??
        Object.values(entry.outputs ?? {}).flatMap(node => node.images ?? [])[0];
      if (!output) throw new Error('The workflow finished without producing an image.');
      const query = new URLSearchParams({ filename: output.filename, subfolder: output.subfolder || '', type: output.type || 'output' });
      const response = await this.request('/view?' + query, { signal, timeout: 60000 });
      if (!response.ok) throw new Error('Could not download the image from ComfyUI (HTTP ' + response.status + ').');
      const image = Buffer.from(await response.arrayBuffer());
      return { image, filename: output.filename, promptId, seconds: Math.round((Date.now() - started) / 100) / 10 };
    } finally {
      signal?.removeEventListener('abort', stop);
      if (signal?.aborted && !stopPromise && promptId) stop();
      if (stopPromise) await stopPromise.catch(() => {});
      try { socket?.close(); } catch {}
    }
  }

  /** Download one saved output ({ filename, subfolder, type }) through /view. */
  async download(item, signal, what = 'file') {
    const query = new URLSearchParams({ filename: item.filename, subfolder: item.subfolder || '', type: item.type || 'output' });
    const response = await this.request('/view?' + query, { signal, timeout: 120000 });
    if (!response.ok) throw new Error('Could not download the ' + what + ' from ComfyUI (HTTP ' + response.status + ').');
    return Buffer.from(await response.arrayBuffer());
  }

  watch(clientId, onProgress) {
    if (!onProgress || !this.Socket) return null;
    try {
      const socket = new this.Socket(this.base.replace(/^http/, 'ws') + '/ws?clientId=' + clientId);
      socket.addEventListener('message', event => {
        if (typeof event.data !== 'string') return;
        try {
          const message = JSON.parse(event.data);
          if (message.type === 'progress') onProgress({ stage: 'sampling', value: message.data.value, max: message.data.max });
          else if (message.type === 'executing' && message.data?.node) onProgress({ stage: 'running', node: message.data.node });
        } catch {}
      });
      socket.addEventListener('error', () => {});
      return socket;
    } catch { return null; }
  }
}

function describeError(data) {
  if (!data || typeof data !== 'object') return '';
  const parts = [];
  if (data.error) parts.push(typeof data.error === 'string' ? data.error : [data.error.message, data.error.details].filter(Boolean).join(': '));
  for (const [id, node] of Object.entries(data.node_errors ?? {})) {
    for (const error of node.errors ?? []) parts.push('node ' + id + ' (' + node.class_type + '): ' + [error.message, error.details].filter(Boolean).join(': '));
  }
  return parts.join('; ').slice(0, 1500);
}

function executionError(messages = []) {
  const error = messages.find(([type]) => type === 'execution_error')?.[1];
  return error ? (error.node_type ? error.node_type + ': ' : '') + (error.exception_message || 'unknown error').trim().slice(0, 1200) : 'unknown error';
}

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
  });
}
