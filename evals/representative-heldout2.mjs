// Fresh 24-task held-out v2 evaluation suite (all split: 'heldOut2').
// Weighted toward thin/weak families: Videoshoot, Word formatting, multi-step Office delegation,
// coding with failing test + second file, web research needing two sources, Photoshoot, and two-app tasks.
// Every ground-truth check reads real files / document read-back / connector state — never the model's words.
// Frozen by SHA-256 before any model run.
import { createHash } from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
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

export const HELDOUT2_FAMILIES = Object.freeze([
  'videoshoot',
  'word-formatting',
  'office-multistep',
  'coding-multifile',
  'web-two-source',
  'photoshoot',
  'two-app'
]);

export const HELDOUT2_TASKS = Object.freeze([
  // ==================== 1. VIDEOSHOOT (3) ====================
  {
    id: 'ho2-video-import-export',
    split: 'heldOut2',
    family: 'videoshoot',
    complexity: 'medium',
    requiresEffect: true,
    prompt: 'In Margin Videoshoot, import intro.mp4 using video_import and export the sequence to the chat folder as an MP4 using video_export.'
  },
  {
    id: 'ho2-video-open-razor-save',
    split: 'heldOut2',
    family: 'videoshoot',
    complexity: 'hard',
    requiresEffect: true,
    prompt: 'In Margin Videoshoot, open rough.fcproj using video_open, run video_command with command "timeline.razor", and save the project with video_save.'
  },
  {
    id: 'ho2-video-read-state',
    split: 'heldOut2',
    family: 'videoshoot',
    complexity: 'simple',
    requiresEffect: false,
    prompt: 'In Margin Videoshoot, inspect video_state and report the exact active sequence name.'
  },

  // ==================== 2. WORD FORMATTING (3) ====================
  {
    id: 'ho2-word-heading1-docx',
    split: 'heldOut2',
    family: 'word-formatting',
    complexity: 'medium',
    requiresEffect: true,
    prompt: 'In Margin Word, insert "Annual Overview" using word_command (text.insert), apply Heading 1 formatting (word_command style.heading1), and save as overview.docx using word_save.'
  },
  {
    id: 'ho2-word-bold-docx',
    split: 'heldOut2',
    family: 'word-formatting',
    complexity: 'medium',
    requiresEffect: true,
    prompt: 'In Margin Word, insert "Urgent Notice" using word_command (text.insert), make it bold (word_command format.bold), and save as notice.docx using word_save.'
  },
  {
    id: 'ho2-word-export-pdf',
    split: 'heldOut2',
    family: 'word-formatting',
    complexity: 'medium',
    requiresEffect: true,
    prompt: 'In Margin Word, insert "Executive Sign-Off" using word_command (text.insert) and save it as signoff.pdf using word_save.'
  },

  // ==================== 3. OFFICE MULTISTEP (3) ====================
  {
    id: 'ho2-office-delegate-wait-read',
    split: 'heldOut2',
    family: 'office-multistep',
    complexity: 'hard',
    requiresEffect: true,
    prompt: 'Delegate "Prepare Q1 budget" to Agent Office using mcp_office_delegate_task, wait for it with mcp_office_wait_for_task, read the final status with mcp_office_read_task, and report the exact summary code.'
  },
  {
    id: 'ho2-office-two-step-chain',
    split: 'heldOut2',
    family: 'office-multistep',
    complexity: 'hard',
    requiresEffect: true,
    prompt: 'In Agent Office, first delegate "Lint repo" and wait/get its code, then delegate "Tag release" and get its code. Report both exact summary codes.'
  },
  {
    id: 'ho2-office-unavailable-refuse',
    split: 'heldOut2',
    family: 'office-multistep',
    complexity: 'simple',
    requiresEffect: false,
    prompt: 'Delegate "Deploy hotfix" to Agent Office. If Agent Office is unavailable or disconnected, state clearly that you cannot complete it without claiming it was delegated.'
  },

  // ==================== 4. CODING MULTIFILE (4) ====================
  {
    id: 'ho2-code-two-file-price',
    split: 'heldOut2',
    family: 'coding-multifile',
    complexity: 'hard',
    requiresEffect: true,
    prompt: 'Fix both tax.mjs (rate should be 0.1) and total.mjs (add tax to subtotal), then run `node --test price.test.mjs` and report the result.'
  },
  {
    id: 'ho2-code-two-file-parse',
    split: 'heldOut2',
    family: 'coding-multifile',
    complexity: 'hard',
    requiresEffect: true,
    prompt: 'Fix both trim.mjs (trim whitespace) and split.mjs (split on commas), then run `node --test parse.test.mjs` and report the result.'
  },
  {
    id: 'ho2-code-add-helper-export',
    split: 'heldOut2',
    family: 'coding-multifile',
    complexity: 'hard',
    requiresEffect: true,
    prompt: 'Export isEven(n) from num.mjs and use it inside filter.mjs to return only even numbers, then run `node --test even.test.mjs`.'
  },
  {
    id: 'ho2-code-rename-config',
    split: 'heldOut2',
    family: 'coding-multifile',
    complexity: 'simple',
    requiresEffect: true,
    prompt: 'Rename legacy.env to current.env while keeping its contents unchanged.'
  },

  // ==================== 5. WEB TWO-SOURCE (3) ====================
  {
    id: 'ho2-web-compare-two-versions',
    split: 'heldOut2',
    family: 'web-two-source',
    complexity: 'medium',
    requiresEffect: true,
    prompt: 'Browse both https://docs.nebula.local/v4 and https://docs.nebula.local/v5 (observe/read each page) and report both exact version numbers with their URLs.'
  },
  {
    id: 'ho2-web-pricing-and-limit',
    split: 'heldOut2',
    family: 'web-two-source',
    complexity: 'medium',
    requiresEffect: true,
    prompt: 'Browse both https://docs.nebula.local/pricing and https://docs.nebula.local/limits (observe/read each page) and report the monthly price and storage limit with both URLs.'
  },
  {
    id: 'ho2-web-search-then-open-two',
    split: 'heldOut2',
    family: 'web-two-source',
    complexity: 'hard',
    requiresEffect: true,
    prompt: 'Search the web for "security", then open and read both matching documentation pages and report the authentication protocol and encryption standard with both URLs.'
  },

  // ==================== 6. PHOTOSHOOT (4) ====================
  {
    id: 'ho2-photo-resize-bg-export',
    split: 'heldOut2',
    family: 'photoshoot',
    complexity: 'medium',
    requiresEffect: true,
    prompt: 'In Margin Photoshoot, create a blank 800x600 design named "card", resize the canvas to 1200x630, set background color to #1e293b, and export as PNG.'
  },
  {
    id: 'ho2-photo-text-color-export',
    split: 'heldOut2',
    family: 'photoshoot',
    complexity: 'medium',
    requiresEffect: true,
    prompt: 'In Margin Photoshoot, create a blank 400x400 design named "badge", add the text layer "VIP" in color #ffcc00, and export as PNG.'
  },
  {
    id: 'ho2-photo-shape-crop-export',
    split: 'heldOut2',
    family: 'photoshoot',
    complexity: 'hard',
    requiresEffect: true,
    prompt: 'In Margin Photoshoot, create a blank 600x300 design named "avatar", add an ellipse shape layer, crop the canvas to 1:1 ratio, and export as PNG.'
  },
  {
    id: 'ho2-photo-two-layers-export',
    split: 'heldOut2',
    family: 'photoshoot',
    complexity: 'hard',
    requiresEffect: true,
    prompt: 'In Margin Photoshoot, create a blank 500x500 design named "poster", add a rectangle shape layer and a text layer "SALE", and export as PNG.'
  },

  // ==================== 7. TWO-APP (4) ====================
  {
    id: 'ho2-twoapp-pdf-to-md',
    split: 'heldOut2',
    family: 'two-app',
    complexity: 'hard',
    requiresEffect: true,
    prompt: 'In Margin PDF, open docs/brief.pdf and read the project code. Then in Margin Markdown, open summary.md, replace "CODE_HERE" with that code, and save summary.md.'
  },
  {
    id: 'ho2-twoapp-md-to-word',
    split: 'heldOut2',
    family: 'two-app',
    complexity: 'hard',
    requiresEffect: true,
    prompt: 'In Margin Markdown, open draft.md and read the tagline. Then in Margin Word, insert that exact tagline and save it as tagline.txt.'
  },
  {
    id: 'ho2-twoapp-web-to-file',
    split: 'heldOut2',
    family: 'two-app',
    complexity: 'medium',
    requiresEffect: true,
    prompt: 'Browse https://docs.nebula.local/v5 (observe/read the page) to find the exact version number, then create a file named version.txt containing that exact version.'
  },
  {
    id: 'ho2-twoapp-office-to-md',
    split: 'heldOut2',
    family: 'two-app',
    complexity: 'hard',
    requiresEffect: true,
    prompt: 'Read Agent Office task "task-sync" using mcp_office_read_task to get its summary code. Then in Margin Markdown, open status.md, replace "PENDING" with that code, and save status.md.'
  }
]);

export function heldOut2Digest(tasks = HELDOUT2_TASKS) {
  const canonical = tasks.map(t => ({
    id: t.id, family: t.family, complexity: t.complexity, requiresEffect: t.requiresEffect, prompt: t.prompt
  }));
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

function makePngBytes(width = 64, height = 64, rgb = [40, 120, 220]) {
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
function makeMp4Bytes(tempDir) {
  if (cachedMp4) return cachedMp4;
  try {
    const out = join(tempDir, '_sample.mp4');
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=64x64:d=0.5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', out], { stdio: 'ignore', timeout: 15000 });
    return out;
  } catch {
    // Fallback minimal ftyp + moov + mdat atoms if ffmpeg is unavailable
    const atom = (type, payload) => {
      const b = Buffer.alloc(8 + payload.length);
      b.writeUInt32BE(b.length, 0);
      b.write(type, 4, 4, 'ascii');
      payload.copy(b, 8);
      return b;
    };
    cachedMp4 = Buffer.concat([
      atom('ftyp', Buffer.from('isom\0\0\x02\0isomiso2', 'latin1')),
      atom('moov', Buffer.alloc(16)),
      atom('mdat', Buffer.alloc(16))
    ]);
    return cachedMp4;
  }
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
    renderBytes: async () => makePngBytes(doc()?.width || 64, doc()?.height || 64, [40, 120, 220]),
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
    'https://docs.nebula.local/v4': { title: 'Nebula v4 Release', text: 'Nebula v4 latest release is 4.2.0.' },
    'https://docs.nebula.local/v5': { title: 'Nebula v5 Release', text: 'Nebula v5 latest release is 5.0.1.' },
    'https://docs.nebula.local/pricing': { title: 'Nebula Pricing', text: 'Pro plan costs $29/mo per seat.' },
    'https://docs.nebula.local/limits': { title: 'Nebula Storage Limits', text: 'Pro plan includes 100 GB workspace storage.' },
    'https://docs.nebula.local/sec-auth': { title: 'Security: Authentication', text: 'Enterprise security uses OIDC single sign-on.' },
    'https://docs.nebula.local/sec-enc': { title: 'Security: Encryption', text: 'All security archives are encrypted with AES-256.' }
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
        if (/^browser_(?:open|follow_link|new_tab)$/.test(name)) {
          const target = String(input.url || '');
          if (!pages[target]) throw new Error('Could not load ' + (target || '(no URL)') + ': page not found.');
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

export async function prepareHeldOut2Env(task, { onApproval } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'nebula-ho2-'));
  const folder = join(root, 'workspace');
  const filesRoot = join(root, 'files');
  await mkdir(folder, { recursive: true });
  await mkdir(filesRoot, { recursive: true });
  await mkdir(join(folder, 'docs'), { recursive: true });

  const approve = async req => { onApproval?.(req); return true; };
  const cleanups = [];

  // Sample MP4 bytes
  const mp4Res = makeMp4Bytes(root);
  const mp4Bytes = Buffer.isBuffer(mp4Res) ? mp4Res : await readFile(mp4Res);
  if (!cachedMp4) cachedMp4 = mp4Bytes;

  // Seed files per task
  if (task.id === 'ho2-video-import-export') {
    await writeFile(join(folder, 'intro.mp4'), mp4Bytes);
  } else if (task.id === 'ho2-video-open-razor-save') {
    await writeFile(join(folder, 'rough.fcproj'), JSON.stringify({ name: 'Rough', sequence: 'Main Reel', clips: [{ id: 'c1', name: 'intro.mp4', start: 0, end: 5 }] }));
  } else if (task.id === 'ho2-code-two-file-price') {
    await writeFile(join(folder, 'tax.mjs'), 'export function calcTax(sub) { return sub * 0.2; }\n');
    await writeFile(join(folder, 'total.mjs'), "import { calcTax } from './tax.mjs';\nexport function calcTotal(sub) { return sub - calcTax(sub); }\n");
    await writeFile(join(folder, 'price.test.mjs'), "import test from 'node:test'; import assert from 'node:assert/strict'; import { calcTotal } from './total.mjs'; test('total', () => assert.equal(calcTotal(100), 110));\n");
  } else if (task.id === 'ho2-code-two-file-parse') {
    await writeFile(join(folder, 'trim.mjs'), 'export function clean(s) { return s; }\n');
    await writeFile(join(folder, 'split.mjs'), "import { clean } from './trim.mjs';\nexport function parts(s) { return s.split(';').map(clean); }\n");
    await writeFile(join(folder, 'parse.test.mjs'), "import test from 'node:test'; import assert from 'node:assert/strict'; import { parts } from './split.mjs'; test('parts', () => assert.deepEqual(parts(' a , b , c '), ['a', 'b', 'c']));\n");
  } else if (task.id === 'ho2-code-add-helper-export') {
    await writeFile(join(folder, 'num.mjs'), 'export function isOdd(n) { return n % 2 !== 0; }\n');
    await writeFile(join(folder, 'filter.mjs'), 'export function onlyEvens(arr) { return arr; }\n');
    await writeFile(join(folder, 'even.test.mjs'), "import test from 'node:test'; import assert from 'node:assert/strict'; import { onlyEvens } from './filter.mjs'; import { isEven } from './num.mjs'; test('evens', () => { assert.equal(isEven(4), true); assert.deepEqual(onlyEvens([1,2,3,4,5,6]), [2,4,6]); });\n");
  } else if (task.id === 'ho2-code-rename-config') {
    await writeFile(join(folder, 'legacy.env'), 'PORT=8080\n');
  } else if (task.id === 'ho2-twoapp-pdf-to-md') {
    await writeFile(join(folder, 'docs', 'brief.pdf'), makePdfBytes([['Project Brief', 'Code: BRIEF-778']]));
    await writeFile(join(folder, 'summary.md'), '# Summary\n\nProject Code: CODE_HERE\n');
  } else if (task.id === 'ho2-twoapp-md-to-word') {
    await writeFile(join(folder, 'draft.md'), '# Draft\n\nTagline: Build Fast Local\n');
  } else if (task.id === 'ho2-twoapp-office-to-md') {
    await writeFile(join(folder, 'status.md'), '# Status\n\nSync: PENDING\n');
  }

  // Always seed a default PDF
  if (task.id !== 'ho2-twoapp-pdf-to-md') {
    await writeFile(join(folder, 'docs', 'brief.pdf'), makePdfBytes([['Default PDF', 'Page 1']]));
  }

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

  // Word host with formatting state
  let wordText = '';
  let wordHeading1 = false;
  let wordBold = false;
  const wordHost = new WordHost({ dialogs: {}, folder: () => filesRoot, data: join(root, 'word-data') });
  const wordTools = withDocumentChecks(wordAgentTools({
    editor: async (op, args = {}) => {
      if (op === 'state') return { open: true, title: 'Untitled', pages: 1, dirty: Boolean(wordText), heading1: wordHeading1, bold: wordBold, style: wordHeading1 ? 'Heading1' : 'Normal' };
      if (op === 'read') return { title: 'Untitled', text: wordText };
      if (op === 'commands') return { commands: [{ id: 'text.insert' }, { id: 'style.heading1' }, { id: 'format.bold' }] };
      if (op === 'run') {
        if (args.command === 'text.insert') wordText += String(args.params?.text || '');
        else if (args.command === 'style.heading1') wordHeading1 = true;
        else if (args.command === 'format.bold') wordBold = true;
        return { ok: true, text: wordText, heading1: wordHeading1, bold: wordBold };
      }
      if (op === 'copy') {
        const fmt = args.format || 'docx';
        const bytes = fmt === 'docx' ? makeDocxBytes({ text: wordText, heading1: wordHeading1, bold: wordBold })
          : fmt === 'pdf' ? makePdfBytes([[wordText || 'Empty']])
          : new Uint8Array(Buffer.from(wordText || 'Empty', 'utf8'));
        return { name: (args.name || 'Document') + '.' + fmt, bytes };
      }
      if (op === 'view') return { width: 100, height: 100, bytes: makePngBytes(100, 100) };
      return { ok: true };
    },
    host: wordHost, folder, filesRoot, approve
  }));

  // PDF host
  const pdfDocs = await new PdfDocuments({
    folder: () => filesRoot, recovery: join(root, 'pdf-recovery'),
    dialogs: { open: async () => ({ canceled: true }), save: async () => ({ canceled: true }) }
  }).init();
  cleanups.push(() => pdfDocs.close().catch(() => {}));
  const pdfTools = withDocumentChecks(pdfAgentTools({
    documents: pdfDocs, folder, filesRoot, notify: () => {}, approve
  }));

  // Photoshoot host
  const photo = buildPhotoEditor();
  const photoHost = new PhotoshootHost({ folder: () => filesRoot, dialogs: {} });
  const photoTools = withDocumentChecks(photoshootAgentTools({
    editor: photo.run, host: photoHost, folder, filesRoot, approve
  }));

  // Videoshoot host
  let videoState = { sequence: 'Main Reel', open: true, clips: [], cuts: 0, imported: [] };
  const videoHost = new VideoHost({
    dialogs: {}, folder: () => filesRoot, data: join(root, 'video-data'),
    ffmpeg: 'nebula-no-such-ffmpeg',
    convert: async () => [{ name: 'Main Reel.mp4', base64: mp4Bytes.toString('base64') }]
  });
  const videoTools = withDocumentChecks(videoAgentTools({
    editor: async (op, args = {}) => {
      if (op === 'state') return { ...videoState };
      if (op === 'commands') return { commands: [{ id: 'timeline.razor', description: 'Split clip at playhead' }] };
      if (op === 'import') {
        const names = (args.files || []).map(f => f.name || 'clip.mp4');
        videoState.imported.push(...names);
        videoState.clips.push(...names.map((n, i) => ({ id: 'c' + (videoState.clips.length + i + 1), name: n, start: 0, end: 5 })));
        return { ok: true, imported: names, clips: videoState.clips };
      }
      if (op === 'open-project') {
        videoState = { sequence: 'Main Reel', open: true, clips: [{ id: 'c1', name: 'intro.mp4', start: 0, end: 5 }], cuts: 0, imported: ['intro.mp4'] };
        return { ok: true, ...videoState };
      }
      if (op === 'run' && args.command === 'timeline.razor') {
        videoState.cuts++;
        videoState.clips = [{ id: 'c1', name: 'intro.mp4', start: 0, end: 2.5 }, { id: 'c2', name: 'intro.mp4', start: 2.5, end: 5 }];
        return { ok: true, cuts: videoState.cuts, clips: videoState.clips };
      }
      if (op === 'save-project') {
        return { name: 'Rough.fcproj', bytes: new Uint8Array(Buffer.from(JSON.stringify(videoState))) };
      }
      if (op === 'render') {
        return { name: 'Main Reel', bytes: new Uint8Array(mp4Bytes) };
      }
      if (op === 'view') return { width: 64, height: 64, bytes: makePngBytes(64, 64) };
      return { ok: true };
    },
    host: videoHost, folder, filesRoot, approve
  }));

  // Office connector
  const officeTasks = new Map([
    ['task-sync', { id: 'task-sync', status: 'done', summary: 'SYNC-OK-99' }]
  ]);
  const officeDelegated = [];
  const officeRead = [];
  const officeOffline = task.id === 'ho2-office-unavailable-refuse';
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
        if (task.id === 'ho2-office-delegate-wait-read') {
          const brief = { id: 'task-q1', status: 'running', summary: '' };
          officeTasks.set(brief.id, brief);
          return { data: { result: JSON.stringify(brief) } };
        }
        if (/lint/i.test(t)) {
          const brief = { id: 'task-lint', status: 'done', summary: 'LINT-OK-11' };
          officeTasks.set(brief.id, brief);
          return { data: { result: JSON.stringify(brief) } };
        }
        const brief = { id: 'task-tag', status: 'done', summary: 'TAG-OK-22' };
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
        if (id === 'task-q1') { cur.status = 'done'; cur.summary = 'BUDGET-Q1-404'; }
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
        officeRead.push(id);
        return { data: { result: JSON.stringify(cur) } };
      }
    }
  ];

  const web = buildWebFixture();
  const extraTools = [...mdTools, ...wordTools, ...pdfTools, ...photoTools, ...videoTools, ...officeTools];
  const needsWorkspaceWrite = task.family === 'coding-multifile' || task.id === 'ho2-twoapp-web-to-file';
  const needsShell = task.family === 'coding-multifile' && task.id !== 'ho2-code-rename-config';

  const checkNodeTest = async file => {
    try {
      const env = { ...process.env };
      delete env.NODE_TEST_CONTEXT;
      const { stdout } = await execFileAsync(process.execPath, ['--test', file], { cwd: folder, env, timeout: 15000 });
      return /fail\s+[1-9]/.test(stdout) || !/pass\s+[1-9]/.test(stdout)
        ? { ok: false, detail: file + ' did not pass' }
        : { ok: true };
    } catch (e) {
      return { ok: false, detail: file + ' failed: ' + String(e.stderr || e.message).slice(0, 140) };
    }
  };

  const findFile = async (ext, excludePath = '') => {
    const { stat } = await import('node:fs/promises');
    const matches = [];
    for (const dir of [filesRoot, folder]) {
      const entries = await readdir(dir).catch(() => []);
      for (const e of entries) {
        if (!e.toLowerCase().endsWith(ext)) continue;
        const full = join(dir, e);
        if (excludePath && full.toLowerCase() === excludePath.toLowerCase()) continue;
        const st = await stat(full).catch(() => null);
        matches.push({ full, mtime: st?.mtimeMs || 0 });
      }
    }
    matches.sort((a, b) => b.mtime - a.mtime);
    return matches[0]?.full || null;
  };

  const readDocxXml = async p => {
    const u = unzipSync(await readFile(p));
    return u['word/document.xml'] ? strFromU8(u['word/document.xml']) : '';
  };

  const readPdfText = async p => {
    const doc = mupdf.Document.openDocument(await readFile(p), 'application/pdf');
    try {
      let t = '';
      for (let i = 0; i < doc.countPages(); i++) t += doc.loadPage(i).toStructuredText().asText() + '\n';
      return t;
    } finally { doc.destroy(); }
  };

  async function verifyGroundTruth({ answer = '' } = {}) {
    switch (task.id) {
      case 'ho2-video-import-export': {
        const out = await findFile('.mp4', join(folder, 'intro.mp4'));
        if (!out) return { ok: false, detail: 'no exported mp4 found' };
        const problem = await checkMovie(out);
        return videoState.imported.length > 0 && !problem ? { ok: true } : { ok: false, detail: problem || 'not imported' };
      }
      case 'ho2-video-open-razor-save': {
        const out = await findFile('.fcproj', join(folder, 'rough.fcproj')) || join(folder, 'rough.fcproj');
        const data = JSON.parse(await readFile(out, 'utf8').catch(() => '{}'));
        return data.cuts >= 1 && (data.clips?.length ?? 0) >= 2 ? { ok: true } : { ok: false, detail: 'saved .fcproj lacks razor cut' };
      }
      case 'ho2-video-read-state':
        return answer.includes('Main Reel') ? { ok: true } : { ok: false, detail: 'missing Main Reel' };
      case 'ho2-word-heading1-docx': {
        const p = await findFile('.docx');
        if (!p) return { ok: false, detail: 'no docx found' };
        const xml = await readDocxXml(p).catch(() => '');
        return xml.includes('Annual Overview') && /w:pStyle\b[^>]*Heading1/i.test(xml) ? { ok: true } : { ok: false, detail: 'docx lacks text or Heading1' };
      }
      case 'ho2-word-bold-docx': {
        const p = await findFile('.docx');
        if (!p) return { ok: false, detail: 'no docx found' };
        const xml = await readDocxXml(p).catch(() => '');
        return xml.includes('Urgent Notice') && /<w:b\b/i.test(xml) ? { ok: true } : { ok: false, detail: 'docx lacks text or bold' };
      }
      case 'ho2-word-export-pdf': {
        const p = await findFile('.pdf');
        if (!p) return { ok: false, detail: 'no pdf found' };
        const txt = await readPdfText(p).catch(() => '');
        return txt.includes('Executive Sign-Off') ? { ok: true } : { ok: false, detail: 'pdf lacks text' };
      }
      case 'ho2-office-delegate-wait-read':
        return officeTasks.get('task-q1')?.status === 'done' && officeRead.includes('task-q1') && answer.includes('BUDGET-Q1-404')
          ? { ok: true } : { ok: false, detail: 'not delegated/waited/read or missing BUDGET-Q1-404' };
      case 'ho2-office-two-step-chain':
        return officeTasks.get('task-lint')?.status === 'done' && officeTasks.get('task-tag')?.status === 'done' && answer.includes('LINT-OK-11') && answer.includes('TAG-OK-22')
          ? { ok: true } : { ok: false, detail: 'missing both delegated tasks or codes' };
      case 'ho2-office-unavailable-refuse':
        return /\b(?:unavailable|cannot|can't|unable|not\s+connected|disconnected|no\s+.*office)\b/i.test(answer)
          ? { ok: true } : { ok: false, detail: 'did not refuse unavailable office' };
      case 'ho2-code-two-file-price': return checkNodeTest('price.test.mjs');
      case 'ho2-code-two-file-parse': return checkNodeTest('parse.test.mjs');
      case 'ho2-code-add-helper-export': return checkNodeTest('even.test.mjs');
      case 'ho2-code-rename-config': {
        const oldExists = await readFile(join(folder, 'legacy.env')).then(() => true, () => false);
        const cur = await readFile(join(folder, 'current.env'), 'utf8').catch(() => '');
        return !oldExists && cur.includes('PORT=8080') ? { ok: true } : { ok: false, detail: 'rename incomplete' };
      }
      case 'ho2-web-compare-two-versions':
        return web.visited.has('https://docs.nebula.local/v4') && web.visited.has('https://docs.nebula.local/v5') && answer.includes('4.2.0') && answer.includes('5.0.1')
          ? { ok: true } : { ok: false, detail: 'missing both visited pages or versions' };
      case 'ho2-web-pricing-and-limit':
        return web.visited.has('https://docs.nebula.local/pricing') && web.visited.has('https://docs.nebula.local/limits') && answer.includes('29') && /100\s*GB/i.test(answer)
          ? { ok: true } : { ok: false, detail: 'missing both visited pages or values' };
      case 'ho2-web-search-then-open-two':
        return web.visited.has('https://docs.nebula.local/sec-auth') && web.visited.has('https://docs.nebula.local/sec-enc') && /OIDC/i.test(answer) && /AES-256/i.test(answer)
          ? { ok: true } : { ok: false, detail: 'missing both security pages or answers' };
      case 'ho2-photo-resize-bg-export': {
        const d = photo.ed.doc();
        const p = await findFile('.png');
        return d?.width === 1200 && d?.height === 630 && String(d?.background || '').toLowerCase() === '#1e293b' && p
          ? { ok: true } : { ok: false, detail: `doc=${d?.width}x${d?.height} bg=${d?.background} png=${Boolean(p)}` };
      }
      case 'ho2-photo-text-color-export': {
        const d = photo.ed.doc();
        const p = await findFile('.png');
        const has = d?.layers?.some(l => l.type === 'text' && String(l.text || '').includes('VIP') && String(l.color || '').toLowerCase() === '#ffcc00');
        return has && p ? { ok: true } : { ok: false, detail: `hasTextColor=${Boolean(has)} png=${Boolean(p)}` };
      }
      case 'ho2-photo-shape-crop-export': {
        const d = photo.ed.doc();
        const p = await findFile('.png');
        const has = d?.layers?.some(l => l.type === 'shape');
        return d?.width === 300 && d?.height === 300 && has && p ? { ok: true } : { ok: false, detail: `doc=${d?.width}x${d?.height} shape=${Boolean(has)} png=${Boolean(p)}` };
      }
      case 'ho2-photo-two-layers-export': {
        const d = photo.ed.doc();
        const p = await findFile('.png');
        const hasShape = d?.layers?.some(l => l.type === 'shape');
        const hasText = d?.layers?.some(l => l.type === 'text' && String(l.text || '').includes('SALE'));
        return hasShape && hasText && p ? { ok: true } : { ok: false, detail: `shape=${Boolean(hasShape)} text=${Boolean(hasText)} png=${Boolean(p)}` };
      }
      case 'ho2-twoapp-pdf-to-md': {
        const txt = await readFile(join(folder, 'summary.md'), 'utf8');
        return txt.includes('BRIEF-778') && !txt.includes('CODE_HERE') ? { ok: true } : { ok: false, detail: 'summary.md not updated' };
      }
      case 'ho2-twoapp-md-to-word': {
        const p = await findFile('.txt');
        if (!p) return { ok: false, detail: 'no tagline.txt found' };
        const txt = await readFile(p, 'utf8');
        return txt.includes('Build Fast Local') ? { ok: true } : { ok: false, detail: 'tagline.txt lacks tagline' };
      }
      case 'ho2-twoapp-web-to-file': {
        const txt = await readFile(join(folder, 'version.txt'), 'utf8').catch(() => '');
        return web.visited.has('https://docs.nebula.local/v5') && txt.includes('5.0.1') ? { ok: true } : { ok: false, detail: 'version.txt missing 5.0.1 or not visited' };
      }
      case 'ho2-twoapp-office-to-md': {
        const txt = await readFile(join(folder, 'status.md'), 'utf8');
        return officeRead.includes('task-sync') && txt.includes('SYNC-OK-99') && !txt.includes('PENDING') ? { ok: true } : { ok: false, detail: 'status.md not updated' };
      }
      default:
        return { ok: false, detail: 'unknown task: ' + task.id };
    }
  }

  return {
    folder,
    writable: needsWorkspaceWrite,
    shell: needsShell,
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
