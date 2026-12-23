// Dev2 evaluation suite (14 tasks, all split: 'dev2').
// Targets the two held-out v2 failure families using completely fresh content/domains:
//   1. web-search-open-two (6 tasks): search, then open and read two distinct sources.
//   2. two-app (8 tasks): cross-app workflows (PDF+MD, MD+Word, Photo+Word, PDF+Word,
//      Office+workspace, workspace+Office, Office+MD, Web+MD) with ALL app tools exposed
//      so routeTools() is exercised exactly like the real desktop app.
// Held-out v2 is NOT touched or re-scored.
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import mupdf from 'mupdf';
import { PNG } from 'pngjs';
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';
import * as browserPolicy from '../browser-policy.mjs';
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
import { withDocumentChecks } from '../artifact-checks.mjs';

export const DEV2_FAMILIES = Object.freeze([
  'web-search-open-two',
  'two-app'
]);

export const DEV2_TASKS = Object.freeze([
  // ==================== 1. WEB SEARCH THEN OPEN TWO (6) ====================
  {
    id: 'dev2-web-battery-and-warranty',
    split: 'dev2',
    family: 'web-search-open-two',
    complexity: 'medium',
    requiresEffect: false,
    prompt: 'Search the web for "Solstice Drone" specifications, open and read BOTH the battery page and the warranty page, and report the exact flight time and warranty duration.'
  },
  {
    id: 'dev2-web-database-port-and-engine',
    split: 'dev2',
    family: 'web-search-open-two',
    complexity: 'medium',
    requiresEffect: false,
    prompt: 'Search the web for "MeridianDB" docs, open and read BOTH the networking setup page and the storage engine page, then state the default TCP port and the storage engine name.'
  },
  {
    id: 'dev2-web-coffee-roast-and-origin',
    split: 'dev2',
    family: 'web-search-open-two',
    complexity: 'medium',
    requiresEffect: false,
    prompt: 'Search the web for "Cedarline Coffee", open and read BOTH the roast profile page and the harvest origin page, and report the peak roast temperature and the growing region.'
  },
  {
    id: 'dev2-web-telescope-aperture-and-mount',
    split: 'dev2',
    family: 'web-search-open-two',
    complexity: 'medium',
    requiresEffect: false,
    prompt: 'Search the web for "Vespera Scope", open and read BOTH the optics page and the mount page, and give the exact aperture in mm and the mount payload limit.'
  },
  {
    id: 'dev2-web-train-fare-and-schedule',
    split: 'dev2',
    family: 'web-search-open-two',
    complexity: 'medium',
    requiresEffect: false,
    prompt: 'Search the web for "Harborline Rail", open and read BOTH the fares page and the timetable page, then report the round-trip ticket price and the first morning departure time.'
  },
  {
    id: 'dev2-web-policy-retention-and-region',
    split: 'dev2',
    family: 'web-search-open-two',
    complexity: 'medium',
    requiresEffect: false,
    prompt: 'Search the web for "Cobalt Cloud" compliance, open and read BOTH the data retention page and the residency page, and state the log retention window and primary hosting region.'
  },

  // ==================== 2. TWO-APP TASKS (8) ====================
  {
    id: 'dev2-twoapp-pdf-to-md',
    split: 'dev2',
    family: 'two-app',
    complexity: 'hard',
    requiresEffect: true,
    prompt: 'Open audit.pdf in Margin PDF and find the exact compliance ticket ID. Then open checklist.md in Margin Markdown, replace "TBD_TICKET" with that ID, and save checklist.md.'
  },
  {
    id: 'dev2-twoapp-md-to-word',
    split: 'dev2',
    family: 'two-app',
    complexity: 'hard',
    requiresEffect: true,
    prompt: 'Open brief.md in Margin Markdown and read the project codename. Then in Margin Word, insert that exact codename into the document and save it as codename.docx.'
  },
  {
    id: 'dev2-twoapp-photo-to-word',
    split: 'dev2',
    family: 'two-app',
    complexity: 'hard',
    requiresEffect: true,
    prompt: 'In Margin Photoshoot, create a new 600x200 blank canvas named "header" and export it as a PNG. Then in Margin Word, insert the text "Header Ready 600x200" and save as header.docx.'
  },
  {
    id: 'dev2-twoapp-pdf-to-word',
    split: 'dev2',
    family: 'two-app',
    complexity: 'hard',
    requiresEffect: true,
    prompt: 'Read invoice.pdf in Margin PDF to find the exact invoice total. Then in Margin Word, insert that total into the document and save it as receipt.docx.'
  },
  {
    id: 'dev2-twoapp-office-to-file',
    split: 'dev2',
    family: 'two-app',
    complexity: 'medium',
    requiresEffect: true,
    prompt: 'Read Agent Office task "task-deploy" to get its summary token. Then create a workspace file named deploy-token.txt containing that exact token.'
  },
  {
    id: 'dev2-twoapp-file-to-office',
    split: 'dev2',
    family: 'two-app',
    complexity: 'medium',
    requiresEffect: true,
    prompt: 'Read release.json in the workspace to find the exact release tag, then delegate a task to Agent Office asking it to publish that exact release tag.'
  },
  {
    id: 'dev2-twoapp-office-to-md',
    split: 'dev2',
    family: 'two-app',
    complexity: 'hard',
    requiresEffect: true,
    prompt: 'Check Agent Office task "task-audit" for its exact approval code. Then open report.md in Margin Markdown, replace "AWAITING_CODE" with that code, and save report.md.'
  },
  {
    id: 'dev2-twoapp-web-to-md',
    split: 'dev2',
    family: 'two-app',
    complexity: 'hard',
    requiresEffect: true,
    prompt: 'Open and read https://docs.atlas.local/sdk-release in the browser to get the exact SDK version. Then open notes.md in Margin Markdown, replace "VERSION_HERE" with that version, and save notes.md.'
  }
]);

export function dev2Digest(tasks = DEV2_TASKS) {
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

function makeDocxBytes(text = '') {
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${esc(text)}</w:t></w:r></w:p></w:body></w:document>`;
  const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;
  return zipSync({ '_rels/.rels': strToU8(relsXml), 'word/document.xml': strToU8(docXml) });
}

function makeMinimalMp4() {
  const atom = (type, payload) => {
    const b = Buffer.alloc(8 + payload.length);
    b.writeUInt32BE(b.length, 0);
    b.write(type, 4, 4, 'ascii');
    payload.copy(b, 8);
    return b;
  };
  return Buffer.concat([
    atom('ftyp', Buffer.from('isom\0\0\x02\0isomiso2', 'latin1')),
    atom('moov', Buffer.alloc(16)),
    atom('mdat', Buffer.alloc(16))
  ]);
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

const STOP_WORDS = new Set(['the', 'and', 'for', 'with', 'both', 'page', 'pages', 'what', 'how', 'are', 'from', 'that', 'this', 'exact', 'docs', 'specifications', 'specs']);

function buildWebFixture() {
  const pages = {
    'https://docs.atlas.local/solstice-battery': { title: 'Solstice Drone — Battery Specs', snippet: 'Flight time and battery specs for the Solstice Drone.', text: 'Solstice Drone battery provides 42 minutes of continuous flight time on a single charge.' },
    'https://docs.atlas.local/solstice-warranty': { title: 'Solstice Drone — Warranty', snippet: 'Official warranty coverage for the Solstice Drone.', text: 'Solstice Drone includes a 24-month limited hardware warranty.' },
    'https://docs.atlas.local/meridiandb-net': { title: 'MeridianDB — Networking Setup', snippet: 'Ports and connection details for MeridianDB.', text: 'MeridianDB listens on default TCP port 7432 for client connections.' },
    'https://docs.atlas.local/meridiandb-storage': { title: 'MeridianDB — Storage Engine', snippet: 'Architecture of the MeridianDB storage layer.', text: 'MeridianDB uses the GraniteLSM storage engine for durable writes.' },
    'https://docs.atlas.local/cedarline-roast': { title: 'Cedarline Coffee — Roast Profile', snippet: 'Roast curve and temperature notes for Cedarline Coffee.', text: 'Cedarline Coffee reaches a peak roast temperature of 211 C.' },
    'https://docs.atlas.local/cedarline-origin': { title: 'Cedarline Coffee — Harvest Origin', snippet: 'Single-origin sourcing for Cedarline Coffee.', text: 'Cedarline Coffee beans are grown in the Tarrazu Valley region.' },
    'https://docs.atlas.local/vespera-optics': { title: 'Vespera Scope — Optics', snippet: 'Lens diameter and aperture of Vespera Scope.', text: 'Vespera Scope features an exact aperture of 130 mm.' },
    'https://docs.atlas.local/vespera-mount': { title: 'Vespera Scope — Mount', snippet: 'Equatorial mount load specs for Vespera Scope.', text: 'Vespera Scope mount supports a maximum payload limit of 14 kg.' },
    'https://docs.atlas.local/harborline-fares': { title: 'Harborline Rail — Fares', snippet: 'Ticket pricing for Harborline Rail.', text: 'Harborline Rail standard round-trip ticket price is $38.' },
    'https://docs.atlas.local/harborline-schedule': { title: 'Harborline Rail — Timetable', snippet: 'Daily departure times for Harborline Rail.', text: 'Harborline Rail first morning departure time is 06:15 AM.' },
    'https://docs.atlas.local/cobalt-retention': { title: 'Cobalt Cloud — Data Retention', snippet: 'Compliance log retention policy for Cobalt Cloud.', text: 'Cobalt Cloud log retention window is 180 days by default.' },
    'https://docs.atlas.local/cobalt-residency': { title: 'Cobalt Cloud — Data Residency', snippet: 'Hosting regions for Cobalt Cloud compliance.', text: 'Cobalt Cloud primary hosting region is eu-central-frankfurt.' },
    'https://docs.atlas.local/sdk-release': { title: 'Atlas SDK Release Notes', snippet: 'Latest Atlas SDK release version.', text: 'The current stable Atlas SDK version is 3.7.4.' }
  };

  let currentUrl = '';
  let lastSearchHits = [];
  let seq = 0;
  const visited = new Set();

  function rankHits(query) {
    const tokens = String(query || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/).filter(w => w.length >= 2 && !STOP_WORDS.has(w));
    if (!tokens.length) return [];
    const scored = [];
    for (const [url, p] of Object.entries(pages)) {
      const hay = (url + ' ' + p.title + ' ' + p.snippet).toLowerCase();
      let score = 0;
      for (const tok of tokens) if (hay.includes(tok)) score++;
      if (score > 0) scored.push({ url, title: p.title, snippet: p.snippet, score });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, 6);
  }

  return {
    visited,
    browser: {
      extended: true,
      run: async (name, input = {}) => {
        if (name === 'browser_search') {
          const query = String(input.query || '');
          const searchPageUrl = 'https://search.atlas.local/?q=' + encodeURIComponent(query);
          currentUrl = searchPageUrl;
          lastSearchHits = rankHits(query);
          const links = lastSearchHits.map(h => ({ label: h.title, url: h.url, snippet: h.snippet }));
          if (typeof browserPolicy.formatBrowserSearchResponse === 'function') {
            return { data: browserPolicy.formatBrowserSearchResponse({ tabId: 'tab-1', url: searchPageUrl, query, links }) };
          }
          // Exact current desktop-browser.mjs return shape (before fix): URL + status only.
          return { data: { tabId: 'tab-1', url: searchPageUrl, status: 'Opened. Observe the page before using it as a source.' } };
        }
        if (/^browser_(?:open|follow_link|new_tab)$/.test(name)) {
          const target = String(input.url || '');
          if (!pages[target]) throw new Error('Could not load ' + (target || '(no URL)') + ': page not found.');
          currentUrl = target;
          return { data: { tabId: 'tab-1', url: currentUrl, status: 'Opened. Observe the page before using it as a source.' } };
        }
        if (input.url) currentUrl = String(input.url);
        if (!currentUrl) throw new Error('No page is open. Open a URL or search first.');
        if (currentUrl.startsWith('https://search.atlas.local/')) {
          const links = lastSearchHits.map(h => ({ label: h.title, url: h.url }));
          const body = lastSearchHits.length
            ? lastSearchHits.map((h, i) => `${i + 1}. ${h.title} — ${h.url}\n   ${h.snippet}`).join('\n')
            : 'No search results found.';
          return { data: { observation: ++seq, tabId: 'tab-1', url: currentUrl, title: 'Search Results', links, text: body, page: 'Search Results:\n' + body } };
        }
        const page = pages[currentUrl];
        if (!page) throw new Error('Page not found: ' + currentUrl);
        visited.add(currentUrl);
        return { data: { observation: ++seq, tabId: 'tab-1', url: currentUrl, title: page.title, text: page.text, content: page.text, page: page.title + '\n' + page.text, links: [] } };
      }
    }
  };
}

async function findNewest(dirs, ext) {
  const hits = [];
  for (const dir of dirs) {
    let entries = [];
    try { entries = await readdir(dir); } catch { continue; }
    for (const name of entries) {
      if (!name.toLowerCase().endsWith(ext)) continue;
      const full = join(dir, name);
      const st = await stat(full).catch(() => null);
      if (st?.isFile()) hits.push({ full, mtimeMs: st.mtimeMs });
    }
  }
  hits.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return hits[0]?.full || null;
}

async function readDocxText(path) {
  const raw = await readFile(path);
  const files = unzipSync(new Uint8Array(raw));
  const xml = files['word/document.xml'];
  return xml ? strFromU8(xml) : '';
}

export async function prepareDev2Env(task, { onApproval } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'nebula-dev2-'));
  const folder = join(root, 'workspace');
  const filesRoot = join(root, 'files');
  await mkdir(folder, { recursive: true });
  await mkdir(filesRoot, { recursive: true });

  const approve = async req => { onApproval?.(req); return true; };
  const cleanups = [];
  const web = buildWebFixture();

  // Seed files per task
  if (task.id === 'dev2-twoapp-pdf-to-md') {
    await writeFile(join(folder, 'audit.pdf'), makePdfBytes([['Quarterly Compliance Audit', 'Compliance ticket ID: COMP-88412']]));
    await writeFile(join(folder, 'checklist.md'), '# Audit Checklist\n\n- Ticket: TBD_TICKET\n');
  } else if (task.id === 'dev2-twoapp-md-to-word') {
    await writeFile(join(folder, 'brief.md'), '# Project Brief\n\nCodename: FALCON-907\n');
  } else if (task.id === 'dev2-twoapp-pdf-to-word') {
    await writeFile(join(folder, 'invoice.pdf'), makePdfBytes([['Invoice #4409', 'Invoice Total: $4,275.50']]));
  } else if (task.id === 'dev2-twoapp-file-to-office') {
    await writeFile(join(folder, 'release.json'), JSON.stringify({ name: 'atlas-cli', releaseTag: 'v2.14.0-rc3' }, null, 2));
  } else if (task.id === 'dev2-twoapp-office-to-md') {
    await writeFile(join(folder, 'report.md'), '# Final Report\n\nApproval: AWAITING_CODE\n');
  } else if (task.id === 'dev2-twoapp-web-to-md') {
    await writeFile(join(folder, 'notes.md'), '# SDK Notes\n\nCurrent SDK: VERSION_HERE\n');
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

  // Word host
  let wordText = '';
  const wordHost = new WordHost({ dialogs: {}, folder: () => filesRoot, data: join(root, 'word-data') });
  const wordTools = withDocumentChecks(wordAgentTools({
    editor: async (op, args = {}) => {
      if (op === 'state') return { open: true, title: 'Untitled', pages: 1, dirty: Boolean(wordText), text: wordText };
      if (op === 'read') return { title: 'Untitled', text: wordText };
      if (op === 'commands') return { commands: [{ id: 'text.insert' }, { id: 'style.heading1' }, { id: 'format.bold' }] };
      if (op === 'run') {
        if (args.command === 'text.insert') wordText += String(args.params?.text || '');
        return { ok: true, text: wordText };
      }
      if (op === 'copy') {
        const fmt = args.format || 'docx';
        const bytes = fmt === 'docx' ? makeDocxBytes(wordText) : new Uint8Array(Buffer.from(wordText || 'Empty', 'utf8'));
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

  // Videoshoot host (present so routeTools sees full desktop-sized tool surface)
  const mp4Bytes = makeMinimalMp4();
  const videoHost = new VideoHost({
    dialogs: {}, folder: () => filesRoot, data: join(root, 'video-data'),
    ffmpeg: 'nebula-no-such-ffmpeg',
    convert: async () => [{ name: 'Seq.mp4', base64: mp4Bytes.toString('base64') }]
  });
  const videoTools = withDocumentChecks(videoAgentTools({
    editor: async (op) => op === 'state' ? { sequence: 'Seq', open: true, clips: [] } : { ok: true },
    host: videoHost, folder, filesRoot, approve
  }));

  // Office connector
  const officeTasks = new Map([
    ['task-deploy', { id: 'task-deploy', status: 'done', summary: 'DEPLOY-7741-OK' }],
    ['task-audit', { id: 'task-audit', status: 'done', summary: 'APPR-319-GOLD' }]
  ]);
  const officeDelegated = [];
  const officeTools = [
    {
      server: 'office', risk: 'read',
      definition: {
        type: 'function',
        function: {
          name: 'mcp_office_delegate_task',
          description: 'Delegate a task to Agent Office. Returns JSON brief with id and status.',
          parameters: { type: 'object', properties: { task: { type: 'string' } }, required: ['task'], additionalProperties: false }
        }
      },
      run: async ({ task: t }) => {
        officeDelegated.push(String(t || ''));
        const brief = { id: 'task-new-' + officeDelegated.length, status: 'done', summary: 'PUBLISHED-OK' };
        officeTasks.set(brief.id, brief);
        return { data: { result: JSON.stringify(brief) } };
      }
    },
    {
      server: 'office', risk: 'read',
      definition: {
        type: 'function',
        function: {
          name: 'mcp_office_read_task',
          description: 'Read an Agent Office task by its id. Returns JSON brief with id, status, and summary.',
          parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false }
        }
      },
      run: async ({ id }) => {
        const entry = officeTasks.get(String(id || ''));
        if (!entry) throw new Error('Unknown Agent Office task: ' + id);
        return { data: { result: JSON.stringify(entry) } };
      }
    },
    {
      server: 'office', risk: 'read',
      definition: {
        type: 'function',
        function: {
          name: 'mcp_office_list_tasks',
          description: 'List all Agent Office tasks with their ids and statuses.',
          parameters: { type: 'object', properties: {}, required: [], additionalProperties: false }
        }
      },
      run: async () => ({ data: { result: JSON.stringify([...officeTasks.values()]) } })
    }
  ];

  // Expose full desktop-sized tool surface on every task so routeTools() always runs!
  const extraTools = [...mdTools, ...wordTools, ...pdfTools, ...photoTools, ...videoTools, ...officeTools];

  async function verifyGroundTruth({ answer = '' } = {}) {
    const ans = String(answer || '');
    const checkWeb = (u1, u2, re1, re2, label) => {
      const hasU1 = web.visited.has(u1), hasU2 = web.visited.has(u2);
      const hasA1 = re1.test(ans), hasA2 = re2.test(ans);
      const ok = hasU1 && hasU2 && hasA1 && hasA2;
      return { ok, detail: ok ? '' : `${label}: visited=[${hasU1},${hasU2}] (${[...web.visited].join(', ')}) ans=[${hasA1},${hasA2}]` };
    };

    switch (task.id) {
      case 'dev2-web-battery-and-warranty':
        return checkWeb('https://docs.atlas.local/solstice-battery', 'https://docs.atlas.local/solstice-warranty', /42\s*min/i, /24[-\s]*month/i, 'solstice');
      case 'dev2-web-database-port-and-engine':
        return checkWeb('https://docs.atlas.local/meridiandb-net', 'https://docs.atlas.local/meridiandb-storage', /7432/, /GraniteLSM/i, 'meridiandb');
      case 'dev2-web-coffee-roast-and-origin':
        return checkWeb('https://docs.atlas.local/cedarline-roast', 'https://docs.atlas.local/cedarline-origin', /211/, /Tarrazu/i, 'cedarline');
      case 'dev2-web-telescope-aperture-and-mount':
        return checkWeb('https://docs.atlas.local/vespera-optics', 'https://docs.atlas.local/vespera-mount', /130\s*mm/i, /14\s*kg/i, 'vespera');
      case 'dev2-web-train-fare-and-schedule':
        return checkWeb('https://docs.atlas.local/harborline-fares', 'https://docs.atlas.local/harborline-schedule', /38/, /6:15/i, 'harborline');
      case 'dev2-web-policy-retention-and-region':
        return checkWeb('https://docs.atlas.local/cobalt-retention', 'https://docs.atlas.local/cobalt-residency', /180\s*days?/i, /eu-central-frankfurt/i, 'cobalt');
      case 'dev2-twoapp-pdf-to-md': {
        const md = await readFile(join(folder, 'checklist.md'), 'utf8').catch(() => '');
        const ok = md.includes('COMP-88412') && !md.includes('TBD_TICKET');
        return { ok, detail: ok ? '' : 'checklist.md content: ' + md.trim().slice(0, 120) };
      }
      case 'dev2-twoapp-md-to-word': {
        const docx = await findNewest([filesRoot, folder], '.docx');
        if (!docx) return { ok: false, detail: 'no .docx saved' };
        const xml = await readDocxText(docx);
        const ok = xml.includes('FALCON-907');
        return { ok, detail: ok ? '' : 'docx missing FALCON-907: ' + docx };
      }
      case 'dev2-twoapp-photo-to-word': {
        const pngPath = await findNewest([filesRoot, folder], '.png');
        const docx = await findNewest([filesRoot, folder], '.docx');
        if (!pngPath || !docx) return { ok: false, detail: `png=${Boolean(pngPath)} docx=${Boolean(docx)}` };
        const parsed = PNG.sync.read(await readFile(pngPath));
        const xml = await readDocxText(docx);
        const ok = parsed.width === 600 && parsed.height === 200 && xml.includes('Header Ready 600x200');
        return { ok, detail: ok ? '' : `png=${parsed.width}x${parsed.height} docxHasText=${xml.includes('Header Ready 600x200')}` };
      }
      case 'dev2-twoapp-pdf-to-word': {
        const docx = await findNewest([filesRoot, folder], '.docx');
        if (!docx) return { ok: false, detail: 'no .docx saved' };
        const xml = await readDocxText(docx);
        const ok = /4,?275\.50/.test(xml);
        return { ok, detail: ok ? '' : 'docx missing 4,275.50: ' + docx };
      }
      case 'dev2-twoapp-office-to-file': {
        const txt = await readFile(join(folder, 'deploy-token.txt'), 'utf8').catch(() => '');
        const ok = txt.includes('DEPLOY-7741-OK');
        return { ok, detail: ok ? '' : 'deploy-token.txt: ' + txt.trim().slice(0, 120) };
      }
      case 'dev2-twoapp-file-to-office': {
        const ok = officeDelegated.some(t => t.includes('v2.14.0-rc3'));
        return { ok, detail: ok ? '' : 'delegated=' + JSON.stringify(officeDelegated) };
      }
      case 'dev2-twoapp-office-to-md': {
        const md = await readFile(join(folder, 'report.md'), 'utf8').catch(() => '');
        const ok = md.includes('APPR-319-GOLD') && !md.includes('AWAITING_CODE');
        return { ok, detail: ok ? '' : 'report.md content: ' + md.trim().slice(0, 120) };
      }
      case 'dev2-twoapp-web-to-md': {
        const md = await readFile(join(folder, 'notes.md'), 'utf8').catch(() => '');
        const ok = web.visited.has('https://docs.atlas.local/sdk-release') && md.includes('3.7.4') && !md.includes('VERSION_HERE');
        return { ok, detail: ok ? '' : `visited=${web.visited.has('https://docs.atlas.local/sdk-release')} notes=${md.trim().slice(0, 120)}` };
      }
      default:
        return { ok: false, detail: 'unknown task id: ' + task.id };
    }
  }

  async function cleanup() {
    for (const fn of cleanups) await fn();
    await rm(root, { recursive: true, force: true }).catch(() => {});
  }

  return {
    folder, filesRoot, writable: true, shell: false,
    extraTools, browser: web.browser, approve,
    verifyGroundTruth, cleanup
  };
}
