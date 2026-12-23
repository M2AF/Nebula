import { EventEmitter, once } from 'node:events';

export class VmHandoff {
  #events = new EventEmitter();
  #phase = 'agent';
  #generation = 0;
  #pending = new Set();
  #input = null;
  #onChange;

  constructor(onChange = () => {}) { this.#onChange = onChange; }
  get phase() { return this.#phase; }
  get generation() { return this.#generation; }

  #change(phase) {
    this.#phase = phase;
    this.#onChange(phase);
    this.#events.emit('change');
  }

  async take() {
    if (this.#phase === 'manual') return;
    if (this.#phase !== 'agent') throw new Error('The VM is already switching control.');
    this.#generation++;
    this.#change('taking');
    await Promise.allSettled([...this.#pending]);
    this.#change('manual');
  }

  async giveBack() {
    if (this.#phase === 'agent') return;
    if (this.#phase !== 'manual') throw new Error('The VM is already switching control.');
    this.#change('returning');
    if (this.#input) await this.#input.catch(() => {});
    this.#change('agent');
  }

  async ready(signal) {
    while (this.#phase !== 'agent') await once(this.#events, 'change', { signal });
    signal?.throwIfAborted();
    return this.#generation;
  }

  async agent(signal, run) {
    // Check ownership and register the request synchronously after any wait.
    while (this.#phase !== 'agent') await this.ready(signal);
    signal?.throwIfAborted();
    const running = Promise.resolve(run(this.#generation));
    this.#pending.add(running);
    try { return await running; }
    finally { this.#pending.delete(running); }
  }

  async manual(run) {
    if (this.#phase !== 'manual') throw new Error('Take control of the VM before sending input.');
    if (this.#input) throw new Error('The VM is still processing your last input.');
    this.#input = Promise.resolve(run());
    try { return await this.#input; }
    finally { this.#input = null; }
  }
}
