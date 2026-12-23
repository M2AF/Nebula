// Seeds a throwaway long-term memory for an eval task and recalls from it the way the desktop app does
// (desktop.mjs: longTerm.search(query, { limit: 6, minScore: embeddingProfile.recall, folder, model })).
// Each seeded memory says whether the task needs it ('needed') or it is unrelated ('noise'), and which topic it
// belongs to, so recall quality can be measured separately from whether the model then used it well.
// Keep the store behind this helper: a topic-routed store can replace MemoryStore here without touching tasks.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryStore } from '../memory.mjs';
import { embeddingProfile } from '../embeddings.mjs';

export async function prepareMemory(task, { folder, model = '' }) {
  if (!task.memories?.length) return null;
  const directory = await mkdtemp(join(tmpdir(), 'gemma-eval-memory-'));
  const store = new MemoryStore(join(directory, 'memory.json'));
  const roles = new Map();
  for (const memory of task.memories) {
    const { id } = await store.add(memory.text, { kind: memory.kind || 'fact', source: 'eval', folder: memory.scope === 'project' ? folder : '' });
    roles.set(id, memory);
  }
  const recalled = await store.search(task.prompt, { limit: 6, minScore: embeddingProfile.recall, folder, model }).catch(() => []);
  const tools = store.agentTools('eval', folder, model);
  const searched = [];
  // Wrap memory_search so the result can report what the agent looked up on its own.
  const wrapped = tools.map(tool => tool.definition.function.name !== 'memory_search' ? tool : {
    ...tool, run: async (args, signal) => {
      const result = await tool.run(args, signal);
      for (const entry of result.data.results) searched.push(entry.id);
      return result;
    }
  });
  const stats = () => {
    const role = id => roles.get(id)?.role;
    const needed = task.memories.filter(memory => memory.role === 'needed').length;
    const injectedNeeded = recalled.filter(entry => role(entry.id) === 'needed').length;
    return {
      needed, injected: recalled.length, injectedNeeded, injectedNoise: recalled.filter(entry => role(entry.id) === 'noise').length,
      searchedNeeded: new Set(searched.filter(id => role(id) === 'needed')).size, searches: searched.length ? new Set(searched).size : 0
    };
  };
  return {
    recalled, tools: wrapped, stats,
    cleanup: () => rm(directory, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
  };
}
