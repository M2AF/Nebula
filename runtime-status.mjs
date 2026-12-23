// Live state of the background work behind a chat: is the chat model loaded or loading, is ComfyUI off,
// starting, rendering or idle, and is Gemma unloaded for an image. The renderer shows it in the chat's
// status strip. State comes from the app's own events, plus a light poll of Ollama and ComfyUI so changes
// made outside the app (closing ComfyUI Desktop, Ollama unloading a model) also show up.

const defaultEstimates = { model: 45, comfy: 60 };

export class RuntimeStatus {
  /**
   * emit(state) is called after every change. loaded() -> [{ name }] lists Ollama's loaded models;
   * comfyUp() -> boolean says whether ComfyUI answers. Estimates are learned load times in seconds.
   */
  constructor({ emit, loaded, comfyUp, estimates = {}, now = () => Date.now() }) {
    this.emitter = emit;
    this.loaded = loaded;
    this.comfyUp = comfyUp;
    this.now = now;
    this.estimates = { ...estimates };
    this.state = {
      model: { name: '', state: 'unknown', since: 0, estimate: defaultEstimates.model },
      comfy: { state: 'unknown', since: 0, estimate: defaultEstimates.comfy, background: false, step: 0, steps: 0, stopAt: 0 },
      gpu: { state: 'idle' }
    };
  }

  snapshot() { return structuredClone(this.state); }

  emit() { this.emitter?.(this.snapshot()); }

  estimateFor(key) { return Math.round(this.estimates[key] ?? defaultEstimates[key.startsWith('model:') ? 'model' : 'comfy']); }

  /** Remember how long a load took, smoothing toward recent runs. */
  learn(key, seconds) {
    if (!(seconds > 1 && seconds < 900)) return;
    const previous = this.estimates[key];
    this.estimates[key] = previous ? previous * 0.5 + seconds * 0.5 : seconds;
  }

  /** The chat model changed (switch, settings) or a run started: show it and whether it is loaded. */
  async setModel(name) {
    const model = this.state.model;
    if (model.name !== name) Object.assign(model, { name, state: 'unknown', since: 0, estimate: this.estimateFor('model:' + name) });
    await this.refresh();
  }

  modelLoading(name = this.state.model.name) {
    const model = this.state.model;
    if (model.state === 'loading' && model.name === name) return;
    Object.assign(model, { name, state: 'loading', since: this.now(), estimate: this.estimateFor('model:' + name) });
    if (this.state.gpu.state === 'unloaded') this.state.gpu = { state: 'reloading' };
    this.emit();
  }

  modelReady(name = this.state.model.name) {
    const model = this.state.model;
    if (model.state === 'loading' && model.since) this.learn('model:' + name, (this.now() - model.since) / 1000);
    Object.assign(model, { name, state: 'ready', since: this.now() });
    if (this.state.gpu.state !== 'idle') this.state.gpu = { state: 'idle' };
    this.emit();
  }

  /** A rejected, failed or cancelled load must clear the renderer's elapsed timer immediately. */
  modelLoadFailed(name = this.state.model.name) {
    const model = this.state.model;
    if (model.name !== name || model.state !== 'loading') return;
    Object.assign(model, { state: 'idle', since: 0 });
    if (this.state.gpu.state === 'reloading') this.state.gpu = { state: 'idle' };
    this.emit();
  }

  /** Gemma was unloaded so ComfyUI can use the GPU. */
  gpuHandoff() {
    this.state.gpu = { state: 'unloaded' };
    Object.assign(this.state.model, { state: 'unloaded', since: this.now() });
    this.emit();
  }

  comfyStarting() {
    Object.assign(this.state.comfy, { state: 'starting', since: this.now(), estimate: this.estimateFor('comfy'), background: true, stopAt: 0 });
    this.emit();
  }

  comfyStarted() {
    const comfy = this.state.comfy;
    if (comfy.state === 'starting' && comfy.since) this.learn('comfy', (this.now() - comfy.since) / 1000);
    Object.assign(comfy, { state: 'ready', since: this.now() });
    this.emit();
  }

  comfyProgress(info) {
    const comfy = this.state.comfy;
    if (info.stage === 'sampling') Object.assign(comfy, { state: 'rendering', step: info.value, steps: info.max });
    else if (comfy.state !== 'rendering') Object.assign(comfy, { state: 'rendering', step: 0, steps: 0, since: this.now() });
    this.emit();
  }

  comfyIdle({ background, stopAt = 0 }) {
    Object.assign(this.state.comfy, { state: 'ready', step: 0, steps: 0, background, stopAt });
    this.emit();
  }

  comfyStopped() {
    Object.assign(this.state.comfy, { state: 'off', step: 0, steps: 0, background: false, stopAt: 0, since: this.now() });
    this.emit();
  }

  /**
   * Reconcile with Ollama and ComfyUI. Never overrides an in-progress state the app itself is driving
   * (loading, starting, rendering), only settled ones.
   */
  async refresh() {
    const model = this.state.model;
    if (model.name && !['loading'].includes(model.state)) {
      const names = await Promise.resolve(this.loaded()).then(list => list.map(entry => entry.name), () => null);
      if (names) {
        const next = names.includes(model.name) ? 'ready' : model.state === 'unloaded' ? 'unloaded' : 'idle';
        if (next !== model.state) model.state = next;
      }
    }
    const comfy = this.state.comfy;
    if (!['starting', 'rendering'].includes(comfy.state)) {
      const up = await Promise.resolve(this.comfyUp()).catch(() => false);
      const next = up ? 'ready' : 'off';
      if (next !== comfy.state) {
        Object.assign(comfy, { state: next, since: this.now() });
        if (!up) Object.assign(comfy, { background: false, stopAt: 0 });
      }
    }
    // The renderer may attach after the first transition. Re-publish settled snapshots so it catches up.
    this.emit();
  }

  /** Poll every `seconds` until stop() is called. */
  start(seconds = 5) {
    this.stop();
    this.timer = setInterval(() => void this.refresh(), seconds * 1000);
    this.timer.unref?.();
    void this.refresh();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
