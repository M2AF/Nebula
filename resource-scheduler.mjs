// Unified local hardware lease manager for Nebula (GPU exclusive slot, bounded CPU slots, CPU-pinned aux).
// Coordinates Ollama (primary/quality/swarm), ComfyUI, Blender, CPU Advisor, Image Layers, rembg, and OCR
// without scattered boolean locks, and tracks GPU handoffs/reloads for run-metrics telemetry.
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

export class ResourceScheduler {
  constructor({ gpuSlots = 1, cpuSlots = 2, onEvent = null } = {}) {
    this.capacities = {
      gpu: Math.max(1, Number(gpuSlots) || 1),
      cpu: Math.max(1, Number(cpuSlots) || 2),
      aux: Infinity
    };
    this.active = { gpu: new Map(), cpu: new Map(), aux: new Map() };
    this.queues = { gpu: [], cpu: [], aux: [] };
    this.lastGpuOwner = null;
    this.gpuHandoffs = 0;
    this.onEvent = onEvent;
  }

  /**
   * Acquire a hardware lease for `kind` ('gpu' | 'cpu' | 'aux').
   * Returns a Lease object with idempotent `release()`. Supports AbortSignal while waiting in queue.
   */
  acquire(kind, { ownerId = 'anonymous', vramGb = 0, priority = 0, signal = null } = {}) {
    if (!this.active[kind]) throw new Error('Unknown resource kind: ' + kind);
    if (signal?.aborted) return Promise.reject(new Error('Resource lease cancelled before acquire.'));

    return new Promise((resolve, reject) => {
      const request = {
        id: randomUUID(),
        kind,
        ownerId: String(ownerId),
        vramGb: Number(vramGb) || 0,
        priority: Number(priority) || 0,
        enqueuedAt: Date.now(),
        resolve,
        reject,
        signal,
        onAbort: null
      };

      if (signal) {
        request.onAbort = () => {
          const idx = this.queues[kind].indexOf(request);
          if (idx >= 0) {
            this.queues[kind].splice(idx, 1);
            reject(new Error('Resource lease cancelled while queued.'));
          }
        };
        signal.addEventListener('abort', request.onAbort, { once: true });
      }

      // Insert by descending priority, FIFO within equal priority.
      const queue = this.queues[kind];
      let insertAt = queue.length;
      for (let i = 0; i < queue.length; i++) {
        if (request.priority > queue[i].priority) { insertAt = i; break; }
      }
      queue.splice(insertAt, 0, request);
      this._drain(kind);
    });
  }

  /** Run `fn(lease)` while holding a lease, guaranteeing release on completion or error. */
  async withLease(kind, options, fn) {
    const lease = await this.acquire(kind, options);
    try {
      return await fn(lease);
    } finally {
      lease.release();
    }
  }

  _drain(kind) {
    const activeMap = this.active[kind];
    const queue = this.queues[kind];
    const cap = this.capacities[kind];
    while (activeMap.size < cap && queue.length > 0) {
      const req = queue.shift();
      if (req.signal && req.onAbort) req.signal.removeEventListener('abort', req.onAbort);
      if (req.signal?.aborted) {
        req.reject(new Error('Resource lease cancelled.'));
        continue;
      }
      let handoff = false;
      if (kind === 'gpu') {
        if (this.lastGpuOwner && this.lastGpuOwner !== req.ownerId) {
          this.gpuHandoffs++;
          handoff = true;
        }
        this.lastGpuOwner = req.ownerId;
      }
      let released = false;
      const acquiredAt = Date.now();
      const entry = { id: req.id, kind, ownerId: req.ownerId, vramGb: req.vramGb, acquiredAt, waitMs: acquiredAt - req.enqueuedAt, handoff };
      activeMap.set(req.id, entry);
      this.onEvent?.({ type: 'lease-acquired', ...entry });

      const lease = {
        ...entry,
        release: () => {
          if (released) return;
          released = true;
          activeMap.delete(req.id);
          this.onEvent?.({ type: 'lease-released', id: req.id, kind, ownerId: req.ownerId, heldMs: Date.now() - acquiredAt });
          this._drain(kind);
        }
      };
      req.resolve(lease);
    }
  }

  isBusy(kind = 'gpu') {
    return (this.active[kind]?.size || 0) > 0;
  }

  snapshot() {
    return {
      gpu: { active: [...this.active.gpu.values()], queued: this.queues.gpu.length, capacity: this.capacities.gpu },
      cpu: { active: [...this.active.cpu.values()], queued: this.queues.cpu.length, capacity: this.capacities.cpu },
      aux: { active: [...this.active.aux.values()], queued: 0 },
      gpuHandoffs: this.gpuHandoffs,
      lastGpuOwner: this.lastGpuOwner
    };
  }
}

/**
 * Poll Ollama `/api/ps` (via `loadedModels`) until VRAM (and optionally host RAM) is actually released
 * instead of relying on blind sleeps.
 * Returns `{ released: boolean, remaining: string[], waitedMs: number }`.
 */
export async function waitForVramRelease({ loadedModels, host, signal, timeoutMs = 8000, pollMs = 250, includeRam = false, ignoreNames = null } = {}) {
  const started = Date.now();
  const ignored = ignoreNames ? new Set(ignoreNames) : null;
  while (true) {
    signal?.throwIfAborted();
    const models = await loadedModels({ host, signal }).catch(() => []);
    const active = (models || []).filter(m => {
      if (ignored && ignored.has(m?.name)) return false;
      const vram = Number(m?.vram ?? m?.size_vram) || 0;
      const size = Number(m?.size) || 0;
      return includeRam ? (vram > 0 || size > 0) : vram > 0;
    }).map(m => m.name);
    if (!active.length) return { released: true, remaining: [], waitedMs: Date.now() - started };
    if (Date.now() - started >= timeoutMs) return { released: false, remaining: active, waitedMs: Date.now() - started };
    await sleep(pollMs, undefined, { signal }).catch(() => {});
  }
}

/** Ollama reports "name" and "name:latest" for the same model; compare names without the default tag. */
const ollamaName = name => String(name ?? '').trim().replace(/:latest$/i, '');

/**
 * The Ollama models Nebula itself selects, across every role that can load one on the shared Ollama server:
 * Smart, Fast, CPU, assistant, voice and the embedding model, plus any `extra` names (such as the model of the run
 * in progress). These names qualify for release on the shared server. Ollama's
 * resident-model list does not identify which client loaded a matching name.
 */
export function nebulaOllamaModels(settings = {}, extra = []) {
  return new Set([settings.model, settings.fastModel, settings.cpuModel, settings.assistantModel, settings.voiceModel, ...extra]
    .filter(name => typeof name === 'string' && name.trim()).map(ollamaName));
}

/**
 * Release the GPU on a local Ollama server without touching models Nebula does not own.
 * The server's own /api/ps answer (`loadedModels`) decides: Nebula's models are unloaded, models of other
 * programs are never unloaded. `foreign` is 'refuse' (throw before unloading anything, when another program's
 * model holds GPU memory) or 'leave' (unload only Nebula's models and report the others).
 * `serverOwned` marks a private server that Nebula started for itself: every model on it is Nebula's.
 * `gpuOnly` unloads only models holding GPU memory; `keepIdle` names stay loaded while they hold none.
 * `ledger` (OllamaLedger) narrows "Nebula's" to models it can show Nebula loaded and last used. A model that only
 * matches a configured tag is ambiguous: it may be the user's or another app's copy of the same tag, so it is
 * treated like a foreign model ('refuse' throws OLLAMA_AMBIGUOUS_OWNER, 'leave' leaves it and reports it).
 * Without a ledger every configured tag counts as Nebula's, as before.
 * Models that appear while the handoff runs are judged again after the unloads.
 * Returns { unloaded, foreign, ambiguous, remaining }: `remaining` lists Nebula models still in GPU memory afterwards.
 */
export async function releaseOllamaGpu({ host, owned, loadedModels, unloadModel, signal = null, foreign = 'refuse',
  serverOwned = false, gpuOnly = false, keepIdle = [], foreignMessage = null, ledger = null } = {}) {
  const mine = new Set([...(owned ?? [])].map(ollamaName)), idle = new Set(keepIdle.map(ollamaName));
  const vram = model => Number(model?.vram ?? model?.size_vram) || 0;
  let judge = () => 'foreign';
  const judgeAll = models => {
    const verdict = ledger && !serverOwned ? ledger.classify(host, models, mine) : null;
    judge = model => serverOwned ? 'mine' : verdict ? verdict(model.name) : mine.has(ollamaName(model.name)) ? 'mine' : 'foreign';
    judge.why = model => verdict?.why(model.name) ?? '';
  };
  const isMine = model => judge(model) === 'mine';
  const onGpu = (models, kind) => models.filter(model => judge(model) === kind && vram(model) > 0);
  const refuse = models => {
    if (foreign !== 'refuse') return;
    const others = onGpu(models, 'foreign').map(model => model.name);
    if (others.length)
      throw Object.assign(new Error(foreignMessage?.(others) ?? 'Another program\'s Ollama model (' + others.join(', ') + ') is using the GPU. Unload it or choose a CPU preview.'),
        { code: 'OLLAMA_FOREIGN_MODELS', models: others });
    const unsure = onGpu(models, 'ambiguous');
    if (unsure.length)
      throw Object.assign(new Error('Ollama has ' + unsure.map(model => model.name + ' (' + judge.why(model) + ')').join(', ') +
        ' loaded. It matches a Nebula model, but Nebula cannot confirm it loaded it, so it is left for whoever did. ' +
        'Unload it in Ollama (ollama stop ' + unsure[0].name + ') or choose a CPU preview.'), { code: 'OLLAMA_AMBIGUOUS_OWNER', models: unsure.map(model => model.name) });
  };
  const loaded = (await loadedModels({ host, signal })) || [];
  judgeAll(loaded);
  refuse(loaded);
  const unloaded = [];
  let attempted = false;
  for (const model of loaded) {
    if (!isMine(model) || (gpuOnly && !vram(model)) || (idle.has(ollamaName(model.name)) && !vram(model))) continue;
    signal?.throwIfAborted();
    attempted = true;
    if (await unloadModel(model.name, { host, signal }) !== false) unloaded.push(model.name);
  }
  signal?.throwIfAborted();
  const after = attempted ? (await loadedModels({ host, signal })) || [] : loaded;
  if (attempted) judgeAll(after);
  refuse(after);
  const others = onGpu(after, 'foreign').map(model => model.name), ambiguous = onGpu(after, 'ambiguous').map(model => model.name);
  const remaining = after.filter(model => isMine(model) && vram(model) > 0).map(model => model.name);
  return { unloaded, foreign: others, ambiguous, remaining };
}

const portOf = base => { const url = new URL(base); return url.port || (url.protocol === 'https:' ? '443' : '80'); };
const refused = error => /ECONNREFUSED/.test(String(error?.cause?.code ?? '') + ' ' + String(error?.message ?? ''));

/**
 * Whether the ComfyUI answering at `comfy.base` is the process Nebula started (`comfyServer.child`).
 * All three must hold: Nebula's child is still running; it was launched with --port equal to the address's port;
 * and the server's own /system_stats argv, when it reports one, matches the arguments Nebula launched.
 * Anything else, including a user's ComfyUI Desktop that took the port, is external.
 * Returns { reachable, owned, why, stats }; `refused` marks a closed port (nothing listening).
 */
export async function comfyOwnership({ comfy, comfyServer = null, signal = null, timeoutMs = 2500 } = {}) {
  let stats;
  try { stats = await comfy.json('/system_stats', { signal, timeout: timeoutMs }); }
  catch (error) {
    if (signal?.aborted) throw error;
    return { reachable: false, owned: false, refused: refused(error), why: error.message };
  }
  const child = comfyServer?.running ? comfyServer.child : null, args = child?.spawnargs ?? [];
  if (!child) return { reachable: true, owned: false, why: 'Nebula has no ComfyUI process running', stats };
  const port = args.includes('--port') ? args[args.indexOf('--port') + 1] : null;
  if (port !== portOf(comfy.base)) return { reachable: true, owned: false, why: 'Nebula\'s ComfyUI uses port ' + port + ', not ' + portOf(comfy.base), stats };
  const argv = stats?.system?.argv;
  if (Array.isArray(argv) && argv.length > 1) {
    const launched = args.slice(-(argv.length - 1));
    if (launched.join('\0') !== argv.slice(1).join('\0')) return { reachable: true, owned: false, why: 'the server at this port was started with other arguments', stats };
    return { reachable: true, owned: true, why: 'Nebula\'s process, port and arguments', stats };
  }
  // Older ComfyUI builds do not report argv: the live child process and its port are the only evidence.
  return { reachable: true, owned: true, why: 'Nebula\'s process and port (server reports no argv)', stats };
}

const deviceFreeGb = stats => {
  const device = stats?.devices?.[0];
  return Number.isFinite(device?.vram_free) ? Math.round(device.vram_free / 2 ** 30 * 10) / 10 : null;
};

/**
 * Release ComfyUI GPU/host memory when its queue is idle, without interrupting active work.
 * Only a ComfyUI that Nebula started (see comfyOwnership) is freed, and stopped when `stopOwned` is true.
 * An external server's queue, process and loaded models are never touched: it reports { external: true }.
 */
export async function releaseIdleComfy({ comfy, comfyServer = null, isLocal = true, stopOwned = false, waitForIdle = false, signal = null, timeoutMs = 1500 } = {}) {
  if (!isLocal || !comfy) return { freed: false, stopped: false, busy: false, reachable: false, owned: false };
  const ownership = await comfyOwnership({ comfy, comfyServer, signal, timeoutMs: Math.max(timeoutMs, 2500) });
  if (!ownership.reachable) return { freed: false, stopped: false, busy: false, reachable: false, owned: false };
  const state = waitForIdle && ownership.owned
    ? await comfy.waitUntilIdle({ timeout: Math.max(timeoutMs, 4000) }).catch(() => ({ reachable: false, idle: false }))
    : await comfy.queueIdle({ signal, timeout: timeoutMs }).catch(error => {
        if (signal?.aborted) throw error;
        return { reachable: false, idle: false };
      });
  if (!state.reachable) return { freed: false, stopped: false, busy: false, reachable: false, owned: ownership.owned };
  if (!ownership.owned) return { freed: false, stopped: false, busy: !state.idle, reachable: true, owned: false, external: true };
  if (!state.idle) return { freed: false, stopped: false, busy: true, reachable: true, owned: true };
  await comfy.free().catch(() => {});
  let stopped = false;
  if (stopOwned && comfyServer?.running) {
    await comfyServer.stop().catch(() => {});
    stopped = true;
  }
  return { freed: true, stopped, busy: false, reachable: true, owned: true };
}

/**
 * Make room for an exclusive GPU render (Blender) on a local ComfyUI. Nebula-owned servers behave as before:
 * busy work refuses the render; an idle server is told to unload its models. An external server is never freed,
 * interrupted or stopped: its work refuses the render with a blocker (code COMFY_EXTERNAL_BUSY), and when idle it
 * is left as it is. Its GPU residency cannot be attributed, so `minFreeGb` (optional) refuses when the device has
 * less free memory than the render needs (code COMFY_EXTERNAL_RESIDENT).
 * Returns { reachable, owned, freed, external?, deviceFreeGb }.
 */
export async function prepareComfyForExclusiveGpu({ comfy, comfyServer = null, isLocal = true, signal = null, minFreeGb = 0 } = {}) {
  if (!isLocal || !comfy) return { reachable: false, owned: false, freed: false };
  const ownership = await comfyOwnership({ comfy, comfyServer, signal, timeoutMs: 4000 });
  if (!ownership.reachable) {
    if (ownership.refused) return { reachable: false, owned: false, freed: false };
    throw new Error('Could not verify the ComfyUI queue. Choose a CPU preview.');
  }
  let queue;
  try { queue = await comfy.json('/queue', { signal, timeout: 4000 }); }
  catch (error) {
    if (signal?.aborted) throw error;
    if (refused(error)) return { reachable: false, owned: false, freed: false };
    throw new Error('Could not verify the ComfyUI queue. Choose a CPU preview.');
  }
  if (!Array.isArray(queue?.queue_running) || !Array.isArray(queue?.queue_pending)) throw new Error('Could not verify the ComfyUI queue. Choose a CPU preview.');
  const running = queue.queue_running.length, pending = queue.queue_pending.length, free = deviceFreeGb(ownership.stats);
  if (ownership.owned) {
    if (running || pending) throw new Error('ComfyUI has active or queued work. Wait for it or choose a CPU preview.');
    await comfy.json('/free', { method: 'POST', body: { unload_models: true, free_memory: true }, signal, timeout: 10000 });
    return { reachable: true, owned: true, freed: true, deviceFreeGb: free };
  }
  if (running || pending) {
    throw Object.assign(new Error('ComfyUI at ' + comfy.base + ' was not started by Nebula and has ' + running + ' running and ' + pending +
      ' queued job(s). Nebula leaves its work alone; wait for it to finish or choose a CPU preview.'), { code: 'COMFY_EXTERNAL_BUSY', running, pending });
  }
  if (minFreeGb > 0 && free !== null && free < minFreeGb) {
    throw Object.assign(new Error('ComfyUI at ' + comfy.base + ' was not started by Nebula and only ' + free + ' GB of GPU memory is free. ' +
      'Nebula does not unload its models; free them in ComfyUI or choose a CPU preview.'), { code: 'COMFY_EXTERNAL_RESIDENT', deviceFreeGb: free });
  }
  return { reachable: true, owned: false, freed: false, external: true, deviceFreeGb: free };
}
