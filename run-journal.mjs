// Durable run journal for Nebula: persists active agent run state atomically at every tool boundary
// so interrupted tasks (crash, restart, power loss) can be detected and resumed on the same worktree.
import { mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

// save() writes <run>.json.<8 hex>.tmp and renames it; one older than a minute belongs to no write in progress.
const STALE_TEMP = /\.json\.[0-9a-f]{8}\.tmp$/;
const TEMP_GRACE_MS = 60_000;

export const INTERRUPTED_STATUSES = new Set(['running', 'awaiting_approval', 'paused']);

export class RunJournal {
  constructor(dir) {
    this.dir = dir;
    this.writing = Promise.resolve();
  }

  _file(runId) {
    const safe = String(runId || '').replace(/[^a-zA-Z0-9._-]/g, '_');
    if (!safe) throw new Error('Invalid runId');
    return join(this.dir, safe + '.json');
  }

  /** Atomically write a journal checkpoint (`.tmp` + `rename`). */
  save(record) {
    const runId = record.runId || randomUUID();
    const payload = {
      runId,
      evidence: record.evidence || null, options: record.options || {}, task: record.task || '',
      pendingTools: record.pendingTools || [], queueId: record.queueId || null,
      intent: record.intent || null,
      readBatch: record.readBatch || null,
      chatId: record.chatId || '',
      folder: record.folder || '',
      worktreePath: record.worktreePath || null,
      branch: record.branch || null,
      status: record.status || 'running',
      step: Number(record.step) || 0,
      todos: Array.isArray(record.todos) ? record.todos : [],
      messages: Array.isArray(record.messages) ? record.messages : [],
      pendingApproval: record.pendingApproval || null,
      metrics: record.metrics || null,
      // A finished run's telemetry row that could not be written yet (see agent-session.mjs).
      terminal: record.terminal || null,
      updatedAt: new Date().toISOString()
    };
    this.writing = this.writing.catch(() => {}).then(async () => {
      await mkdir(this.dir, { recursive: true });
      const target = this._file(runId);
      const tmp = target + '.' + randomUUID().slice(0, 8) + '.tmp';
      try {
        const file = await open(tmp, 'wx');
        try {
          await file.writeFile(JSON.stringify(payload, null, 2), 'utf8');
          await file.sync();
        } finally { await file.close(); }
        await rename(tmp, target);
      } catch (error) {
        await rm(tmp, { force: true }).catch(() => {});
        throw error;
      }
      return payload;
    });
    return this.writing;
  }

  async load(runId) {
    try {
      return JSON.parse(await readFile(this._file(runId), 'utf8'));
    } catch {
      return null;
    }
  }

  async markFinished(runId, status = 'completed') {
    const existing = await this.load(runId);
    if (!existing) return null;
    return this.save({ ...existing, status, pendingApproval: null });
  }

  async remove(runId) {
    await rm(this._file(runId), { force: true }).catch(() => {});
  }

  /** Return every journal record, newest first. */
  async list() {
    const files = await readdir(this.dir).catch(() => []);
    const found = [];
    for (const name of files) {
      // A save interrupted before its rename leaves a temporary file that nothing else reads or removes.
      if (STALE_TEMP.test(name)) {
        const age = await stat(join(this.dir, name)).then(info => Date.now() - info.mtimeMs, () => 0);
        if (age > TEMP_GRACE_MS) await rm(join(this.dir, name), { force: true }).catch(() => {});
        continue;
      }
      if (!name.endsWith('.json')) continue;
      try {
        const data = JSON.parse(await readFile(join(this.dir, name), 'utf8'));
        if (data?.runId) found.push(data);
      } catch { /* ignore corrupt file */ }
    }
    return found.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  }

  /** Return all interrupted (resumable) runs, newest first. */
  async listInterrupted() {
    return (await this.list()).filter(data => INTERRUPTED_STATUSES.has(data.status));
  }
}
