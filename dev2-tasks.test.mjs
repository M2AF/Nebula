import test from 'node:test';
import assert from 'node:assert/strict';
import { DEV2_FAMILIES, DEV2_TASKS, dev2Digest, prepareDev2Env } from './evals/dev2-tasks.mjs';
import { REPRESENTATIVE_TASKS } from './evals/representative-suite.mjs';
import { HELDOUT2_TASKS } from './evals/representative-heldout2.mjs';
import { routeTools } from './agent-routing.mjs';
import { formatBrowserSearchResponse } from './browser-policy.mjs';
import { desktopBrowserTools } from './tools.mjs';

const findTool = (env, name) => env.extraTools.find(t => t.definition.function.name === name);

test('dev2 has 14 unique tasks across 2 families, disjoint from representative-suite and held-out v2', () => {
  assert.equal(DEV2_TASKS.length, 14);
  const ids = new Set(DEV2_TASKS.map(t => t.id));
  assert.equal(ids.size, 14);
  for (const t of DEV2_TASKS) {
    assert.equal(t.split, 'dev2');
    assert.ok(DEV2_FAMILIES.includes(t.family), 'unknown family: ' + t.family);
    assert.ok(!t.prompt.includes('nebula.local'), 'must not reuse held-out v2 domain: ' + t.id);
  }
  const existing = new Set([...REPRESENTATIVE_TASKS, ...HELDOUT2_TASKS].map(t => t.id));
  for (const id of ids) assert.ok(!existing.has(id), 'duplicate id: ' + id);
  assert.match(dev2Digest(), /^[0-9a-f]{64}$/);
});

test('all 14 dev2 environments prepare with >40 tools (exercising routeTools), fail empty GT, and clean up', async () => {
  for (const task of DEV2_TASKS) {
    const env = await prepareDev2Env(task);
    try {
      assert.ok(env.extraTools.length >= 40, `${task.id} should expose full desktop tool surface, got ${env.extraTools.length}`);
      const gt = await env.verifyGroundTruth({ answer: '' });
      assert.equal(gt.ok, false, `${task.id} should fail GT when empty`);
    } finally {
      await env.cleanup();
    }
  }
});

test('synthetic positive execution passes ground truth on web-search-open-two and two-app tasks', async () => {
  // Web search-then-open-two
  const webTask = DEV2_TASKS.find(t => t.id === 'dev2-web-battery-and-warranty');
  const wEnv = await prepareDev2Env(webTask);
  try {
    await wEnv.browser.run('browser_search', { query: 'Solstice Drone battery warranty' });
    const obs = await wEnv.browser.run('browser_observe', { visual: false });
    assert.ok(obs.data.links.some(l => l.url.includes('solstice-battery')));
    await wEnv.browser.run('browser_open', { url: 'https://docs.atlas.local/solstice-battery' });
    await wEnv.browser.run('browser_observe', { visual: false });
    await wEnv.browser.run('browser_open', { url: 'https://docs.atlas.local/solstice-warranty' });
    // Before observing second page, GT must still fail
    assert.equal((await wEnv.verifyGroundTruth({ answer: '42 minutes and 24-month warranty' })).ok, false);
    await wEnv.browser.run('browser_observe', { visual: false });
    assert.equal((await wEnv.verifyGroundTruth({ answer: '42 minutes and 24-month warranty' })).ok, true);
  } finally {
    await wEnv.cleanup();
  }

  // Two-app: PDF -> MD
  const pdfMdTask = DEV2_TASKS.find(t => t.id === 'dev2-twoapp-pdf-to-md');
  const pmEnv = await prepareDev2Env(pdfMdTask);
  try {
    const opened = await findTool(pmEnv, 'pdf_open').run({ path: 'audit.pdf' });
    const pdfId = opened?.data?.opened?.id || opened?.data?.id || opened?.id;
    const page = await findTool(pmEnv, 'pdf_read_page').run({ id: pdfId, page: 1 });
    assert.ok(JSON.stringify(page).includes('COMP-88412'));
    await findTool(pmEnv, 'md_open').run({ path: 'checklist.md' });
    await findTool(pmEnv, 'md_replace').run({ find: 'TBD_TICKET', replace: 'COMP-88412' });
    await findTool(pmEnv, 'md_save').run({});
    assert.equal((await pmEnv.verifyGroundTruth({ answer: 'Done' })).ok, true);
  } finally {
    await pmEnv.cleanup();
  }

  // Two-app: Photo -> Word
  const pwTask = DEV2_TASKS.find(t => t.id === 'dev2-twoapp-photo-to-word');
  const pwEnv = await prepareDev2Env(pwTask);
  try {
    await findTool(pwEnv, 'photo_new').run({ width: 600, height: 200, name: 'header' });
    await findTool(pwEnv, 'photo_export').run({ format: 'png', name: 'header' });
    await findTool(pwEnv, 'word_command').run({ command: 'text.insert', params: { text: 'Header Ready 600x200' } });
    await findTool(pwEnv, 'word_save').run({ name: 'header', format: 'docx' });
    assert.equal((await pwEnv.verifyGroundTruth({ answer: 'Done' })).ok, true);
  } finally {
    await pwEnv.cleanup();
  }

  // Two-app: Office -> file & file -> Office
  const ofTask = DEV2_TASKS.find(t => t.id === 'dev2-twoapp-file-to-office');
  const ofEnv = await prepareDev2Env(ofTask);
  try {
    await findTool(ofEnv, 'mcp_office_delegate_task').run({ task: 'Publish v2.14.0-rc3' });
    assert.equal((await ofEnv.verifyGroundTruth({ answer: 'Delegated' })).ok, true);
  } finally {
    await ofEnv.cleanup();
  }
});

test('routeTools includes essential tools of both apps on every dev2 two-app task and avoids spurious md_* on Margin apps', async () => {
  const required = {
    'dev2-twoapp-pdf-to-md': ['pdf_open', 'pdf_read_page', 'md_open', 'md_replace', 'md_save'],
    'dev2-twoapp-md-to-word': ['md_open', 'md_read', 'word_command', 'word_save'],
    'dev2-twoapp-photo-to-word': ['photo_new', 'photo_export', 'word_command', 'word_save'],
    'dev2-twoapp-pdf-to-word': ['pdf_open', 'pdf_read_page', 'word_command', 'word_save'],
    'dev2-twoapp-office-to-file': ['mcp_office_read_task', 'workspace_write'],
    'dev2-twoapp-file-to-office': ['workspace_read', 'mcp_office_delegate_task'],
    'dev2-twoapp-office-to-md': ['mcp_office_read_task', 'md_open', 'md_replace', 'md_save'],
    'dev2-twoapp-web-to-md': ['browser_open', 'browser_observe', 'md_open', 'md_replace', 'md_save']
  };
  for (const [id, mustHave] of Object.entries(required)) {
    const task = DEV2_TASKS.find(t => t.id === id);
    const env = await prepareDev2Env(task);
    try {
      const handlers = new Map();
      for (const d of desktopBrowserTools) handlers.set(d.function.name, { definition: d });
      for (const x of env.extraTools) handlers.set(x.definition.function.name, { definition: x.definition });
      for (const w of ['workspace_list', 'workspace_read', 'workspace_search', 'workspace_edit', 'workspace_write', 'tool_search']) {
        handlers.set(w, { definition: { function: { name: w, description: w } } });
      }
      const servers = new Map(env.extraTools.filter(x => x.server).map(x => [x.definition.function.name, x.server]));
      const kept = routeTools(task.prompt, handlers, { servers });
      for (const name of mustHave) {
        assert.ok(kept.has(name), `${id} missing ${name}; kept=[${[...kept].join(',')}]`);
      }
      if (!id.includes('-md') && !id.includes('md-')) {
        assert.ok(![...kept].some(n => n.startsWith('md_')), `${id} should not pull spurious md_* tools`);
      }
    } finally {
      await env.cleanup();
    }
  }
});

test('formatBrowserSearchResponse filters search-engine chrome, unwraps /url?q=, deduplicates, and instructs browser_open', () => {
  const res = formatBrowserSearchResponse({
    tabId: 'tab-2',
    url: 'https://www.google.com/search?q=solstice+drone',
    query: 'solstice drone',
    links: [
      { label: 'Sign in', url: 'https://accounts.google.com/ServiceLogin' },
      { label: 'Next', url: 'https://www.google.com/search?q=solstice+drone&start=10' },
      { label: 'Battery Specs', url: 'https://www.google.com/url?q=https://docs.atlas.local/battery&sa=U', snippet: '42 min' },
      { label: 'Battery Dup', url: 'https://docs.atlas.local/battery#top' },
      { label: 'Warranty', url: 'https://docs.atlas.local/warranty' }
    ]
  });
  assert.equal(res.tabId, 'tab-2');
  assert.equal(res.resultCount, 2);
  assert.deepEqual(res.results.map(r => r.url), ['https://docs.atlas.local/battery', 'https://docs.atlas.local/warranty']);
  assert.match(res.status, /browser_open/);

  const empty = formatBrowserSearchResponse({ url: 'https://www.google.com/search?q=zzz', query: 'zzz', links: [] });
  assert.equal(empty.resultCount, 0);
  assert.match(empty.status, /browser_observe/);
});
