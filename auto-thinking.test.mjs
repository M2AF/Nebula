// Auto thinking: brief thinking only for a short, self-contained chat turn; anything that looks like a task keeps full.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { autoThinkingEffort } from './chat-context.mjs';

test('short self-contained chat turns get concise thinking', () => {
  for (const task of ['What is the capital of Australia? Answer in one sentence.', 'Rewrite this more politely: "send me the report now".',
    'Write a haiku about rain.', 'List three primary colours, comma separated, nothing else.', 'hello'])
    assert.equal(autoThinkingEffort({ task }), 'concise', task);
});

test('tasks keep full thinking', () => {
  const chat = 'Write a haiku about rain.';
  assert.equal(autoThinkingEffort({ task: chat, folder: 'C:/work' }), 'full', 'a workspace folder');
  assert.equal(autoThinkingEffort({ task: chat, images: 1 }), 'full', 'an attached image');
  assert.equal(autoThinkingEffort({ task: chat, attachedText: 'file text' }), 'full', 'an attached file');
  assert.equal(autoThinkingEffort({ task: chat, skills: 1 }), 'full', 'a matched skill');
  assert.equal(autoThinkingEffort({ task: chat, forced: true }), 'full', 'a chosen skill');
  assert.equal(autoThinkingEffort({ task: chat, imageMode: true }), 'full', 'image mode');
  assert.equal(autoThinkingEffort({ task: 'x'.repeat(401) }), 'full', 'a long message');
  assert.equal(autoThinkingEffort({ task: '' }), 'full');
  for (const task of ['Research the best laptops this year', 'Debug why my script crashes', 'Plan my week', 'Compare React and Vue',
    'Write a Python function that sorts a list', 'Solve 3x + 5 = 20 step by step', 'Summarize this article for me', 'Review my essay'])
    assert.equal(autoThinkingEffort({ task }), 'full', task);
});
