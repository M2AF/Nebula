// Learning from experience: run transcripts, user ratings, fine-tuning export, and skill drafting.
import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { succeeded } from './run-outcome.mjs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { redact } from './pc-files.mjs';
import { openAiMessages } from './unsloth.mjs';

const maxRuns = 2000;

/** Strip images and harness-only fields so transcripts stay small and portable. */
export function cleanMessages(messages) {
  return messages.map(({ role, content, tool_calls: calls, tool_name: toolName }) => {
    const message = { role, content: content || '' };
    if (calls?.length) message.tool_calls = calls.map(({ function: fn }) => ({ type: 'function', function: { name: fn.name, arguments: fn.arguments } }));
    if (toolName) message.tool_name = toolName;
    return message;
  });
}

export class TranscriptStore {
  constructor(directory) { this.directory = directory; }

  async save({ id = randomUUID(), chatId, folder = '', task, answer, messages, tools = [], failed = [], memoryId = null, outcome = null }) {
    await mkdir(this.directory, { recursive: true });
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error("Invalid transcript ID.");
    const record = { id, chatId, ...(folder ? { folder } : {}), task, answer, created: new Date().toISOString(), rating: null, memoryId,
      ...(outcome ? { outcome } : {}), tools: [...new Set(tools)], failures: failed.length, messages: cleanMessages(messages) };
    await this.write(record);
    await this.prune();
    return id;
  }

  async write(record) {
    const file = join(this.directory, record.id + '.json');
    await writeFile(file + '.tmp', JSON.stringify(record));
    await rename(file + '.tmp', file);
  }

  async get(id) {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error('Invalid run id.');
    return JSON.parse(await readFile(join(this.directory, id + '.json'), 'utf8'));
  }

  async rate(id, rating) {
    if (![null, 'up', 'down'].includes(rating)) throw new Error('Invalid rating.');
    const record = await this.get(id);
    record.rating = rating;
    await this.write(record);
    return record;
  }

  async listIds() {
    const files = await readdir(this.directory).catch(() => []);
    return files.filter(name => name.endsWith('.json')).map(name => name.slice(0, -5));
  }

  async list() {
    const files = await readdir(this.directory).catch(() => []);
    const records = [];
    for (const file of files.filter(name => name.endsWith('.json'))) {
      try { records.push(JSON.parse(await readFile(join(this.directory, file), 'utf8'))); } catch { /* skip partial */ }
    }
    return records.sort((a, b) => a.created.localeCompare(b.created));
  }

  async prune() {
    const files = (await readdir(this.directory).catch(() => [])).filter(name => name.endsWith('.json'));
    if (files.length <= maxRuns) return;
    const records = await this.list();
    for (const record of records.filter(entry => entry.rating !== 'up').slice(0, files.length - maxRuns)) {
      await unlink(join(this.directory, record.id + '.json')).catch(() => {});
    }
  }

  /**
   * Write chat-format JSONL for fine-tuning: one {"messages": [...]} per line.
   * Includes thumbs-up runs, plus unrated runs without tool failures when includeUnrated is set. Never thumbs-down.
   * An unrated run whose recorded outcome was not verified or a plain answer (partial, blocked) is left out.
   */
  async exportJsonl(file, { includeUnrated = true, openAiFormat = false } = {}) {
    const trusted = record => !record.outcome || succeeded(record.outcome);
    const chosen = (await this.list()).filter(record => record.rating === 'up' || (includeUnrated && record.rating === null && !record.failures && trusted(record)));
    // A safety net for training data: any key, token or password that reached a transcript is blanked out first.
    const scrub = value => typeof value === 'string' ? redact(value)
      : Array.isArray(value) ? value.map(scrub)
      : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, scrub(item)])) : value;
    // Tool call arguments can hold secrets too (a command with a token in it), so every string in them is scrubbed.
    const clean = message => ({ ...message, ...(typeof message.content === 'string' ? { content: redact(message.content) } : {}), ...(message.tool_calls ? { tool_calls: scrub(message.tool_calls) } : {}) });
    const lines = chosen.map(record => {
      const messages = [...record.messages, { role: 'assistant', content: record.answer }].map(clean);
      return JSON.stringify({ messages: openAiFormat ? openAiMessages(messages) : messages });
    });
    await writeFile(file, lines.join('\n') + (lines.length ? '\n' : ''), 'utf8');
    return { runs: chosen.length, rated: chosen.filter(record => record.rating === 'up').length };
  }
}

function slug(text) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 39).replace(/^[^a-z]+/, '') || 'learned-skill';
}

/** Summarize what the agent did, for skill drafting. */
export function runOutline(record) {
  const steps = [];
  for (const message of record.messages) {
    if (message.role === 'assistant' && message.tool_calls) {
      for (const call of message.tool_calls) steps.push('call ' + call.function.name + ' ' + JSON.stringify(call.function.arguments).slice(0, 240));
    } else if (message.role === 'tool') {
      steps.push('  -> ' + message.content.slice(0, 200).replace(/\s+/g, ' '));
    }
  }
  return steps.slice(0, 80).join('\n');
}

/** Ask the model to turn a successful run into a reusable SKILL.md draft. */
export async function draftSkill(infer, record) {
  const reply = await infer([
    { role: 'system', content: [
      'You write reusable skills for an AI agent, in SKILL.md format.',
      'Output only the file. Start with YAML frontmatter: name (lowercase-kebab-case, max 40 chars) and description (one sentence starting "Use when", naming the kind of task).',
      'Then a short Markdown body: a title, when to use it, numbered steps that generalize the approach that worked (name the tools), checks to verify success, and pitfalls seen in the run.',
      'Generalize: do not hard-code one-off values from this run unless they are always needed. Keep it under 300 words.'
    ].join('\n') },
    { role: 'user', content: 'Task: ' + record.task.slice(0, 2000) + '\n\nWhat the agent did:\n' + runOutline(record) + '\n\nFinal answer:\n' + record.answer.slice(0, 1500) }
  ], [], { silent: true });
  let text = (reply.content || '').trim().replace(/^```(?:markdown|md)?\s*\n/, '').replace(/\n```\s*$/, '').trim();
  if (!text.startsWith('---')) {
    // Models sometimes put the header in a fenced YAML block or after a preamble; lift it to the top.
    const fenced = /```ya?ml\s*\n([\s\S]*?)\n```/.exec(text);
    const dashed = /(?:^|\n)---\n([\s\S]*?)\n---(?:\n|$)/.exec(text);
    const header = [fenced, dashed].find(match => match && /^name:/m.test(match[1]) && /^description:/m.test(match[1]));
    if (header) text = '---\n' + header[1].trim() + '\n---\n\n' + (text.slice(0, header.index) + text.slice(header.index + header[0].length)).trim();
  }
  const name =/^name:\s*["']?([^"'\n]+)/m.exec(text)?.[1] || record.task;
  if (!text.startsWith('---')) text = '---\nname: ' + slug(name) + '\ndescription: Use when ' + record.task.slice(0, 120).replace(/\s+/g, ' ') + '\n---\n\n' + text;
  return { name: slug(name), content: text.slice(0, 12000) };
}
