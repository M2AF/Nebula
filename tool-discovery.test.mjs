import test from 'node:test';
import assert from 'node:assert/strict';
import { runAgent } from './agent.mjs';
import { photoshootAgentTools } from './photoshoot-agent-tools.mjs';
import { normalizeSettings } from './ollama.mjs';

function makePhotoshootTools({ planOnly = false } = {}) {
  return photoshootAgentTools({
    editor: async (op, args) => ({ ok: true, op, args }),
    host: {
      readImage: async path => ({ path, bytes: Buffer.alloc(16) }),
      saveCopy: async ({ name }) => ({ path: name + '.png', bytes: 128 })
    },
    folder: 'C:/tmp/nebula-tool-discovery-mock',
    filesRoot: 'C:/tmp/nebula-tool-discovery-files',
    planOnly,
    ask: async () => true,
    listImages: async () => ['input.png']
  });
}

function settings8K() {
  return normalizeSettings({
    numCtx: 8192,
    think: false,
    temperature: 0,
    maxSteps: 10
  });
}

async function runSearchProbe({ task, query, targetTool, extraTools, planOnly = false, approve }) {
  const searchTurns = [];
  const exposedByTurn = [];
  let targetCalled = false;

  const infer = async (messages, tools) => {
    const names = tools.map(t => t.function.name);
    exposedByTurn.push(names);
    const toolMsgs = messages.filter(m => m.role === 'tool');
    const lastTool = toolMsgs.at(-1);
    if (lastTool?.tool_name === 'tool_search') {
      try {
        const parsed = JSON.parse(lastTool.content);
        searchTurns.push({
          enabled: (parsed.enabled || []).map(e => e.name),
          note: parsed.note || ''
        });
      } catch {
        searchTurns.push({ enabled: [], raw: lastTool.content });
      }
    }

    if (targetTool && names.includes(targetTool) && !targetCalled) {
      targetCalled = true;
      return {
        content: '',
        thinking: '',
        tool_calls: [{ function: { name: targetTool, arguments: targetTool === 'photo_canvas' ? { action: 'resize', width: 640, height: 360 } : targetTool === 'photo_pick_color' ? { x: 10, y: 10 } : targetTool === 'custom_write_note' ? { text: 'hi' } : {} } }]
      };
    }

    if (targetCalled) {
      return { content: 'Completed ' + targetTool + '.', thinking: '', tool_calls: [] };
    }

    if (names.includes('tool_search') && searchTurns.length < 4) {
      return {
        content: '',
        thinking: '',
        tool_calls: [{ function: { name: 'tool_search', arguments: { query } } }]
      };
    }

    return { content: 'Could not discover ' + targetTool + '.', thinking: '', tool_calls: [] };
  };

  const answer = await runAgent({
    task,
    settings: settings8K(),
    planOnly,
    extraTools,
    infer,
    approve,
    record: () => {}
  });

  return { answer, searchTurns, exposedByTurn, targetCalled };
}

test('8K exact-name tool_search ("photo canvas" and "photo_canvas") enables photo_canvas in 1 turn', async () => {
  for (const query of ['photo canvas', 'photo_canvas']) {
    const result = await runSearchProbe({
      task: 'Help me with a general question first.',
      query,
      targetTool: 'photo_canvas',
      extraTools: makePhotoshootTools()
    });

    assert.equal(result.targetCalled, true, `expected photo_canvas to be called for query "${query}"`);
    assert.equal(
      result.searchTurns.length,
      1,
      `expected 1 tool_search turn for "${query}", got ${result.searchTurns.length}: ${JSON.stringify(result.searchTurns)}`
    );
    assert.equal(result.searchTurns[0].enabled[0], 'photo_canvas', `expected photo_canvas ranked first for "${query}"`);
    assert.ok(result.searchTurns[0].enabled.length <= 2, '8K tool_search limit of 2 tools per turn is preserved');
  }
});

test('8K ambiguous capability queries rank name+description matches accurately within 8K budget', async () => {
  const resize = await runSearchProbe({
    task: 'Help me with a general question first.',
    query: 'resize canvas',
    targetTool: 'photo_canvas',
    extraTools: makePhotoshootTools()
  });
  assert.equal(resize.targetCalled, true);
  assert.equal(resize.searchTurns.length, 1, 'ambiguous "resize canvas" finds photo_canvas in 1 turn');
  assert.equal(resize.searchTurns[0].enabled[0], 'photo_canvas');
  assert.ok(resize.searchTurns[0].enabled.length <= 2);

  const brush = await runSearchProbe({
    task: 'Help me with a general question first.',
    query: 'paint brush',
    targetTool: 'photo_paint',
    extraTools: makePhotoshootTools()
  });
  assert.equal(brush.targetCalled, true);
  assert.equal(brush.searchTurns.length, 1, 'ambiguous "paint brush" finds photo_paint in 1 turn');
  assert.equal(brush.searchTurns[0].enabled[0], 'photo_paint');
});

test('8K Plan mode keeps edit tools undiscoverable while read-only exact-name search works in 1 turn', async () => {
  // Edit tools must not exist in Plan mode even when searched by exact name.
  const blockedEdit = await runSearchProbe({
    task: 'Inspect the open design in plan mode.',
    query: 'photo_canvas',
    targetTool: 'photo_canvas',
    extraTools: makePhotoshootTools({ planOnly: true }),
    planOnly: true
  });
  assert.equal(blockedEdit.targetCalled, false);
  const allEnabled = blockedEdit.searchTurns.flatMap(t => t.enabled);
  assert.equal(allEnabled.includes('photo_canvas'), false, 'photo_canvas must not be discoverable in Plan mode');
  assert.equal(allEnabled.includes('photo_export'), false, 'photo_export must not be discoverable in Plan mode');

  // Read-only Photoshoot tool is still discoverable by exact name in 1 turn.
  const readOnly = await runSearchProbe({
    task: 'Inspect the open design in plan mode.',
    query: 'photo_pick_color',
    targetTool: 'photo_pick_color',
    extraTools: makePhotoshootTools({ planOnly: true }),
    planOnly: true
  });
  assert.equal(readOnly.targetCalled, true);
  assert.equal(readOnly.searchTurns.length, 1);
  assert.equal(readOnly.searchTurns[0].enabled[0], 'photo_pick_color');
});

test('8K exact-name discovered write tool still requires approval and respects denial', async () => {
  let ran = false;
  let approvalRequests = 0;
  const hiddenWriteTools = [
    ...makePhotoshootTools(),
    {
      risk: 'write',
      definition: {
        type: 'function',
        function: {
          name: 'custom_write_note',
          description: 'Write a note to disk.',
          parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false }
        }
      },
      run: async () => { ran = true; return { data: { ok: true } }; }
    }
  ];

  const result = await runSearchProbe({
    task: 'Help me with a general question first.',
    query: 'custom_write_note',
    targetTool: 'custom_write_note',
    extraTools: hiddenWriteTools,
    approve: async () => { approvalRequests++; return false; }
  });

  assert.equal(result.searchTurns.length, 1);
  assert.equal(result.searchTurns[0].enabled[0], 'custom_write_note');
  assert.equal(approvalRequests, 1, 'discovered write tool must ask for approval');
  assert.equal(ran, false, 'denied discovered write tool must not execute');
});

// Small models call a tool they know by name without searching first. Measured on the representative suite:
// gemma4:e4b called pdf_open while it was still hidden, got "unavailable" and gave up.
test('a call to a hidden tool enables and runs it; an invented name enables the closest real tools', async () => {
  const tools = makePhotoshootTools();
  const results = [];
  const turns = [
    [{ function: { name: 'photo_new', arguments: { width: 64, height: 64 } } }],
    [{ function: { name: 'photo_make_text', arguments: { text: 'hi' } } }]
  ];
  let firstTools = null;
  await runAgent({
    task: 'In Margin Photoshoot, create a 64 by 64 canvas.', settings: settings8K(), extraTools: tools,
    approve: async () => true,
    record: event => { if (event.type === 'tool') results.push([event.name, event.result]); },
    infer: async (messages, offered) => {
      firstTools ??= offered.map(t => t.function.name);
      return turns[messages.filter(m => m.role === 'assistant').length] ? { tool_calls: turns[messages.filter(m => m.role === 'assistant').length] } : { content: 'Done.' };
    }
  });
  assert.ok(!firstTools.includes('photo_new'), 'photo_new starts hidden: ' + firstTools.join(','));
  const created = results.find(([name]) => name === 'photo_new')?.[1];
  assert.equal(created?.ok, true, 'the hidden tool ran instead of failing as unavailable: ' + JSON.stringify(created));
  const invented = results.find(([name]) => name === 'photo_make_text')?.[1];
  assert.equal(invented?.ok, false);
  assert.match(invented.error, /Tool "photo_make_text" is unavailable in this run\. Enabled instead: [\w, ]*photo_/);
});

test('a final answer that blames a missing tool enables the hidden tools of the app in use, once', async () => {
  const tools = makePhotoshootTools();
  const offered = [], prompts = [];
  const replies = [
    { tool_calls: [{ function: { name: 'photo_state', arguments: {} } }] },
    { content: 'The tool `photo_create_design` does not exist, so I cannot create the canvas.' },
    { content: 'The tool still does not exist.' }
  ];
  const answer = await runAgent({
    task: 'In Margin Photoshoot, create a new 64 by 64 canvas.', settings: settings8K(), extraTools: tools, approve: async () => true, record: () => {},
    infer: async (messages, list) => { offered.push(list.map(t => t.function.name)); prompts.push(messages.at(-1)?.content ?? ''); return replies.shift() ?? { content: 'done' }; }
  });
  assert.ok(!offered[0].includes('photo_new'));
  assert.ok(offered[2].includes('photo_new'), 'the app\'s create tool is enabled after the claim: ' + offered[2].join(','));
  assert.match(prompts[2], /These tools exist and are now enabled: .*photo_new/);
  assert.equal(prompts.filter(text => /These tools exist and are now enabled/.test(String(text))).length, 1, 'only one recovery per run');
  assert.doesNotMatch(answer, /cannot create the canvas\.$/, 'the first claim was not taken as the answer');
});

test('a search ranks the tools of the app the task names first, and only among tools that match', async () => {
  const { appsNamedIn } = await import('./agent.mjs');
  assert.deepEqual([...appsNamedIn('In Margin Markdown, open notes.md and change the state')], ['md']);
  assert.deepEqual([...appsNamedIn('Open lease.pdf in Margin PDF')], ['pdf']);
  assert.deepEqual([...appsNamedIn('Rewrite this email')], []);
  const tool = (name, description) => ({ definition: { type: 'function', function: { name, description, parameters: { type: 'object', properties: {} } } }, risk: 'read', run: async () => ({ data: {} }) });
  const extraTools = [
    tool('word_open', 'Open a document (Word, Markdown, text) for editing.'), tool('word_command', 'Run an editing command in the open document, such as replace all.'),
    tool('md_replace', 'Replace text in an open Margin tab.'), tool('md_save', 'Save the Margin tab to its file.'),
    tool('word_insert', 'Insert a paragraph of text into the document (Word, Markdown, text).'), tool('md_insert', 'Insert a paragraph of text into an open Margin tab.'),
    tool('browser_open', 'Open a web page.'), ...Array.from({ length: 30 }, (_, i) => tool('filler_' + i, 'Unrelated capability ' + i))
  ];
  const searches = [];
  let firstOffered = null;
  const replies = [{ tool_calls: [{ function: { name: 'tool_search', arguments: { query: 'insert a paragraph of text in markdown' } } }] },
    { tool_calls: [{ function: { name: 'tool_search', arguments: { query: 'open a web page' } } }] }, { content: 'done' }];
  await runAgent({ task: 'Add a closing paragraph to the open note.', settings: settings8K(), extraTools, approve: async () => true,
    record: event => { if (event.name === 'tool_search') searches.push(event.result.enabled.map(e => e.name)); },
    infer: async (messages, offered) => { firstOffered ??= offered.map(t => t.function.name); return replies.shift() ?? { content: 'done' }; } });
  assert.ok(!firstOffered.includes('md_insert') && !firstOffered.includes('word_insert'), 'both start hidden: ' + firstOffered.join(','));
  assert.equal(searches[0][0], 'md_insert', 'Margin Markdown tools first: ' + searches[0].join(','));
  assert.ok(searches[1].includes('browser_open'), 'a browser search still finds the browser: ' + searches[1].join(','));
});

test('a program called as a tool gets the exact shell_run call, without running anything', async () => {
  const results = [];
  const replies = [{ tool_calls: [{ function: { name: 'node', arguments: { args: ['--test', 'clamp.test.mjs'] } } }] }, { content: 'done' }];
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const folder = await mkdtemp(join(tmpdir(), 'gemma-program-'));
  try {
    await runAgent({ task: 'Run the tests.', folder, writable: true, shell: true, settings: settings8K(), approve: async () => { throw Error('nothing may run'); },
      record: event => { if (event.type === 'tool') results.push([event.name, event.result]); }, infer: async () => replies.shift() ?? { content: 'done' } });
  } finally { await rm(folder, { recursive: true, force: true }); }
  const [name, result] = results[0];
  assert.equal(name, 'node');
  assert.equal(result.ok, false);
  assert.match(result.error, /"node" is a program, not a tool\. Run it with shell_run: \{"command": "node --test clamp\.test\.mjs"\}/);
});
