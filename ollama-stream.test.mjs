import { test } from 'node:test';
import assert from 'node:assert/strict';
import { repetitionStart, streamChat } from './ollama.mjs';
import { closeOpenCodeFence, runAgent } from './agent.mjs';
import MarkdownIt from 'markdown-it';

test('unfinished code blocks close without modifying complete Markdown or guessing which code is prose', () => {
  for (const fence of ['```', '````', '~~~', '~~~~']) {
    const open = 'Edit 3:\n\n' + fence + 'html\n<section>\n  <div>Features</div>';
    assert.equal(closeOpenCodeFence(open), open + '\n' + fence);
    assert.equal(closeOpenCodeFence(open + '\n' + fence), open + '\n' + fence);
    assert.equal(closeOpenCodeFence(open + '\n' + fence + '\n\nDone.'), open + '\n' + fence + '\n\nDone.');
  }
  for (const text of ['Normal chat with `inline code`.', '    ```\n    indented code', '````text\n```\n````', '```html\r\n<div>\r\n```']) {
    assert.equal(closeOpenCodeFence(text), text);
  }
  assert.equal(closeOpenCodeFence('```html'), '```html\n```');
  assert.equal(closeOpenCodeFence('```text\nline with spaces  \n\n'), '```text\nline with spaces  \n\n```');
  assert.equal(closeOpenCodeFence('```html\ntext\n```not a closer'), '```html\ntext\n```not a closer\n```');
});

test('the repetition notice renders as chat prose after unfinished HTML, including length continuations', async () => {
  const markdown = new MarkdownIt();
  for (const continued of [false, true]) {
    let turn = 0;
    const answer = await runAgent({ task: 'Edit the page', settings: { maxSteps: 10 }, infer: async () => {
      turn++;
      if (continued && turn === 1) return { content: 'Edit 3:\n\n```html\n<section>\n', doneReason: 'length' };
      return { content: continued ? '<div>Features</div>' : 'Edit 3:\n\n```html\n<section>\n<div>Features</div>', doneReason: 'repetition' };
    } });
    const tokens = markdown.parse(answer, {});
    assert.match(tokens.find(token => token.type === 'fence').content, /<div>Features<\/div>/);
    assert.doesNotMatch(tokens.find(token => token.type === 'fence').content, /I stopped because/);
    assert.ok(tokens.some(token => token.type === 'inline' && token.content.startsWith('I stopped because')));
  }
});

// The reply that looped in a real run: planning out loud, then one sentence pair over and over.
const looped = `I'll check if it's there first.
I'll check the project folder.
Actually, I'll call \`mcp_office_list_reviews\` and \`workspace_list\`.
I'll call them now.
Actually, I'll call \`mcp_office_list_reviews\` and \`workspace_list\`.
I'll call them now.
Actually, I'll call \`mcp_office_list_reviews\` and \`workspace_list\`.
I'll call them now.
Actually, I'll call \`mcp_office_list_reviews\` and \`workspace_list\`.
I'll call them now.
Actually, I'll call \`mcp_office_list_reviews\` and \`workspace_list\`.
I'll call them now.`;

const repeatedReport = "Actually, I'll just provide the final answer.\n" +
  'I have added the Nebula tab and its information to the site.\n\n' +
  '**Changes:**\n' +
  '- Navigation: Added Nebula to both the fallback and JavaScript tab lists for the main website.\n' +
  '- Landing page: Added a new section with a hero header, branding, and a list of the six core features.\n' +
  '- Layout: Used the standard hero and section classes to keep the page consistent with the rest of the site.\n\n' +
  'I verified the navigation and the new section. The task is complete.\n\n' +
  "(Wait, I still haven't actually called the tool to write it. I'll do that now.)\n\n";

test('detects long repeated reports before five copies and does not flag shared headings or code scaffolding', () => {
  const text = 'Here is the result.\n\n' + repeatedReport.repeat(2);
  const start = repetitionStart(text);
  assert.ok(start >= 0 && start < text.length / 2);
  assert.equal(repetitionStart(repeatedReport), -1);
  assert.equal(repetitionStart('```html\n' + '<section class="hero">\n  <div class="container">\n    <h1>Your Local AI Workspace</h1>\n  </div>\n</section>\n'.repeat(2) + '```'), -1);
  assert.equal(repetitionStart(Array.from({ length: 30 }, (_, index) =>
    `Section ${index}: Overview\nThis section describes unique result ${index} and its successful verification.\n`).join('\n')), -1);
});

test('streaming stops long report loops in content and thinking without waiting for the token limit', async t => {
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  for (const channel of ['content', 'thinking']) {
    let sent = 0;
    let aborted = false;
    globalThis.fetch = async (_url, options) => {
      if (String(_url).endsWith('/api/ps')) return new Response('{"models":[]}');   // Nebula's ownership check
      options.signal.addEventListener('abort', () => { aborted = true; });
      return new Response(new ReadableStream({ pull(controller) {
        if (options.signal.aborted || sent >= 20) { controller.close(); return; }
        sent++;
        controller.enqueue(new TextEncoder().encode(JSON.stringify({ message: { [channel]: repeatedReport }, done: false }) + '\n'));
      } }));
    };
    const reply = await streamChat({ messages: [], settings: { model: 'x', numCtx: 65536, think: true } });
    assert.equal(reply.doneReason, 'repetition');
    assert.equal(aborted, true);
    assert.ok(sent <= 4, 'must stop within the first few copies');
  }
});

test('finds where a reply starts repeating itself, and leaves normal replies alone', () => {
  const start = repetitionStart(looped);
  assert.ok(start > 0);
  assert.equal(looped.slice(0, start).trim(), "I'll check if it's there first.\nI'll check the project folder.");
  const normal = Array.from({ length: 30 }, (_, index) => `Step ${index + 1}: wrote file number ${index + 1} and checked it.`).join('\n') +
    '\n\nAll tests pass.\nAll tests pass.\nDone.';
  assert.equal(repetitionStart(normal), -1, 'different sentences, and a sentence said twice, are fine');
  assert.equal(repetitionStart('ok. ok. ok. ok. ok. ok.'), -1, 'short words do not count');
});

/** A fake Ollama that streams the same two sentences until it is stopped. */
function loopingOllama(t) {
  const real = globalThis.fetch;
  let aborted = false;
  globalThis.fetch = async (url, init) => {
    init.signal.addEventListener('abort', () => { aborted = true; });
    let sent = 0;
    const body = new ReadableStream({
      pull(controller) {
        if (init.signal.aborted || sent++ > 2000) { controller.close(); return; }
        const text = sent < 3 ? 'Let me plan this. ' : "Actually, I'll call the review list. I'll call it now.\n";
        controller.enqueue(new TextEncoder().encode(JSON.stringify({ message: { content: text }, done: false }) + '\n'));
      }
    });
    return new Response(body, { status: 200 });
  };
  t.after(() => { globalThis.fetch = real; });
  return () => aborted;
}

test('a looping reply is stopped early and cut back to before the loop', async t => {
  const aborted = loopingOllama(t);
  const reply = await streamChat({ messages: [], settings: { model: 'x', numCtx: 4096, numPredict: 8192, think: false }, signal: undefined });
  assert.equal(reply.doneReason, 'repetition');
  assert.equal(reply.content, 'Let me plan this. Let me plan this.');
  assert.ok(aborted(), 'the stream from Ollama is closed, so it stops generating');
});

test('the agent tells a looping model to act, and stops after it loops again', async () => {
  const seen = [];
  let turn = 0;
  const infer = async messages => {
    seen.push(messages.at(-1).content);
    turn++;
    return { content: 'Planning the next step.', tool_calls: [], doneReason: 'repetition', promptTokens: 10 };
  };
  const answer = await runAgent({ task: 'Do the thing.', infer, settings: { model: 'x', maxSteps: 10 } });
  assert.equal(turn, 3, 'two nudges, then it stops');
  assert.match(seen[1], /You started repeating the same sentences/);
  assert.match(String(answer?.answer ?? answer), /kept repeating myself/);
});

test('Plan-only loop recovery never asks for file edits and states that none were made', async () => {
  let turns = 0;
  const nudges = [];
  const answer = await runAgent({ task: 'Add the Nebula tab', folder: '.', planOnly: true,
    infer: async messages => {
      if (turns++) nudges.push(messages.at(-1).content);
      return { content: 'Planning the section.', doneReason: 'repetition' };
    } });
  assert.equal(turns, 3);
  assert.ok(nudges.every(text => /Plan only is read-only/.test(text)));
  assert.match(answer, /no file edits were made in this run/);
});
