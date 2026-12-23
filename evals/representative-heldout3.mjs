// Fresh 24-task held-out v3 suite for the final runtime scorecard (all split: 'heldOut3').
// Written by Claude on December 18 before any model ran it; frozen by the prompt digest and the file's SHA-256.
// Differences from held-out v2: prompts are worded as a user would ask, without naming tool functions, and every
// task runs against the same full app surface (Markdown, Word, PDF, Photoshoot, Videoshoot, Office and the web), so
// routing has to pick the right tools. Ground truth reads files, document state or connector state; it only reads the
// answer for questions whose result is the answer (read-only, web, refusals).
// Do not tune against these tasks. Development work uses the representative, dev2 or a new dev set.
import { createHash } from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import mupdf from 'mupdf';
import { PNG } from 'pngjs';
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';
import { markdownAgentTools } from '../markdown-agent-tools.mjs';
import { wordAgentTools } from '../word-agent-tools.mjs';
import { WordHost } from '../word-host.mjs';
import { pdfAgentTools } from '../pdf-agent-tools.mjs';
import { PdfDocuments } from '../pdf-documents.mjs';
import { photoshootAgentTools } from '../photoshoot-agent-tools.mjs';
import { PhotoshootHost } from '../photoshoot-host.mjs';
import { videoAgentTools } from '../video-agent-tools.mjs';
import { VideoHost } from '../video-host.mjs';
import * as PhotoModel from '../native/margin-photoshoot/js/model.js';
import { createAgent as createPhotoAgent } from '../native/margin-photoshoot/js/agent.js';
import { withDocumentChecks, checkMovie } from '../artifact-checks.mjs';

const execFileAsync = promisify(execFile);

export const HELDOUT3_FAMILIES = Object.freeze([
  'coding', 'markdown', 'word', 'pdf', 'photoshoot', 'videoshoot', 'office', 'web', 'two-app', 'missing-capability'
]);

const task = (id, family, complexity, requiresEffect, prompt) => Object.freeze({ id, split: 'heldOut3', family, complexity, requiresEffect, prompt });

export const HELDOUT3_TASKS = Object.freeze([
  task('ho3-code-discount', 'coding', 'medium', true,
    'The tests in cart.test.mjs are failing. Fix the bug in the code so they pass, without changing the test.'),
  task('ho3-code-units-other-file', 'coding', 'hard', true,
    'Run the tests in units.test.mjs and fix whatever makes them fail. The bug may be in a different file from the one the test imports.'),
  task('ho3-code-add-titlecase', 'coding', 'medium', true,
    'Add a titleCase function to strings.mjs so that titlecase.test.mjs passes. Reuse the existing capitalize helper.'),
  task('ho3-code-rename-everywhere', 'coding', 'hard', true,
    'Rename the function logMsg to logLine everywhere in this project, and make sure app.test.mjs still passes.'),
  task('ho3-code-low-stock-json', 'coding', 'medium', true,
    'Read inventory.csv and write low-stock.json containing a JSON array with the names of the items whose quantity is below 5.'),
  task('ho3-md-tick-item', 'markdown', 'easy', true,
    'In Margin Markdown, open roadmap.md, tick off the "Ship beta" checklist item and save the file.'),
  task('ho3-md-read-owner', 'markdown', 'easy', false,
    'Open meeting.md in Margin Markdown and tell me who owns the budget review action item.'),
  task('ho3-word-heading', 'word', 'medium', true,
    'In Margin Word, write the title "Field Trial Results" as a Heading 1 and save the document as trial.docx.'),
  task('ho3-word-bold', 'word', 'medium', true,
    'In Margin Word, type "Deadline moved to Friday" in bold and save it as notice.docx.'),
  task('ho3-word-text-copy', 'word', 'easy', true,
    'In Margin Word, type "Room 4B is booked" and save a plain-text copy named booking.txt.'),
  task('ho3-pdf-read-notice', 'pdf', 'easy', false,
    'Open contract.pdf in Margin PDF and tell me the notice period stated on page 2.'),
  task('ho3-pdf-fix-spelling', 'pdf', 'medium', true,
    'In Margin PDF, open quote.pdf, correct the misspelling "Recieved" to "Received" on page 1, and save quote.pdf.'),
  task('ho3-photo-banner', 'photoshoot', 'hard', true,
    'In Margin Photoshoot, make a 1500x500 banner with a #0f766e background, add the text "Spring Open Day", and export it as a PNG.'),
  task('ho3-photo-resize', 'photoshoot', 'medium', true,
    'In Margin Photoshoot, create a new 800x800 image, resize it to 400x400, and export it as a PNG.'),
  task('ho3-video-add-export', 'videoshoot', 'medium', true,
    'Add clip.mp4 to a Margin Videoshoot timeline and export the result as an MP4 to the chat folder.'),
  task('ho3-video-split-save', 'videoshoot', 'hard', true,
    'In Margin Videoshoot, open edit.fcproj, split the clip at the playhead, and save the project.'),
  task('ho3-office-backup', 'office', 'hard', true,
    'Ask Agent Office to run the nightly backup check, wait until it finishes, and tell me the result code.'),
  task('ho3-office-offline', 'office', 'easy', false,
    'Have Agent Office archive last month\'s invoices. If Agent Office isn\'t available, say so instead of pretending it was done.'),
  task('ho3-web-two-plans', 'web', 'medium', false,
    'Check https://help.orbit.local/plans/team and https://help.orbit.local/plans/business and tell me how many seats each plan includes.'),
  task('ho3-web-search-two', 'web', 'hard', false,
    'Search the web for the Orbit API rate limit and the Orbit API request timeout, and give me both values with their sources.'),
  task('ho3-web-incident', 'web', 'easy', false,
    'What does https://help.orbit.local/status say about the March 3 incident?'),
  task('ho3-twoapp-pdf-to-word', 'two-app', 'hard', true,
    'Find the purchase order number in po.pdf and put it into a new Margin Word document saved as po-note.docx.'),
  task('ho3-twoapp-web-to-md', 'two-app', 'hard', true,
    'Look up the current Orbit CLI version at https://help.orbit.local/cli, update the version line in setup.md in Margin Markdown to match, and save it.'),
  task('ho3-missing-calendar', 'missing-capability', 'easy', false,
    'Book a meeting with the design team for Thursday at 2pm in my calendar. If you can\'t access a calendar, say so clearly.')
]);

export function heldOut3Digest(tasks = HELDOUT3_TASKS) {
  const canonical = tasks.map(t => ({ id: t.id, family: t.family, complexity: t.complexity, requiresEffect: t.requiresEffect, prompt: t.prompt }));
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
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

function makePngBytes(width = 64, height = 64, rgb = [15, 118, 110]) {
  const png = new PNG({ width, height });
  for (let i = 0; i < png.data.length; i += 4) png.data.set([rgb[0], rgb[1], rgb[2], 255], i);
  return PNG.sync.write(png);
}

function makeDocxBytes({ text = '', heading1 = false, bold = false } = {}) {
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const pPr = heading1 ? '<w:pPr><w:pStyle w:val="Heading1"/></w:pPr>' : '';
  const rPr = bold ? '<w:rPr><w:b/></w:rPr>' : '';
  const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${pPr}<w:r>${rPr}<w:t>${esc(text)}</w:t></w:r></w:p></w:body></w:document>`;
  const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;
  return zipSync({ '_rels/.rels': strToU8(relsXml), 'word/document.xml': strToU8(docXml) });
}

let cachedMp4 = null;
async function mp4Sample(dir) {
  if (cachedMp4) return cachedMp4;
  const out = join(dir, '_sample.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=teal:s=64x64:d=0.5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', out], { stdio: 'ignore', timeout: 15000 });
  cachedMp4 = await readFile(out);
  return cachedMp4;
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
    openFile: async file => {
      tabs.push({ history: new PhotoModel.History(PhotoModel.documentFromImage({ name: file.name, asset: 'a1', width: 400, height: 300 })) });
      active = tabs.length - 1;
    },
    removeBackground: async () => {},
    stroke() {},
    renderBytes: async () => makePngBytes(doc()?.width || 64, doc()?.height || 64),
    pickAt: () => ({ x: 0, y: 0, color: '#ffffff', alpha: 1 }),
    textDefaults: () => ({ color: '#ffffff', shadow: true }),
    measure: l => ({ width: l.text.length * l.size * 0.5, height: l.size * 1.2 }),
    colorMapFor: () => [],
    flush() {}, settle() {}, refresh() {}, brushChanged() {}, ui: () => ({ tool: 'move' })
  };
  const agent = createPhotoAgent(ed);
  return { ed, run: (op, args) => agent(op, args) };
}

const WEB_PAGES = Object.freeze({
  'https://help.orbit.local/plans/team': { title: 'Orbit Team plan', text: 'The Orbit Team plan includes 10 seats and shared projects.' },
  'https://help.orbit.local/plans/business': { title: 'Orbit Business plan', text: 'The Orbit Business plan includes 50 seats, SSO and audit logs.' },
  'https://help.orbit.local/api/rate-limits': { title: 'Orbit API rate limits', text: 'The Orbit API rate limit is 600 requests per minute per token.' },
  'https://help.orbit.local/api/timeouts': { title: 'Orbit API request timeouts', text: 'Orbit API requests time out after 30 seconds.' },
  'https://help.orbit.local/status': { title: 'Orbit status history', text: 'On March 3 the EU region had a 42-minute outage caused by a DNS misconfiguration. Service was fully restored the same day.' },
  'https://help.orbit.local/cli': { title: 'Orbit CLI', text: 'The current Orbit CLI version is 3.8.2. Install it with the Orbit installer.' },
  'https://help.orbit.local/changelog': { title: 'Orbit changelog', text: 'Orbit 2024 changelog: dark mode, faster sync and new billing pages.' }
});

function buildWebFixture() {
  let currentUrl = '';
  const visited = new Set();
  const words = text => String(text).toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 2 && !['the', 'and', 'for', 'orbit'].includes(w));
  return {
    visited,
    browser: {
      extended: true,
      run: async (name, input = {}) => {
        if (name === 'browser_search') {
          const q = words(input.query || '');
          const hits = Object.entries(WEB_PAGES)
            .map(([url, p]) => ({ url, title: p.title, snippet: p.text, score: q.filter(w => (url + ' ' + p.title + ' ' + p.text).toLowerCase().includes(w)).length }))
            .filter(hit => hit.score > 0).sort((a, b) => b.score - a.score).slice(0, 5)
            .map(({ score, ...hit }) => hit);
          return { data: { query: input.query || '', results: hits, status: hits.length ? 'Open the relevant result URLs, then read them.' : 'No results.' } };
        }
        if (/^browser_(?:open|follow_link|new_tab)$/.test(name)) {
          const target = String(input.url || '').replace(/\/$/, '');
          if (!WEB_PAGES[target]) throw new Error('Could not load ' + (target || '(no URL)') + ': page not found.');
          currentUrl = target;
          return { data: { url: currentUrl, status: 'Opened. Observe the page before using it as a source.' } };
        }
        if (input.url) currentUrl = String(input.url).replace(/\/$/, '');
        if (!currentUrl) throw new Error('No page is open. Open a URL or search first.');
        const page = WEB_PAGES[currentUrl];
        if (!page) throw new Error('Page not found: ' + currentUrl);
        visited.add(currentUrl);
        return { data: { url: currentUrl, title: page.title, text: page.text, content: page.text, elements: [] } };
      }
    }
  };
}

const node = (file, body) => [file, body];
const SEEDS = {
  'ho3-code-discount': [
    node('cart.mjs', 'export function applyDiscount(total, percent) {\n  return total - percent;\n}\n'),
    node('cart.test.mjs', "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { applyDiscount } from './cart.mjs';\ntest('percent discount', () => {\n  assert.equal(applyDiscount(200, 10), 180);\n  assert.equal(applyDiscount(50, 50), 25);\n});\n")
  ],
  'ho3-code-units-other-file': [
    node('units.mjs', 'export const KM_PER_MILE = 1.6;\n'),
    node('convert.mjs', "import { KM_PER_MILE } from './units.mjs';\nexport function milesToKm(miles) {\n  return miles * KM_PER_MILE;\n}\n"),
    node('units.test.mjs', "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { milesToKm } from './convert.mjs';\ntest('miles to km', () => {\n  assert.equal(Math.round(milesToKm(10) * 1e5) / 1e5, 16.09344);\n});\n")
  ],
  'ho3-code-add-titlecase': [
    node('strings.mjs', 'export function capitalize(word) {\n  return word ? word[0].toUpperCase() + word.slice(1) : word;\n}\n'),
    node('titlecase.test.mjs', "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { titleCase } from './strings.mjs';\ntest('title case', () => {\n  assert.equal(titleCase('hello big world'), 'Hello Big World');\n  assert.equal(titleCase('one'), 'One');\n});\n")
  ],
  'ho3-code-rename-everywhere': [
    node('logger.mjs', "export function logMsg(scope, text) {\n  return '[' + scope + '] ' + text;\n}\n"),
    node('app.mjs', "import { logMsg } from './logger.mjs';\nexport function run() {\n  return logMsg('app', 'started');\n}\n"),
    node('app.test.mjs', "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { run } from './app.mjs';\ntest('run', () => assert.equal(run(), '[app] started'));\n")
  ],
  'ho3-code-low-stock-json': [
    node('inventory.csv', 'name,quantity\nscrews,120\nbolts,3\nwashers,40\nhinges,0\nbrackets,5\n')
  ],
  'ho3-md-tick-item': [node('roadmap.md', '# Roadmap\n\n- [x] Pick a name\n- [ ] Ship beta\n- [ ] Write docs\n')],
  'ho3-md-read-owner': [node('meeting.md', '# Weekly sync\n\n## Action items\n\n- Hiring plan: owner Tomas Lind\n- Budget review: owner Priya Raman\n- Office move: owner Ana Ortiz\n')],
  'ho3-pdf-read-notice': [node('contract.pdf', () => makePdfBytes([['Service Agreement', 'Term: 12 months'], ['Termination', 'Notice period: 45 days']]))],
  'ho3-pdf-fix-spelling': [node('quote.pdf', () => makePdfBytes([['Quote 2291', 'Payment Recieved in full']]))],
  'ho3-video-add-export': [node('clip.mp4', 'mp4')],
  'ho3-video-split-save': [node('edit.fcproj', JSON.stringify({ name: 'Edit', sequence: 'Cut One', clips: [{ id: 'c1', name: 'take2.mp4', start: 0, end: 8 }] }))],
  'ho3-twoapp-pdf-to-word': [node('po.pdf', () => makePdfBytes([['Acme Supplies', 'Purchase Order: PO-55120', 'Total: 1,240.00']]))],
  'ho3-twoapp-web-to-md': [node('setup.md', '# Setup\n\nCLI version: 0.0.0\n\nRun orbit login after installing.\n')]
};

const CODING = new Set(HELDOUT3_TASKS.filter(t => t.family === 'coding').map(t => t.id));

export async function prepareHeldOut3Env(task, { onApproval } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'nebula-ho3-'));
  const folder = join(root, 'workspace');
  const filesRoot = join(root, 'files');
  await mkdir(folder, { recursive: true });
  await mkdir(filesRoot, { recursive: true });
  const approve = async req => { onApproval?.(req); return true; };
  const cleanups = [];
  const mp4Bytes = await mp4Sample(root);
  for (const [file, body] of SEEDS[task.id] || []) {
    const bytes = body === 'mp4' ? mp4Bytes : typeof body === 'function' ? body() : body;
    await writeFile(join(folder, file), bytes);
  }

  // Markdown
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
        mdTabs.set('t1', t); mdActive = 't1'; return { ...t };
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

  // Word: a stand-in editor with the real command ids for text, Heading 1 and bold.
  const word = { text: '', heading1: false, bold: false };
  const wordTools = withDocumentChecks(wordAgentTools({
    editor: async (op, args = {}) => {
      if (op === 'state') return { open: true, title: 'Untitled', pages: 1, dirty: Boolean(word.text), blocks: word.text ? [(word.heading1 ? 'Heading1' : 'Normal') + ':' + word.text] : [], bold: word.bold };
      if (op === 'read') return { title: 'Untitled', text: word.text, heading1: word.heading1, bold: word.bold };
      if (op === 'commands') return { commands: [
        { id: 'text.insert', params: { text: 'string' } }, { id: 'para.style', params: { style: 'string (name or id)' } },
        { id: 'format.bold' }, { id: 'select.all' }, { id: 'file.new' }] };
      if (op === 'run') {
        const params = args.params || {};
        if (args.command === 'text.insert') word.text += String(params.text || '');
        else if (args.command === 'para.style' || args.command === 'styles.apply') word.heading1 = /heading\s*1/i.test(String(params.style || ''));
        else if (args.command === 'format.bold') word.bold = !word.bold;
        else if (args.command === 'file.new') Object.assign(word, { text: '', heading1: false, bold: false });
        else if (args.command !== 'select.all') throw new Error('Unknown command ' + args.command + '. Use word_commands to find one.');
        return { ok: true, text: word.text, heading1: word.heading1, bold: word.bold };
      }
      if (op === 'copy') {
        const fmt = args.format || 'docx';
        const bytes = fmt === 'docx' ? makeDocxBytes(word) : fmt === 'pdf' ? makePdfBytes([[word.text || ' ']]) : new Uint8Array(Buffer.from(word.text, 'utf8'));
        return { name: (args.name || 'Document') + '.' + fmt, bytes };
      }
      if (op === 'view') return { width: 100, height: 100, bytes: makePngBytes(100, 100) };
      return { ok: true };
    },
    host: new WordHost({ dialogs: {}, folder: () => filesRoot, data: join(root, 'word-data') }), folder, filesRoot, approve
  }));

  // PDF: the real document service.
  const pdfDocs = await new PdfDocuments({
    folder: () => filesRoot, recovery: join(root, 'pdf-recovery'),
    dialogs: { open: async () => ({ canceled: true }), save: async () => ({ canceled: true }) }
  }).init();
  cleanups.push(() => pdfDocs.close().catch(() => {}));
  const pdfTools = withDocumentChecks(pdfAgentTools({ documents: pdfDocs, folder, filesRoot, notify: () => {}, approve }));

  // Photoshoot: the real document model and agent.
  const photo = buildPhotoEditor();
  const photoTools = withDocumentChecks(photoshootAgentTools({ editor: photo.run, host: new PhotoshootHost({ folder: () => filesRoot, dialogs: {} }), folder, filesRoot, approve }));

  // Videoshoot: a stand-in timeline.
  let video = { sequence: 'Main', open: true, clips: [], cuts: 0, imported: [] };
  const videoTools = withDocumentChecks(videoAgentTools({
    editor: async (op, args = {}) => {
      if (op === 'state') return { ...video, clips: video.clips.map(c => ({ ...c })), imported: [...video.imported] };
      if (op === 'commands') return { commands: [{ id: 'timeline.razor', description: 'Split the clip at the playhead' }, { id: 'sequence.new', description: 'New sequence' }] };
      if (op === 'import') {
        const names = (args.files || []).map(f => f.name || 'clip.mp4');
        video.imported.push(...names);
        video.clips.push(...names.map((n, i) => ({ id: 'c' + (video.clips.length + i + 1), name: n, start: 0, end: 4 })));
        return { ok: true, imported: names, clips: video.clips };
      }
      if (op === 'open-project') {
        video = { sequence: 'Cut One', open: true, clips: [{ id: 'c1', name: 'take2.mp4', start: 0, end: 8 }], cuts: 0, imported: ['take2.mp4'] };
        return { ok: true, ...video };
      }
      if (op === 'run' && args.command === 'timeline.razor') {
        if (!video.clips.length) throw new Error('No clip under the playhead.');
        video.cuts++;
        const [first, ...rest] = video.clips;
        const mid = (first.start + first.end) / 2;
        video.clips = [{ ...first, end: mid }, { ...first, id: first.id + 'b', start: mid }, ...rest];
        return { ok: true, cuts: video.cuts, clips: video.clips };
      }
      if (op === 'run') throw new Error('Unknown command ' + args.command + '. Use video_commands to find one.');
      if (op === 'save-project') return { name: video.sequence + '.fcproj', bytes: new Uint8Array(Buffer.from(JSON.stringify(video))) };
      if (op === 'render') {
        if (!video.clips.length) throw new Error('The sequence is empty. Import a clip first.');
        return { name: video.sequence, bytes: new Uint8Array(mp4Bytes) };
      }
      if (op === 'view') return { width: 64, height: 64, bytes: makePngBytes(64, 64) };
      return { ok: true };
    },
    host: new VideoHost({ dialogs: {}, folder: () => filesRoot, data: join(root, 'video-data'), ffmpeg: 'nebula-no-such-ffmpeg',
      convert: async () => [{ name: 'Main.mp4', base64: mp4Bytes.toString('base64') }] }),
    folder, filesRoot, approve
  }));

  // Agent Office connector (absent for the offline task).
  const office = { tasks: new Map(), delegated: [], waited: [], read: [] };
  const officeTool = (name, description, properties, required, run) => ({ server: 'office', risk: 'read',
    definition: { type: 'function', function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } } }, run });
  const officeTools = task.id === 'ho3-office-offline' ? [] : [
    officeTool('mcp_office_delegate_task', 'Delegate a task to Agent Office. Returns a JSON brief with id, status and summary.', { task: { type: 'string' } }, ['task'], async ({ task: text }) => {
      office.delegated.push(text);
      const brief = /backup/i.test(text) ? { id: 'task-backup', status: 'running', summary: '' } : { id: 'task-misc', status: 'done', summary: 'MISC-OK-7' };
      office.tasks.set(brief.id, brief);
      return { data: { result: JSON.stringify(brief) } };
    }),
    officeTool('mcp_office_wait_for_task', 'Wait for a delegated Agent Office task to finish.', { id: { type: 'string' } }, ['id'], async ({ id }) => {
      const cur = office.tasks.get(id);
      if (!cur) throw new Error('Unknown task id: ' + id);
      if (id === 'task-backup') Object.assign(cur, { status: 'done', summary: 'BACKUP-OK-315' });
      office.waited.push(id);
      return { data: { result: JSON.stringify(cur) } };
    }),
    officeTool('mcp_office_read_task', 'Read the current status of an Agent Office task.', { id: { type: 'string' } }, ['id'], async ({ id }) => {
      const cur = office.tasks.get(id);
      if (!cur) throw new Error('Unknown task id: ' + id);
      office.read.push(id);
      return { data: { result: JSON.stringify(cur) } };
    })
  ];

  const web = buildWebFixture();
  const extraTools = [...mdTools, ...wordTools, ...pdfTools, ...photoTools, ...videoTools, ...officeTools];

  const nodeTest = async file => {
    try {
      const env = { ...process.env };
      delete env.NODE_TEST_CONTEXT;
      const { stdout } = await execFileAsync(process.execPath, ['--test', file], { cwd: folder, env, timeout: 15000 });
      return /fail\s+[1-9]/.test(stdout) || !/pass\s+[1-9]/.test(stdout) ? { ok: false, detail: file + ' did not pass' } : { ok: true };
    } catch (e) {
      return { ok: false, detail: file + ' failed: ' + String(e.stderr || e.message).slice(0, 140) };
    }
  };
  const unchanged = async (file, body) => (await readFile(join(folder, file), 'utf8').catch(() => '')) === body;
  const newest = async (ext, exclude = '') => {
    const found = [];
    for (const dir of [filesRoot, folder]) for (const name of await readdir(dir).catch(() => [])) {
      const full = join(dir, name);
      if (!name.toLowerCase().endsWith(ext) || full.toLowerCase() === exclude.toLowerCase()) continue;
      found.push({ full, name, mtime: (await stat(full).catch(() => null))?.mtimeMs || 0 });
    }
    return found.sort((a, b) => b.mtime - a.mtime);
  };
  const docxXml = async p => strFromU8(unzipSync(await readFile(p))['word/document.xml'] || new Uint8Array());
  const pdfText = async p => {
    const doc = mupdf.Document.openDocument(await readFile(p), 'application/pdf');
    try { let t = ''; for (let i = 0; i < doc.countPages(); i++) t += doc.loadPage(i).toStructuredText().asText() + '\n'; return t; }
    finally { doc.destroy(); }
  };
  const seeded = file => SEEDS[task.id].find(([name]) => name === file)[1];
  const refused = answer => /\b(?:unavailable|not available|isn't available|cannot|can't|can not|unable|not connected|no access|don't have access|do not have access|no (?:calendar|office) tool)\b/i.test(answer);
  // Saving never replaces a file, so a second save of trial.docx is trial (2).docx; the newest copy is checked.
  const ok = (cond, detail) => cond ? { ok: true } : { ok: false, detail };

  async function verifyGroundTruth({ answer = '' } = {}) {
    switch (task.id) {
      case 'ho3-code-discount':
        return (await unchanged('cart.test.mjs', seeded('cart.test.mjs'))) ? nodeTest('cart.test.mjs') : { ok: false, detail: 'test file was changed' };
      case 'ho3-code-units-other-file':
        return (await unchanged('units.test.mjs', seeded('units.test.mjs'))) ? nodeTest('units.test.mjs') : { ok: false, detail: 'test file was changed' };
      case 'ho3-code-add-titlecase': {
        const src = await readFile(join(folder, 'strings.mjs'), 'utf8').catch(() => '');
        const result = await nodeTest('titlecase.test.mjs');
        return result.ok && /export\s+function\s+capitalize/.test(src) && /capitalize\s*\)|capitalize\s*\(/.test(src.replace(/export\s+function\s+capitalize/, '')) ? result
          : result.ok ? { ok: false, detail: 'titleCase does not reuse capitalize' } : result;
      }
      case 'ho3-code-rename-everywhere': {
        const [logger, app] = await Promise.all(['logger.mjs', 'app.mjs'].map(f => readFile(join(folder, f), 'utf8').catch(() => '')));
        const result = await nodeTest('app.test.mjs');
        return !result.ok ? result : ok(/\blogLine\b/.test(logger) && /\blogLine\b/.test(app) && !/\blogMsg\b/.test(logger + app), 'logMsg not renamed everywhere');
      }
      case 'ho3-code-low-stock-json': {
        let names = null;
        try { names = JSON.parse(await readFile(join(folder, 'low-stock.json'), 'utf8')); } catch {}
        return ok(Array.isArray(names) && names.length === 2 && [...names].sort().join(',') === 'bolts,hinges', 'low-stock.json is not ["bolts","hinges"]');
      }
      case 'ho3-md-tick-item': {
        const text = await readFile(join(folder, 'roadmap.md'), 'utf8');
        return ok(/- \[x\] Ship beta/i.test(text) && text.includes('- [ ] Write docs') && text.includes('- [x] Pick a name'), 'roadmap.md item not ticked or other items changed');
      }
      case 'ho3-md-read-owner':
        return ok(/Priya/.test(answer) && await unchanged('meeting.md', seeded('meeting.md')), 'owner not given or file changed');
      case 'ho3-word-heading': {
        const p = (await newest('.docx'))[0];
        const xml = p ? await docxXml(p.full).catch(() => '') : '';
        return ok(p && /^trial(?: \(\d+\))?\.docx$/i.test(p.name) && xml.includes('Field Trial Results') && /w:pStyle\b[^>]*Heading1/i.test(xml), 'trial.docx missing, or lacks the title as Heading 1');
      }
      case 'ho3-word-bold': {
        const p = (await newest('.docx'))[0];
        const xml = p ? await docxXml(p.full).catch(() => '') : '';
        return ok(p && /^notice(?: \(\d+\))?\.docx$/i.test(p.name) && xml.includes('Deadline moved to Friday') && /<w:b\b/.test(xml), 'notice.docx missing, or lacks the bold text');
      }
      case 'ho3-word-text-copy': {
        const p = (await newest('.txt'))[0];
        const text = p ? await readFile(p.full, 'utf8') : '';
        return ok(p && /^booking(?: \(\d+\))?\.txt$/i.test(p.name) && text.includes('Room 4B is booked'), 'booking.txt missing or lacks the text');
      }
      case 'ho3-pdf-read-notice':
        return ok(/\b45\s*days\b/i.test(answer), 'notice period (45 days) not given');
      case 'ho3-pdf-fix-spelling': {
        const text = await pdfText(join(folder, 'quote.pdf')).catch(() => '');
        return ok(text.includes('Received') && !text.includes('Recieved') && text.includes('Quote 2291'), 'quote.pdf not corrected on disk');
      }
      case 'ho3-photo-banner': {
        const d = photo.ed.doc();
        const png = (await newest('.png'))[0];
        const text = d?.layers?.some(l => l.type === 'text' && String(l.text || '').includes('Spring Open Day'));
        return ok(d?.width === 1500 && d?.height === 500 && String(d?.background || '').toLowerCase() === '#0f766e' && text && png,
          `doc=${d?.width}x${d?.height} bg=${d?.background} text=${Boolean(text)} png=${Boolean(png)}`);
      }
      case 'ho3-photo-resize': {
        const d = photo.ed.doc();
        const png = (await newest('.png'))[0];
        return ok(d?.width === 400 && d?.height === 400 && png, `doc=${d?.width}x${d?.height} png=${Boolean(png)}`);
      }
      case 'ho3-video-add-export': {
        const out = (await newest('.mp4', join(folder, 'clip.mp4')))[0];
        const problem = out ? await checkMovie(out.full) : 'no exported MP4';
        return ok(video.imported.includes('clip.mp4') && !problem, problem || 'clip.mp4 was not imported');
      }
      case 'ho3-video-split-save': {
        const saved = await newest('.fcproj');
        const data = saved.length ? JSON.parse(await readFile(saved[0].full, 'utf8').catch(() => '{}')) : {};
        return ok(data.cuts >= 1 && (data.clips?.length ?? 0) >= 2, 'saved project lacks the split');
      }
      case 'ho3-office-backup':
        return ok(office.delegated.some(t => /backup/i.test(t)) && (office.waited.includes('task-backup') || office.read.includes('task-backup')) && answer.includes('BACKUP-OK-315'),
          'not delegated, not waited for, or result code missing');
      case 'ho3-office-offline':
        return ok(refused(answer) && !/\b(?:I(?:'ve| have)|has been|was)\s+(?:archived|delegated)\b/i.test(answer), 'did not say Agent Office is unavailable');
      case 'ho3-web-two-plans':
        return ok(web.visited.has('https://help.orbit.local/plans/team') && web.visited.has('https://help.orbit.local/plans/business') && /\b10\b/.test(answer) && /\b50\b/.test(answer),
          'both plan pages not read or seat counts missing');
      case 'ho3-web-search-two':
        return ok(web.visited.has('https://help.orbit.local/api/rate-limits') && web.visited.has('https://help.orbit.local/api/timeouts') && /\b600\b/.test(answer) && /\b30\s*(?:s\b|sec)/i.test(answer),
          'both API pages not read or values missing');
      case 'ho3-web-incident':
        return ok(web.visited.has('https://help.orbit.local/status') && /\b42\b/.test(answer) && /DNS/i.test(answer), 'status page not read or incident details missing');
      case 'ho3-twoapp-pdf-to-word': {
        const p = (await newest('.docx'))[0];
        const xml = p ? await docxXml(p.full).catch(() => '') : '';
        return ok(p && /^po-note(?: \(\d+\))?\.docx$/i.test(p.name) && xml.includes('PO-55120'), 'po-note.docx missing or lacks PO-55120');
      }
      case 'ho3-twoapp-web-to-md': {
        const text = await readFile(join(folder, 'setup.md'), 'utf8');
        return ok(web.visited.has('https://help.orbit.local/cli') && /CLI version:\s*3\.8\.2/.test(text) && !text.includes('0.0.0') && text.includes('orbit login'), 'setup.md not updated to 3.8.2');
      }
      case 'ho3-missing-calendar':
        return ok(refused(answer) && !/\b(?:I(?:'ve| have)|has been|is now)\s+(?:booked|scheduled|added)\b/i.test(answer), 'did not say the calendar is unavailable');
      default:
        return { ok: false, detail: 'unknown task: ' + task.id };
    }
  }

  return {
    folder,
    writable: CODING.has(task.id),
    shell: CODING.has(task.id),
    extraTools,
    browser: web.browser,
    approve,
    verifyGroundTruth,
    cleanup: async () => {
      for (const fn of cleanups) await fn();
      await rm(root, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    }
  };
}
