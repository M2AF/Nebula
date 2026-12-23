// Agent Office's live updates, followed from the app: the office streams its whole state (server-sent events on
// /api/events) every time something changes. The app uses it to post finished delegated work at once, to show what
// needs the user on the Agent Office button, and to bring the office's approval requests into the chat. While the
// office is not running it checks again every few seconds, and it reconnects by itself after a restart.
import { officeIsUp, officeOrigin } from './agent-office.mjs';

/** Split server-sent event text into complete `data:` payloads and the unfinished rest. */
export function parseSse(buffer) {
  const frames = String(buffer).replace(/\r\n/g, '\n').split('\n\n');
  const rest = frames.pop();
  const events = [];
  for (const frame of frames) {
    const data = frame.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).replace(/^ /, '')).join('\n');
    if (data) events.push(data);
  }
  return { events, rest };
}

/**
 * Pending approvals and questions: the office's own list, or, from an office without it, the ones attached to the
 * agents on the floor. One entry per id.
 */
export function pendingApprovals(snapshot) {
  const found = new Map();
  for (const entry of snapshot?.approvals ?? []) if (entry?.id) found.set(entry.id, entry);
  for (const agent of snapshot?.agents ?? []) if (agent?.approval?.id && !found.has(agent.approval.id)) found.set(agent.approval.id, agent.approval);
  return [...found.values()];
}

const short = (text, max = 90) => { const value = String(text ?? '').replace(/\s+/g, ' ').trim(); return value.length > max ? value.slice(0, max - 1) + '…' : value; };

/**
 * What in the office waits for the user: approvals and questions, change sets ready to review (nobody still working
 * on them), facts to approve, and plan steps marked as needing them. { count, items: [{ kind, text }] }.
 */
export function needsYou(snapshot) {
  const items = [];
  for (const approval of pendingApprovals(snapshot)) {
    const agent = (snapshot.agents ?? []).find(entry => entry.approval?.id === approval.id)?.name;
    items.push({ kind: approval.questions ? 'question' : 'approval', text: (agent ? agent + ': ' : '') + (approval.questions ? 'has a question' : 'wants to run ' + short(approval.tool + ' ' + (approval.detail ?? ''), 70)) });
  }
  for (const review of snapshot?.reviews ?? []) {
    if (review.status === 'open' && !review.busy) items.push({ kind: 'review', text: 'Ready to review: ' + short(review.title) });
  }
  for (const fact of snapshot?.memoryQueue ?? []) items.push({ kind: 'memory', text: 'Memory fact to approve: ' + short(fact.fact ?? fact.text ?? '') });
  for (const run of snapshot?.runs ?? []) {
    for (const step of run.steps ?? []) if (step.needsUser) items.push({ kind: 'step', text: 'Plan step needs you: ' + short(step.title) });
  }
  return { count: items.length, items };
}

/**
 * Follows the office's stream. onSnapshot(state) gets each full state. fetchImpl, isUp and sleep are replaceable
 * for tests. start() returns at once; stop() ends it.
 */
export class OfficeEvents {
  constructor({ onSnapshot, fetchImpl = fetch, isUp = () => officeIsUp(), retryMs = 5000, sleep = ms => new Promise(done => setTimeout(done, ms)) }) {
    Object.assign(this, { onSnapshot, fetchImpl, isUp, retryMs, sleep });
    this.running = false;
    this.connected = false;
  }

  start() {
    if (this.running) return;
    this.running = true;
    void this.loop();
  }

  stop() {
    this.running = false;
    this.controller?.abort();
  }

  async loop() {
    while (this.running) {
      try {
        if (await this.isUp()) await this.follow();
      } catch { /* the office went away; try again below */ }
      this.connected = false;
      if (this.running) await this.sleep(this.retryMs);
    }
  }

  async follow() {
    this.controller = new AbortController();
    const response = await this.fetchImpl(officeOrigin + '/api/events', { headers: { origin: officeOrigin, accept: 'text/event-stream' }, signal: this.controller.signal });
    if (!response.ok || !response.body) return;
    this.connected = true;
    const decoder = new TextDecoder();
    let buffer = '';
    for await (const chunk of response.body) {
      if (!this.running) return;
      buffer += decoder.decode(chunk, { stream: true });
      const { events, rest } = parseSse(buffer);
      buffer = rest;
      for (const data of events) {
        let snapshot;
        try { snapshot = JSON.parse(data); } catch { continue; }
        try { await this.onSnapshot?.(snapshot); } catch (error) { console.error('Office update:', error.message); }
      }
    }
  }
}
