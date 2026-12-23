import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatModels, defaultModelRoles, modelDetails, modelOptions } from './model-picker.mjs';

test('shared image, video, voice and embedding assets never become chat choices', () => {
  const models = [{ name: 'gemma' }, { name: 'qwen', task: 'text-generation' },
    { name: 'flux', task: 'image' }, { name: 'wan', task: 'video' },
    { name: 'voice', task: 'tts' }, { name: 'embeddinggemma', task: 'text-generation' },
    { name: 'search', task: 'embedding' }];
  assert.deepEqual(chatModels(models).map(model => model.name), ['gemma', 'qwen']);
});

test('prefills empty chat roles from downloaded models, excluding embeddings', () => {
  const models = [{ name: 'embeddinggemma', size: 100 }, { name: 'large', size: 20 }, { name: 'small', size: 3 }, { name: 'qwen', size: 10 }];
  assert.deepEqual(defaultModelRoles(models), { model: 'large', fast: 'small', review: 'qwen' });
  assert.equal(defaultModelRoles([{ name: 'loaded', loaded: true }, ...models]).model, 'loaded');
  assert.deepEqual(defaultModelRoles([]), { model: '', fast: '', review: '' });
});

test('preserves saved or unsaved selections even when catalogue is empty or changed', () => {
  const draft = { model: 'saved-smart', fast: 'draft-fast', review: 'saved-review' };
  assert.deepEqual(defaultModelRoles([{ name: 'new' }], draft), draft);
  assert.deepEqual(modelOptions([], 'saved-smart'), [
    { value: '', label: 'Choose a downloaded model' },
    { value: 'saved-smart', label: 'saved-smart (saved; not listed)' }
  ]);
  assert.equal(modelOptions([{ name: 'same' }, { name: 'same' }], 'same').length, 2);
});

test('shows reported metadata without inventing missing model limits', () => {
  assert.equal(modelDetails({ name: 'unknown' }), '');
  assert.equal(modelDetails({ size: 1024 ** 3, parameterSize: '4B', quantization: 'Q4', context: 8192, loaded: true }),
    '4B · Q4 · 1.0 GB on disk · 8,192 token limit · Loaded');
});
