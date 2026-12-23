import test from 'node:test';
import assert from 'node:assert/strict';
import { markdownToSpeakableText } from './tts-catalog.mjs';
import { createSpeechPlayer } from './voice.mjs';

test('markdownToSpeakableText cleans Markdown syntax while preserving story flow and pauses', () => {
  const md = [
    '---',
    'title: Starlight Valley',
    'author: Ada',
    '---',
    '',
    '# Chapter One',
    '',
    'The wind swept softly across',
    'the **silver** hills of *Aethelgard*.',
    '',
    '> [!NOTE]',
    '> "Hold on," she whispered — checking [the map](https://example.com/map).',
    '',
    '![Hidden illustration](https://example.com/pic.png)',
    '',
    '```js',
    'console.log("ignore code");',
    '```',
    '',
    '- Pack the `lantern`',
    '- [x] Check `my_var_name` carefully',
    '',
    '| Name | Role |',
    '| --- | --- |',
    '| Mira | Scout |',
    '',
    '---',
    '',
    'They stepped into the mist.'
  ].join('\n');

  const out = markdownToSpeakableText(md);
  assert.ok(!out.includes('title: Starlight Valley'), 'strips YAML frontmatter');
  assert.ok(!out.includes('#'), 'strips heading hashes');
  assert.ok(!out.includes('**'), 'strips bold markers');
  assert.ok(!out.includes('https://'), 'strips link and image URLs');
  assert.ok(!out.includes('Hidden illustration'), 'omits image syntax');
  assert.ok(!out.includes('[!NOTE]'), 'strips GitHub callout tags');
  assert.ok(!out.includes('console.log'), 'replaces fenced code blocks');
  assert.ok(out.includes('Chapter One.'), 'adds pause after heading');
  assert.ok(out.includes('The wind swept softly across the silver hills of Aethelgard.'), 'joins soft-wrapped story lines smoothly');
  assert.ok(out.includes('"Hold on," she whispered — checking the map.'), 'preserves dialogue and link labels');
  assert.ok(out.includes('(code block).'), 'speaks concise note for fenced code blocks');
  assert.ok(out.includes('my_var_name'), 'preserves snake_case identifiers');
  assert.ok(out.includes('Mira, Scout.'), 'reads table rows naturally');
  assert.ok(out.endsWith('They stepped into the mist.'));
});

test('markdownToSpeakableText returns empty string for blank or syntax-only input', () => {
  assert.equal(markdownToSpeakableText(''), '');
  assert.equal(markdownToSpeakableText('   \n---\n   '), '');
  assert.equal(markdownToSpeakableText('![only image](https://example.com/a.png)'), '');
});

test('createSpeechPlayer supports Kokoro streaming, prefetch, pause/resume, next/prev, live voice change, and stop', async () => {
  const prevAudio = globalThis.AudioContext;
  const createdContexts = [];
  const activeSources = [];

  class FakeAudioContext {
    constructor() {
      this.state = 'running';
      this.destination = {};
      createdContexts.push(this);
    }
    async decodeAudioData(buf) { return { byteLength: buf.byteLength }; }
    async suspend() { this.state = 'suspended'; }
    async resume() { this.state = 'running'; }
    async close() { this.state = 'closed'; }
    createBufferSource() {
      const src = {
        buffer: null,
        onended: null,
        stopped: false,
        connect() {},
        start() { activeSources.push(this); },
        stop() { this.stopped = true; },
        finish() { this.onended?.(); }
      };
      return src;
    }
  }
  globalThis.AudioContext = FakeAudioContext;

  try {
    const calls = [];
    const states = [];
    const wavBase64 = Buffer.from('RIFFfake').toString('base64');
    const synthesize = async payload => {
      calls.push(payload);
      return { wavBase64 };
    };

    const story = 'First sentence of the story. ' + 'Second passage with enough text to become its own chunk in the player. '.repeat(3) + 'Third final sentence!';
    const player = createSpeechPlayer({
      text: story,
      engine: 'kokoro',
      synthesize,
      voice: 'af_heart',
      speed: 1,
      dtype: 'fp32',
      allowFallback: false,
      onState: s => states.push({ ...s })
    });

    assert.ok(player.getState().total >= 2, 'splits long story into multiple chunks');
    player.play();
    await new Promise(r => setTimeout(r, 30));

    assert.equal(player.getState().status, 'playing');
    assert.equal(player.getState().index, 0);
    // Chunk 0 played and chunk 1 prefetched!
    assert.equal(calls.length, 2, 'prefetches next chunk while playing chunk 0');
    assert.equal(calls[0].voice, 'af_heart');

    // Pause & resume via AudioContext.suspend / resume
    player.pause();
    assert.equal(player.getState().status, 'paused');
    assert.equal(createdContexts[0].state, 'suspended');
    player.resume();
    assert.equal(player.getState().status, 'playing');
    assert.equal(createdContexts[0].state, 'running');

    // Live voice + speed switch restarts current chunk with new voice/speed
    player.updateOptions({ voice: 'af_nicole', speed: 1.25 });
    await new Promise(r => setTimeout(r, 30));
    assert.equal(player.getState().index, 0);
    assert.equal(calls.at(-2).voice, 'af_nicole');
    assert.equal(calls.at(-2).speed, 1.25);

    // Jump to next passage, then back to previous
    player.next();
    await new Promise(r => setTimeout(r, 30));
    assert.equal(player.getState().index, 1);

    player.prev();
    await new Promise(r => setTimeout(r, 30));
    assert.equal(player.getState().index, 0);

    // Stop cleanly closes AudioContext
    player.stop();
    assert.equal(player.getState().status, 'stopped');
    assert.equal(createdContexts[0].state, 'closed');
  } finally {
    globalThis.AudioContext = prevAudio;
  }
});

test('createSpeechPlayer surfaces synthesis error when allowFallback is false', async () => {
  const states = [];
  const player = createSpeechPlayer({
    text: 'Once upon a time.',
    engine: 'kokoro',
    synthesize: async () => { throw new Error('Kokoro-82M is not installed yet.'); },
    allowFallback: false,
    onState: s => states.push({ ...s })
  });
  player.play();
  await new Promise(r => setTimeout(r, 30));
  assert.equal(player.getState().status, 'error');
  assert.match(player.getState().error, /not installed/i);
});
