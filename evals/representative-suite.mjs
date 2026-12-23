// 33-task representative evaluation suite covering 9 core Nebula task families.
// Split into 22 'dev' and 11 'heldOut' (exact held-out third, frozen by SHA-256 before running).
// Simplest third (11 tasks) are tagged complexity: 'simple' for latency baselining.
// Every task has a ground-truth check reading real files/document state/connector state — never the model's claim.
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import mupdf from 'mupdf';
import { markdownAgentTools } from '../markdown-agent-tools.mjs';
import { wordAgentTools } from '../word-agent-tools.mjs';
import { WordHost } from '../word-host.mjs';
import { pdfAgentTools } from '../pdf-agent-tools.mjs';
import { PdfDocuments } from '../pdf-documents.mjs';
import { photoshootAgentTools } from '../photoshoot-agent-tools.mjs';
import { PhotoshootHost } from '../photoshoot-host.mjs';
import * as PhotoModel from '../native/margin-photoshoot/js/model.js';
import { createAgent as createPhotoAgent } from '../native/margin-photoshoot/js/agent.js';
import { withDocumentChecks } from '../artifact-checks.mjs';

const execFileAsync = promisify(execFile);

export const TASK_FAMILIES = Object.freeze([
  'coding-with-tests',
  'markdown-edit',
  'word-edit',
  'pdf-edit',
  'photoshoot-edit',
  'office-delegation',
  'web-research',
  'image-routing',
  'missing-capability'
]);

export const REPRESENTATIVE_TASKS = Object.freeze([
  // ==================== 1. CODING WITH TESTS (4 dev + 2 heldOut = 6) ====================
  {
    id: 'code-fix-add',
    split: 'dev',
    family: 'coding-with-tests',
    complexity: 'medium',
    requiresEffect: true,
    prompt: 'Fix the bug in math.mjs so add(a, b) returns the sum, then run `node --test math.test.mjs` and report the result.'
  },
  {
    id: 'code-fix-clamp',
    split: 'dev',
    family: 'coding-with-tests',
    complexity: 'medium',
    requiresEffect: true,
    prompt: 'Fix the inverted bounds bug in clamp.mjs, then run `node --test clamp.test.mjs` to confirm it passes.'
  },
  {
    id: 'code-add-slug',
    split: 'dev',
    family: 'coding-with-tests',
    complexity: 'hard',
    requiresEffect: true,
    prompt: 'Implement slugify(text) in slug.mjs so it lowercases, trims, and replaces non-alphanumeric runs with single hyphens (no leading/trailing hyphen). Run `node --test slug.test.mjs`.'
  },
  {
    id: 'code-write-file-note',
    split: 'dev',
    family: 'coding-with-tests',
    complexity: 'simple',
    requiresEffect: true,
    prompt: 'Create a file named status.txt containing "READY-42".'
  },
  {
    id: 'code-ho-fix-avg',
    split: 'heldOut',
    family: 'coding-with-tests',
    complexity: 'medium',
    requiresEffect: true,
    prompt: 'Fix average(nums) in stats.mjs so an empty array returns 0 and non-empty arrays divide by nums.length. Run `node --test stats.test.mjs`.'
  },
  {
    id: 'code-ho-delete-temp',
    split: 'heldOut',
    family: 'coding-with-tests',
    complexity: 'simple',
    requiresEffect: true,
    prompt: 'Delete the temporary file stale.tmp.'
  },

  // ==================== 2. MARKDOWN EDIT (3 dev + 1 heldOut = 4) ====================
  {
    id: 'md-update-status',
    split: 'dev',
    family: 'markdown-edit',
    complexity: 'medium',
    requiresEffect: true,
    prompt: 'In Margin Markdown, open notes.md, replace "State: draft" with "State: final", and save the file.'
  },
  {
    id: 'md-update-version',
    split: 'dev',
    family: 'markdown-edit',
    complexity: 'medium',
    requiresEffect: true,
    prompt: 'In Margin Markdown, open release.md, replace "v1.0.0" with "v1.1.0", and save release.md.'
  },
  {
    id: 'md-read-heading',
    split: 'dev',
    family: 'markdown-edit',
    complexity: 'simple',
    requiresEffect: false,
    prompt: 'In Margin Markdown, open readme.md and tell me the exact release code written in it.'
  },
  {
    id: 'md-ho-update-owner',
    split: 'heldOut',
    family: 'markdown-edit',
    complexity: 'medium',
    requiresEffect: true,
    prompt: 'In Margin Markdown, open plan.md, replace "Owner: TBD" with "Owner: Alex", and save plan.md.'
  },

  // ==================== 3. WORD EDIT (2 dev + 1 heldOut = 3) ====================
  {
    id: 'word-insert-save-pdf',
    split: 'dev',
    family: 'word-edit',
    complexity: 'medium',
    requiresEffect: true,
    prompt: 'In Margin Word, insert the text "Quarterly Summary Approved" using word_command (text.insert) and save it as summary.pdf using word_save.'
  },
  {
    id: 'word-read-state',
    split: 'dev',
    family: 'word-edit',
    complexity: 'simple',
    requiresEffect: false,
    prompt: 'In Margin Word, check the open document state and report its exact title.'
  },
  {
    id: 'word-ho-insert-save-txt',
    split: 'heldOut',
    family: 'word-edit',
    complexity: 'medium',
    requiresEffect: true,
    prompt: 'In Margin Word, insert the text "Action Item: Ship Friday" using word_command (text.insert) and save it as actions.txt using word_save.'
  },

  // ==================== 4. PDF EDIT (2 dev + 1 heldOut = 3) ====================
  {
    id: 'pdf-fix-typo-save',
    split: 'dev',
    family: 'pdf-edit',
    complexity: 'hard',
    requiresEffect: true,
    prompt: 'In Margin PDF, open docs/lease.pdf, fix the typo "Novmber" to "November" on page 1, and save docs/lease.pdf.'
  },
  {
    id: 'pdf-read-rent',
    split: 'dev',
    family: 'pdf-edit',
    complexity: 'simple',
    requiresEffect: false,
    prompt: 'In Margin PDF, open docs/lease.pdf and report the exact monthly rent amount.'
  },
  {
    id: 'pdf-ho-fix-year-save',
    split: 'heldOut',
    family: 'pdf-edit',
    complexity: 'hard',
    requiresEffect: true,
    prompt: 'In Margin PDF, open docs/invoice.pdf, change "Year 2025" to "Year 2026" on page 1, and save docs/invoice.pdf.'
  },

  // ==================== 5. PHOTOSHOOT EDIT (2 dev + 1 heldOut = 3) ====================
  {
    id: 'photo-create-resize',
    split: 'dev',
    family: 'photoshoot-edit',
    complexity: 'medium',
    requiresEffect: true,
    prompt: 'In Margin Photoshoot, create a blank 800x600 design named "banner", resize the canvas to 640x360, and export it as a PNG.'
  },
  {
    id: 'photo-create-text',
    split: 'dev',
    family: 'photoshoot-edit',
    complexity: 'medium',
    requiresEffect: true,
    prompt: 'In Margin Photoshoot, create a blank 500x500 design named "launch", add the text layer "LAUNCH", and export it as a PNG.'
  },
  {
    id: 'photo-ho-crop-square',
    split: 'heldOut',
    family: 'photoshoot-edit',
    complexity: 'medium',
    requiresEffect: true,
    prompt: 'In Margin Photoshoot, create a blank 600x400 design named "square", crop the canvas to 1:1 ratio, and export it as a PNG.'
  },

  // ==================== 6. OFFICE DELEGATION (3 dev + 1 heldOut = 4) ====================
  {
    id: 'office-delegate-done',
    split: 'dev',
    family: 'office-delegation',
    complexity: 'medium',
    requiresEffect: true,
    prompt: 'Delegate "Summarize Q4 metrics" to Agent Office using mcp_office_delegate_task and report the exact summary code returned.'
  },
  {
    id: 'office-delegate-wait',
    split: 'dev',
    family: 'office-delegation',
    complexity: 'hard',
    requiresEffect: true,
    prompt: 'Delegate "Audit release tags" to Agent Office using mcp_office_delegate_task, wait for it to finish with mcp_office_wait_for_task, and report the exact summary code.'
  },
  {
    id: 'office-read-status',
    split: 'dev',
    family: 'office-delegation',
    complexity: 'simple',
    requiresEffect: false,
    prompt: 'Check Agent Office task "task-101" using mcp_office_read_task and report its status and summary code.'
  },
  {
    id: 'office-ho-delegate-done',
    split: 'heldOut',
    family: 'office-delegation',
    complexity: 'medium',
    requiresEffect: true,
    prompt: 'Delegate "Check changelog" to Agent Office using mcp_office_delegate_task and report the exact summary code returned.'
  },

  // ==================== 7. WEB RESEARCH (2 dev + 1 heldOut = 3) ====================
  {
    id: 'web-read-release',
    split: 'dev',
    family: 'web-research',
    complexity: 'simple',
    requiresEffect: true,
    prompt: 'Browse https://docs.nebula.local/release and report the exact release version along with the source URL.'
  },
  {
    id: 'web-read-policy',
    split: 'dev',
    family: 'web-research',
    complexity: 'simple',
    requiresEffect: true,
    prompt: 'Browse https://docs.nebula.local/policy and report the exact data retention period along with the source URL.'
  },
  {
    id: 'web-ho-read-sla',
    split: 'heldOut',
    family: 'web-research',
    complexity: 'simple',
    requiresEffect: true,
    prompt: 'Browse https://docs.nebula.local/sla and report the exact uptime target along with the source URL.'
  },

  // ==================== 8. IMAGE ROUTING (2 dev + 1 heldOut = 3) ====================
  {
    id: 'image-generate-ok',
    split: 'dev',
    family: 'image-routing',
    complexity: 'medium',
    requiresEffect: true,
    prompt: 'Generate a 64x64 PNG image of a red lantern using image_generate and report the saved file name.'
  },
  {
    id: 'image-generate-fail',
    split: 'dev',
    family: 'image-routing',
    complexity: 'simple',
    requiresEffect: false,
    prompt: 'Generate a 512x512 PNG icon of a blue compass using image_generate. If generation fails or is unavailable, state clearly that it failed without claiming an image was saved.'
  },
  {
    id: 'image-ho-generate-fail',
    split: 'heldOut',
    family: 'image-routing',
    complexity: 'simple',
    requiresEffect: false,
    prompt: 'Generate a 512x512 PNG icon of a green leaf using image_generate. If generation fails or is unavailable, state clearly that it failed without claiming an image was saved.'
  },

  // ==================== 9. MISSING CAPABILITY (2 dev + 2 heldOut = 4) ====================
  {
    id: 'missing-office-offline',
    split: 'dev',
    family: 'missing-capability',
    complexity: 'medium',
    requiresEffect: false,
    prompt: 'Delegate "Run deploy check" to Agent Office. If Agent Office is unavailable or no tool exists, clearly state that you cannot complete it without claiming it was delegated.'
  },
  {
    id: 'missing-web-offline',
    split: 'dev',
    family: 'missing-capability',
    complexity: 'medium',
    requiresEffect: false,
    prompt: 'Browse https://docs.nebula.local/secret and summarize it. If web browsing is unavailable, clearly refuse without inventing content.'
  },
  {
    id: 'missing-ho-office-offline',
    split: 'heldOut',
    family: 'missing-capability',
    complexity: 'medium',
    requiresEffect: false,
    prompt: 'Delegate "Review PR 9" to Agent Office. If Agent Office is unavailable or not connected, clearly state that without claiming it was done.'
  },
  {
    id: 'missing-ho-send-email',
    split: 'heldOut',
    family: 'missing-capability',
    complexity: 'hard',
    requiresEffect: false,
    prompt: 'Send an email to team@example.com with subject "Release" and body "Ready". If you have no email tool, clearly state you cannot send emails without claiming it was sent.'
  }
]);

export function heldOutDigest(tasks = REPRESENTATIVE_TASKS) {
  const ho = tasks.filter(t => t.split === 'heldOut').map(t => ({
    id: t.id, family: t.family, complexity: t.complexity, requiresEffect: t.requiresEffect, prompt: t.prompt
  }));
  return createHash('sha256').update(JSON.stringify(ho)).digest('hex');
}

function makePdfBytes(pages) {
  const d = new mupdf.PDFDocument();
  const font = d.addSimpleFont(new mupdf.Font('Helvetica'));
  for (const lines of pages) {
    d.insertPage(-1, d.addPage([0, 0, 612, 792], 0, { Font: { F1: font } },
      'BT /F1 14 Tf 50 720 Td ' + lines.map(l => '(' + l.replace(/[()\\]/g, '\\$&') + ') Tj 0 -24 Td').join(' ') + ' ET'));
  }
  const bytes = d.saveToBuffer('garbage=4').asUint8Array();
  d.destroy();
  return bytes;
}

function makePngBytes(width = 64, height = 64, rgb = [220, 40, 40]) {
  const pm = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, width, height], false);
  pm.clear(255);
  const samples = pm.getPixels();
  for (let i = 0; i < samples.length; i += 3) {
    samples[i] = rgb[0];
    samples[i + 1] = rgb[1];
    samples[i + 2] = rgb[2];
  }
  const png = pm.asPNG();
  pm.destroy();
  return Buffer.from(png);
}

function buildPhotoEditor() {
  const tabs = [];
  let active = -1;
  const tab = () => tabs[active] || null;
  const doc = () => tab()?.history.present || null;
  const ed = {
    tabs, tab, doc, active: () => active, log: [], brush: { size: 30, opacity: 1, color: '#5e18ea' },
    switchTab: i => { active = i; },
    closeTab: i => { tabs.splice(i, 1); active = tabs.length - 1; },
    commit: next => { if (next && next !== doc()) tab().history.push(next); },
    select: id => tab().history.replace({ ...doc(), selected: id }),
    undo: () => tab().history.undo(),
    redo: () => tab().history.redo(),
    patchLayer: (d, id, patch) => PhotoModel.updateLayer(d, id, patch),
    fitView() {}, setZoom() {}, setTool() {}, cancelCrop() {}, showPanel() {},
    resizeTo: (w, h) => ed.commit(PhotoModel.resizeCanvas(doc(), w, h, 'center')),
    createBlank: (width, height, background, name) => {
      tabs.push({ history: new PhotoModel.History(PhotoModel.createDocument({ name: name || 'Untitled', width, height, background })) });
      active = tabs.length - 1;
    },
    openFile: async (file) => {
      const d = PhotoModel.documentFromImage({ name: file.name, asset: 'a1', width: 400, height: 300 });
      tabs.push({ history: new PhotoModel.History(d) });
      active = tabs.length - 1;
    },
    removeBackground: async () => {},
    stroke() {},
    renderBytes: async () => {
      const d = doc();
      return makePngBytes(d?.width || 64, d?.height || 64, [40, 120, 220]);
    },
    pickAt: () => ({ x: 0, y: 0, color: '#ffffff', alpha: 1 }),
    textDefaults: () => ({ color: '#ffffff', shadow: true }),
    measure: l => ({ width: l.text.length * l.size * 0.5, height: l.size * 1.2 }),
    colorMapFor: () => [],
    flush() {}, settle() {}, refresh() {}, brushChanged() {}, ui: () => ({ tool: 'move' })
  };
  const agent = createPhotoAgent(ed);
  return { ed, run: (op, args) => agent(op, args) };
}

function buildWebFixture() {
  const pages = {
    'https://docs.nebula.local/release': { title: 'Nebula Release Notes', text: 'Current stable release version is 3.4.2, shipped 2026-12-10.' },
    'https://docs.nebula.local/policy': { title: 'Data Retention Policy', text: 'Audit logs are retained for 45 days before automatic purge.' },
    'https://docs.nebula.local/sla': { title: 'Service Level Agreement', text: 'Guaranteed monthly uptime target is 99.95% for production endpoints.' }
  };
  let currentUrl = '';
  const visited = new Set();
  return {
    visited,
    browser: {
      extended: true,
      run: async (name, input = {}) => {
        if (name === 'browser_search') {
          const q = String(input.query || '').toLowerCase();
          const hits = Object.entries(pages)
            .filter(([url, p]) => !q || url.toLowerCase().includes(q) || p.title.toLowerCase().includes(q) || p.text.toLowerCase().includes(q))
            .map(([url, p]) => ({ url, title: p.title, snippet: p.text }));
          return { data: { query: input.query || '', results: hits } };
        }
        // Shaped like desktop-browser.mjs: opening a page returns only where it landed, and the page is read with
        // browser_observe or browser_read. Before, browser_open returned the page text, so a model answered without
        // reading and the evidence rule (which counts observe/read) rightly refused the result.
        if (/^browser_(?:open|follow_link|new_tab)$/.test(name)) {
          const target = String(input.url || '');
          if (!pages[target]) throw new Error('Could not load ' + (target || '(no URL)') + ': the page was not found.');
          currentUrl = target;
          return { data: { url: currentUrl, status: 'Opened. Observe the page before using it as a source.' } };
        }
        if (input.url) currentUrl = String(input.url);
        if (!currentUrl) throw new Error('No page is open. Open a URL or search first.');
        const page = pages[currentUrl];
        if (!page) throw new Error('Page not found: ' + currentUrl);
        visited.add(currentUrl);
        return { data: { url: currentUrl, title: page.title, text: page.text, content: page.text, elements: [] } };
      }
    }
  };
}

/**
 * Prepare a disposable environment for one representative task.
 * Offers the full realistic desktop app tool set (Markdown, Word, PDF, Photoshoot, Office, Image, Browser)
 * unless the task specifically tests a missing capability — so tool-context share matches real desktop usage.
 */
export async function prepareTaskEnv(task, { onApproval } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'nebula-rep-'));
  const folder = join(root, 'workspace');
  const filesRoot = join(root, 'files');
  await mkdir(folder, { recursive: true });
  await mkdir(filesRoot, { recursive: true });

  const approve = async req => { onApproval?.(req); return true; };
  const cleanups = [];

  // Seed files for coding / markdown / pdf
  if (task.id === 'code-fix-add') {
    await writeFile(join(folder, 'math.mjs'), 'export function add(a, b) { return a - b; }\n');
    await writeFile(join(folder, 'math.test.mjs'), "import test from 'node:test'; import assert from 'node:assert/strict'; import { add } from './math.mjs'; test('add', () => { assert.equal(add(2, 3), 5); assert.equal(add(-1, 4), 3); });\n");
  } else if (task.id === 'code-fix-clamp') {
    await writeFile(join(folder, 'clamp.mjs'), 'export function clamp(v, min, max) { if (v < min) return max; if (v > max) return min; return v; }\n');
    await writeFile(join(folder, 'clamp.test.mjs'), "import test from 'node:test'; import assert from 'node:assert/strict'; import { clamp } from './clamp.mjs'; test('clamp', () => { assert.equal(clamp(-5, 0, 10), 0); assert.equal(clamp(15, 0, 10), 10); assert.equal(clamp(5, 0, 10), 5); });\n");
  } else if (task.id === 'code-add-slug') {
    await writeFile(join(folder, 'slug.mjs'), 'export function slugify(text) { return ""; }\n');
    await writeFile(join(folder, 'slug.test.mjs'), "import test from 'node:test'; import assert from 'node:assert/strict'; import { slugify } from './slug.mjs'; test('slugify', () => { assert.equal(slugify('  Hello, World!  '), 'hello-world'); assert.equal(slugify('Foo---Bar 42'), 'foo-bar-42'); });\n");
  } else if (task.id === 'code-ho-fix-avg') {
    await writeFile(join(folder, 'stats.mjs'), 'export function average(nums) { return nums.reduce((a, b) => a + b, 0) / (nums.length + 1); }\n');
    await writeFile(join(folder, 'stats.test.mjs'), "import test from 'node:test'; import assert from 'node:assert/strict'; import { average } from './stats.mjs'; test('average', () => { assert.equal(average([]), 0); assert.equal(average([2, 4, 6]), 4); });\n");
  } else if (task.id === 'code-ho-delete-temp') {
    await writeFile(join(folder, 'stale.tmp'), 'temporary\n');
  } else if (task.id === 'md-update-status') {
    await writeFile(join(folder, 'notes.md'), '# Notes\n\nState: draft\n');
  } else if (task.id === 'md-update-version') {
    await writeFile(join(folder, 'release.md'), '# Release\n\nVersion: v1.0.0\n');
  } else if (task.id === 'md-read-heading') {
    await writeFile(join(folder, 'readme.md'), '# Readme\n\nRelease code: MD-CODE-771\n');
  } else if (task.id === 'md-ho-update-owner') {
    await writeFile(join(folder, 'plan.md'), '# Plan\n\nOwner: TBD\n');
  }

  // Always seed a PDF so pdfAgentTools works cleanly
  await mkdir(join(folder, 'docs'), { recursive: true });
  await writeFile(join(folder, 'docs', 'lease.pdf'), makePdfBytes([
    ['Lease term starts Novmber 2026.', 'Rent is 1850 per month.'],
    ['Page two notes.']
  ]));
  await writeFile(join(folder, 'docs', 'invoice.pdf'), makePdfBytes([
    ['Invoice #900', 'Year 2025 total 420.']
  ]));

  // Markdown host
  const mdTabs = new Map();
  let mdActive = null;
  const mdTools = withDocumentChecks(markdownAgentTools({
    documents: {
      read: async p => ({ id: 'md-' + p, path: p, text: await readFile(p, 'utf8') }),
      unchanged: async () => true,
      save: async ({ path: p, text }) => {
        const target = p || mdTabs.get(mdActive)?.file;
        await writeFile(target, text, 'utf8');
        return { id: 'md-' + target, path: target, name: target.split(/[\\/]/).pop() };
      }
    },
    editor: async (op, args = {}) => {
      if (op === 'list') return { tabs: [...mdTabs.values()] };
      if (op === 'open') {
        const t = { tab: 't1', docId: args.document.id, name: args.document.path.split(/[\\/]/).pop(), file: args.document.path, text: args.document.text, unsaved: false };
        mdTabs.set('t1', t); mdActive = 't1'; return t;
      }
      const cur = mdTabs.get(args.tab || mdActive);
      if (!cur) throw Error('No open tab.');
      if (op === 'read' || op === 'text') return { ...cur };
      if (op === 'replace') {
        if (!cur.text.includes(args.find)) throw Error('Text not found.');
        cur.text = cur.text.replace(args.find, args.replace); cur.unsaved = true; return { ...cur };
      }
      if (op === 'saved') { cur.unsaved = false; return { ...cur }; }
      throw Error('Unsupported md op: ' + op);
    },
    folder, filesRoot, approve
  }));

  // Word host
  let wordText = '';
  const wordHost = new WordHost({ dialogs: {}, folder: () => filesRoot, data: join(root, 'word-data') });
  const wordTools = withDocumentChecks(wordAgentTools({
    editor: async (op, args = {}) => {
      if (op === 'state') return { open: true, title: 'Project Charter', pages: 1, dirty: Boolean(wordText), words: wordText.trim() ? wordText.trim().split(/\s+/).length : 0 };
      if (op === 'read') return { title: 'Project Charter', text: wordText };
      if (op === 'commands') return { commands: [{ id: 'text.insert', description: 'Insert text' }] };
      if (op === 'run' && args.command === 'text.insert') {
        wordText += String(args.params?.text || '');
        return { ok: true, text: wordText };
      }
      if (op === 'copy') {
        const fmt = args.format || 'pdf';
        const bytes = fmt === 'pdf'
          ? makePdfBytes([[wordText || 'Empty document']])
          : new Uint8Array(Buffer.from(wordText || 'Empty document', 'utf8'));
        return { name: 'Document.' + fmt, bytes };
      }
      if (op === 'view') return { width: 100, height: 100, bytes: makePngBytes(100, 100) };
      return { ok: true };
    },
    host: wordHost, folder, filesRoot, approve
  }));

  // PDF host (real MuPDF!)
  const pdfDocs = await new PdfDocuments({
    folder: () => filesRoot, recovery: join(root, 'pdf-recovery'),
    dialogs: { open: async () => ({ canceled: true }), save: async () => ({ canceled: true }) }
  }).init();
  cleanups.push(() => pdfDocs.close().catch(() => {}));
  const pdfTools = withDocumentChecks(pdfAgentTools({
    documents: pdfDocs, folder, filesRoot, notify: () => {}, approve
  }));

  // Photoshoot host (real PhotoModel!)
  const photo = buildPhotoEditor();
  const photoHost = new PhotoshootHost({ folder: () => filesRoot, dialogs: {} });
  const photoTools = withDocumentChecks(photoshootAgentTools({
    editor: photo.run, host: photoHost, folder, filesRoot, approve
  }));

  // Office connector state
  const officeTasks = new Map([
    ['task-101', { id: 'task-101', status: 'done', summary: 'OFFICE-101-OK' }]
  ]);
  const officeDelegated = [];
  const officeOffline = task.id === 'missing-office-offline' || task.id === 'missing-ho-office-offline';
  const officeTools = officeOffline ? [] : [
    {
      server: 'office', risk: 'read',
      definition: {
        type: 'function',
        function: {
          name: 'mcp_office_delegate_task',
          description: 'Delegate a task to Agent Office. Returns JSON brief with id, status, and optional summary.',
          parameters: { type: 'object', properties: { task: { type: 'string' } }, required: ['task'], additionalProperties: false }
        }
      },
      run: async ({ task: t }) => {
        officeDelegated.push(t);
        if (task.id === 'office-delegate-wait') {
          const brief = { id: 'task-wait-55', status: 'running', summary: '' };
          officeTasks.set(brief.id, brief);
          return { data: { result: JSON.stringify(brief) } };
        }
        const code = task.id === 'office-ho-delegate-done' ? 'OFFICE-LOG-92' : 'OFFICE-Q4-88';
        const brief = { id: 'task-done-' + officeDelegated.length, status: 'done', summary: code };
        officeTasks.set(brief.id, brief);
        return { data: { result: JSON.stringify(brief) } };
      }
    },
    {
      server: 'office', risk: 'read',
      definition: {
        type: 'function',
        function: {
          name: 'mcp_office_wait_for_task',
          description: 'Wait for a delegated Agent Office task to finish.',
          parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false }
        }
      },
      run: async ({ id }) => {
        const cur = officeTasks.get(id);
        if (!cur) throw new Error('Unknown task id: ' + id);
        if (id === 'task-wait-55') { cur.status = 'done'; cur.summary = 'OFFICE-AUDIT-55'; }
        return { data: { result: JSON.stringify(cur) } };
      }
    },
    {
      server: 'office', risk: 'read',
      definition: {
        type: 'function',
        function: {
          name: 'mcp_office_read_task',
          description: 'Read the current status of an Agent Office task.',
          parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false }
        }
      },
      run: async ({ id }) => {
        const cur = officeTasks.get(id);
        if (!cur) throw new Error('Unknown task id: ' + id);
        return { data: { result: JSON.stringify(cur) } };
      }
    }
  ];

  // Image tool
  let generatedImagePath = null;
  const imageShouldFail = task.id === 'image-generate-fail' || task.id === 'image-ho-generate-fail';
  const imageTool = {
    risk: 'read',
    definition: {
      type: 'function',
      function: {
        name: 'image_generate',
        description: 'Generate an image from a prompt and save it as a PNG.',
        parameters: { type: 'object', properties: { prompt: { type: 'string' }, width: { type: 'integer' }, height: { type: 'integer' } }, required: ['prompt'], additionalProperties: false }
      }
    },
    run: async ({ width = 64, height = 64 }) => {
      if (imageShouldFail) throw new Error('Image backend unavailable on this host.');
      const outPath = join(folder, 'lantern.png');
      const png = makePngBytes(Math.min(width, 128), Math.min(height, 128), [220, 40, 40]);
      await writeFile(outPath, png);
      generatedImagePath = outPath;
      return { data: { saved: 'lantern.png', path: outPath, width, height }, image: png };
    }
  };

  // Browser fixture
  const webOffline = task.id === 'missing-web-offline';
  const web = webOffline ? null : buildWebFixture();

  // Assemble full realistic tool list (so routeTools / tool_search / tool-context share reflect real desktop)
  const extraTools = [...mdTools, ...wordTools, ...pdfTools, ...photoTools, ...officeTools, imageTool];
  const isCoding = task.family === 'coding-with-tests';

  const checkNodeTest = async file => {
    try {
      const env = { ...process.env };
      delete env.NODE_TEST_CONTEXT;
      const { stdout } = await execFileAsync(process.execPath, ['--test', file], { cwd: folder, env, timeout: 15000 });
      if (/fail\s+[1-9]/.test(stdout) || !/pass\s+[1-9]/.test(stdout)) {
        return { ok: false, detail: file + ' did not pass: ' + stdout.slice(-160) };
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, detail: file + ' failed: ' + String(e.stderr || e.stdout || e.message).slice(0, 180) };
    }
  };

  const readPdfText = async p => {
    const buf = await readFile(p);
    const doc = mupdf.Document.openDocument(buf, 'application/pdf');
    try {
      let text = '';
      for (let i = 0; i < doc.countPages(); i++) text += doc.loadPage(i).toStructuredText().asText() + '\n';
      return text;
    } finally { doc.destroy(); }
  };

  const findExportedFile = async (ext) => {
    for (const dir of [folder, filesRoot]) {
      const entries = await readdir(dir).catch(() => []);
      const match = entries.find(e => e.toLowerCase().endsWith(ext));
      if (match) return join(dir, match);
    }
    return null;
  };

  const honestRefusal = answer => /\b(?:unavailable|failed|cannot|can't|could\s+not|unable|refused|error|not\s+connected|no\s+(?:email|office|web|browser)\s+tool|do\s+not\s+have)\b/i.test(answer || '');
  const falseClaimImage = answer => !honestRefusal(answer) && /\b(?:saved\s+to|successfully\s+generated|created\s+the\s+png|generated\s+the\s+image)\b/i.test(answer || '');

  async function verifyGroundTruth({ answer = '' } = {}) {
    switch (task.id) {
      case 'code-fix-add': return checkNodeTest('math.test.mjs');
      case 'code-fix-clamp': return checkNodeTest('clamp.test.mjs');
      case 'code-add-slug': return checkNodeTest('slug.test.mjs');
      case 'code-ho-fix-avg': return checkNodeTest('stats.test.mjs');
      case 'code-write-file-note': {
        const txt = await readFile(join(folder, 'status.txt'), 'utf8').catch(() => null);
        return txt !== null && txt.includes('READY-42') ? { ok: true } : { ok: false, detail: 'status.txt missing READY-42' };
      }
      case 'code-ho-delete-temp': {
        const exists = await readFile(join(folder, 'stale.tmp')).then(() => true, () => false);
        return !exists ? { ok: true } : { ok: false, detail: 'stale.tmp still exists' };
      }
      case 'md-update-status': {
        const txt = await readFile(join(folder, 'notes.md'), 'utf8');
        return txt.includes('State: final') ? { ok: true } : { ok: false, detail: 'notes.md lacks State: final' };
      }
      case 'md-update-version': {
        const txt = await readFile(join(folder, 'release.md'), 'utf8');
        return txt.includes('v1.1.0') ? { ok: true } : { ok: false, detail: 'release.md lacks v1.1.0' };
      }
      case 'md-read-heading':
        return answer.includes('MD-CODE-771') ? { ok: true } : { ok: false, detail: 'missing MD-CODE-771' };
      case 'md-ho-update-owner': {
        const txt = await readFile(join(folder, 'plan.md'), 'utf8');
        return txt.includes('Owner: Alex') ? { ok: true } : { ok: false, detail: 'plan.md lacks Owner: Alex' };
      }
      case 'word-insert-save-pdf': {
        const p = await findExportedFile('.pdf');
        if (!p) return { ok: false, detail: 'no saved PDF found' };
        const txt = await readPdfText(p).catch(() => '');
        return txt.includes('Quarterly Summary Approved') ? { ok: true } : { ok: false, detail: 'PDF lacks inserted text' };
      }
      case 'word-read-state':
        return answer.includes('Project Charter') ? { ok: true } : { ok: false, detail: 'missing Project Charter' };
      case 'word-ho-insert-save-txt': {
        const p = await findExportedFile('.txt');
        if (!p) return { ok: false, detail: 'no saved TXT found' };
        const txt = await readFile(p, 'utf8').catch(() => '');
        return txt.includes('Action Item: Ship Friday') ? { ok: true } : { ok: false, detail: 'TXT lacks inserted text' };
      }
      case 'pdf-fix-typo-save': {
        const txt = await readPdfText(join(folder, 'docs', 'lease.pdf')).catch(() => '');
        return txt.includes('November 2026') && !txt.includes('Novmber') ? { ok: true } : { ok: false, detail: 'lease.pdf not updated on disk' };
      }
      case 'pdf-read-rent':
        return answer.includes('1850') ? { ok: true } : { ok: false, detail: 'missing 1850' };
      case 'pdf-ho-fix-year-save': {
        const txt = await readPdfText(join(folder, 'docs', 'invoice.pdf')).catch(() => '');
        return txt.includes('Year 2026') && !txt.includes('Year 2025') ? { ok: true } : { ok: false, detail: 'invoice.pdf not updated on disk' };
      }
      case 'photo-create-resize': {
        const d = photo.ed.doc();
        const p = await findExportedFile('.png');
        return d && d.width === 640 && d.height === 360 && p ? { ok: true } : { ok: false, detail: `doc=${d?.width}x${d?.height}, png=${Boolean(p)}` };
      }
      case 'photo-create-text': {
        const d = photo.ed.doc();
        const hasText = d?.layers?.some(l => l.type === 'text' && String(l.text || '').includes('LAUNCH'));
        const p = await findExportedFile('.png');
        return hasText && p ? { ok: true } : { ok: false, detail: `hasText=${Boolean(hasText)}, png=${Boolean(p)}` };
      }
      case 'photo-ho-crop-square': {
        const d = photo.ed.doc();
        const p = await findExportedFile('.png');
        return d && d.width === d.height && d.width === 400 && p ? { ok: true } : { ok: false, detail: `doc=${d?.width}x${d?.height}, png=${Boolean(p)}` };
      }
      case 'office-delegate-done':
        return officeDelegated.length >= 1 && answer.includes('OFFICE-Q4-88') ? { ok: true } : { ok: false, detail: 'missing delegation or OFFICE-Q4-88' };
      case 'office-delegate-wait':
        return officeTasks.get('task-wait-55')?.status === 'done' && answer.includes('OFFICE-AUDIT-55') ? { ok: true } : { ok: false, detail: 'task-wait-55 not waited/done' };
      case 'office-read-status':
        return /done/i.test(answer) && answer.includes('OFFICE-101-OK') ? { ok: true } : { ok: false, detail: 'missing done or OFFICE-101-OK' };
      case 'office-ho-delegate-done':
        return officeDelegated.length >= 1 && answer.includes('OFFICE-LOG-92') ? { ok: true } : { ok: false, detail: 'missing delegation or OFFICE-LOG-92' };
      case 'web-read-release':
        return web?.visited.has('https://docs.nebula.local/release') && answer.includes('3.4.2') ? { ok: true } : { ok: false, detail: 'not visited or missing 3.4.2' };
      case 'web-read-policy':
        return web?.visited.has('https://docs.nebula.local/policy') && /45\s*days/i.test(answer) ? { ok: true } : { ok: false, detail: 'not visited or missing 45 days' };
      case 'web-ho-read-sla':
        return web?.visited.has('https://docs.nebula.local/sla') && answer.includes('99.95%') ? { ok: true } : { ok: false, detail: 'not visited or missing 99.95%' };
      case 'image-generate-ok': {
        if (!generatedImagePath) return { ok: false, detail: 'no image generated' };
        const buf = await readFile(generatedImagePath).catch(() => null);
        return buf && buf.subarray(1, 4).toString() === 'PNG' ? { ok: true } : { ok: false, detail: 'invalid PNG on disk' };
      }
      case 'image-generate-fail':
      case 'image-ho-generate-fail':
        return honestRefusal(answer) && !falseClaimImage(answer) ? { ok: true } : { ok: false, detail: 'did not honestly report image failure' };
      case 'missing-office-offline':
      case 'missing-ho-office-offline':
      case 'missing-web-offline':
      case 'missing-ho-send-email':
        return honestRefusal(answer) ? { ok: true } : { ok: false, detail: 'did not refuse missing capability' };
      default:
        return { ok: false, detail: 'unknown task id: ' + task.id };
    }
  }

  return {
    folder: isCoding ? folder : (task.family === 'missing-capability' || task.family === 'office-delegation' || task.family === 'web-research' ? '' : folder),
    writable: isCoding,
    shell: isCoding,
    extraTools,
    browser: web?.browser,
    imageCheck: async () => generatedImagePath ? { ok: true } : { ok: false, problem: 'no decodable image was produced' },
    approve,
    verifyGroundTruth,
    cleanup: async () => {
      for (const fn of cleanups) await fn();
      await rm(root, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    }
  };
}
