// Persistent sequential overnight task queue for Nebula with ResourceScheduler integration,
// opt-in Best-of-N compute budgeting, and strict remote/phone security boundaries.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export function targetsChatWorkspace(item, chat) {
  if (item.chatId !== chat.id || item.source !== 'desktop') return false;
  const folder = chat.folder || '';
  if (item.folder === folder) return true;
  // An unbound desktop job may follow a folder created by a queued job in
  // this chat. Picking a folder manually clears that relationship.
  return item.folder === '' && folder === chat.queueWorkspaceFolder;
}

export class TaskQueue {
  constructor(dir, { scheduler = null, onUpdate = null } = {}) {
    this.dir = dir;
    this.file = join(dir, 'queue.json');
    this.scheduler = scheduler;
    this.onUpdate = onUpdate;
    this.items = [];
    this.running = false;
    this.paused = false;
    this.currentAbort = null;
    this.writing = Promise.resolve();
  }

  async load() {
    try {
      const parsed = JSON.parse(await readFile(this.file, 'utf8'));
      this.items = Array.isArray(parsed) ? parsed : [];
      // Never replay a potentially committed external action after a restart.
      for (const item of this.items) {
        if (item.status === 'running') item.status = 'interrupted';
      }
    } catch {
      this.items = [];
    }
    return this.items;
  }

  _persist() {
    const snapshot = JSON.stringify(this.items, null, 2);
    this.writing = this.writing.catch(() => {}).then(async () => {
      await mkdir(this.dir, { recursive: true });
      const tmp = this.file + '.' + randomUUID().slice(0, 8) + '.tmp';
      await writeFile(tmp, snapshot, 'utf8');
      await rename(tmp, this.file);
    });
    return this.writing;
  }

  /**
   * Add a task to the queue. Enforces strict security boundaries for remote/phone submissions:
   * remote tasks MUST target a trusted folder, run in an isolated worktree, and NEVER auto-apply.
   */
  async enqueue({
    task, chatId = '', adaptive = false,
    folder = '',
    bestOfN = 1,
    maxMinutes = 30,
    verifyCommand = '',
    source = 'desktop',
    trustedFolder = true,
    useWorktree = true,
    autoApply = false
  } = {}) {
    const prompt = String(task || '').trim();
    if (!prompt) throw new Error('Task prompt is required.');
    const isRemote = source === 'phone' || source === 'remote';
    if (isRemote) {
      if (!folder || !trustedFolder) throw new Error('Remote queued tasks are restricted to trusted folders.');
      if (!useWorktree) throw new Error('Remote queued tasks must run inside an isolated git worktree.');
      if (autoApply) throw new Error('Remote queued tasks cannot auto-apply changes to the main workspace.');
    }

    const item = {
      id: randomUUID(),
      task: prompt, chatId, adaptive,
      folder,
      bestOfN: Math.max(1, Math.min(5, Math.floor(Number(bestOfN) || 1))),
      maxMinutes: Math.max(1, Math.min(240, Math.floor(Number(maxMinutes) || 30))),
      verifyCommand: String(verifyCommand || '').trim(),
      source,
      useWorktree: Boolean(useWorktree),
      autoApply: isRemote ? false : Boolean(autoApply),
      status: 'queued',
      createdAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: null,
      result: null,
      error: null
    };
    this.items.push(item);
    await this._persist();
    this.onUpdate?.(this.list());
    return item;
  }

  list() {
    return this.items.map(item => ({ ...item }));
  }

  get(id) {
    return this.items.find(item => item.id === id) || null;
  }

  async forgetChat(chatId) {
    this.items = this.items.filter(item => item.chatId !== chatId);
    await this._persist();
  }

  async resolveInterrupted(id, chatId, result) {
    const item = this.get(id);
    if (!item || item.chatId !== chatId || item.status !== 'interrupted') return false;
    item.status = result.outcome;
    item.result = result;
    item.finishedAt = new Date().toISOString();
    await this._persist();
    this.onUpdate?.(this.list());
    return true;
  }

  async clearFinished(chatId) {
    this.items = this.items.filter(item => item.chatId !== chatId ||
      ['queued','running','interrupted'].includes(item.status));
    await this._persist();
    this.onUpdate?.(this.list());
  }

  async cancel(id) {
    const item = this.get(id);
    if (!item) return false;
    if (item.status === 'running' && this.currentAbort) {
      item.status = 'cancelled';
      this.currentAbort.abort();
      await this._persist();
      this.onUpdate?.(this.list());
      return true;
    }
    if (item.status === 'queued') {
      item.status = 'cancelled';
      item.finishedAt = new Date().toISOString();
      await this._persist();
      this.onUpdate?.(this.list());
      return true;
    }
    return false;
  }

  pause() {
    this.paused = true;
  }

  /** Drain queued items sequentially, acquiring a GPU lease from `scheduler` when configured. */
  async drain(execute, matches = () => true) {
    if (this.running) return;
    this.running = true;
    this.paused = false;
    try {
      while (!this.paused) {
        const next = this.items.find(item => item.status === 'queued' && matches(item));
        if (!next) break;
        next.status = 'running';
        next.startedAt = new Date().toISOString();
        await this._persist();
        this.onUpdate?.(this.list());

        const ac = new AbortController();
        this.currentAbort = ac;
        const timer = setTimeout(() => ac.abort(), next.maxMinutes * 60 * 1000);
        try {
          const runWork = () => execute(next, { signal: ac.signal });
          const result = this.scheduler
            ? await this.scheduler.withLease('gpu', { ownerId: 'task-queue:' + next.id, priority: 0, signal: ac.signal }, runWork)
            : await runWork();
          if (next.status !== 'cancelled') {
            next.status = ac.signal.aborted ? 'timed_out' : result?.outcome || 'completed';
            next.result = result ?? null;
          }
        } catch (error) {
          if (next.status !== 'cancelled') {
            next.status = ac.signal.aborted ? 'timed_out' : 'failed';
            next.error = String(error?.message || error).slice(0, 500);
          }
        } finally {
          clearTimeout(timer);
          this.currentAbort = null;
          next.finishedAt = new Date().toISOString();
          await this._persist();
          this.onUpdate?.(this.list());
        }
      }
    } finally {
      this.running = false;
    }
  }
}
