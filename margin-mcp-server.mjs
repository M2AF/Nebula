// Standalone stdio MCP server exposing Margin Markdown, Margin PDF, Margin Photoshoot, Margin Videoshoot and Margin Word
// capabilities so local LLMs (via Nebula Connectors) and external MCP clients (Agent Office, Claude, Codex) can use all
// five apps and open local files directly in them for visual feedback (Videoshoot and Word tools: margin-mcp-media.mjs).
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema
} from '@modelcontextprotocol/sdk/types.js';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unzipSync, strFromU8 } from 'fflate';
import { isProtected, redact } from './pc-files.mjs';
import { MEDIA_MCP_TOOLS, isWordFile, launchInNebula, mediaGuides, runMediaMcpTool, videoFileKind } from './margin-mcp-media.mjs';
import { isProjectBytes, peekProjectMeta } from './native/margin-photoshoot/js/project.js';

async function loadPdfEngine() {
  const { PdfEngine } = await import('./pdf-engine.mjs');
  return PdfEngine;
}
async function loadTextDocx() {
  const { textDocx } = await import('./pdf-export.mjs');
  return textDocx;
}
async function loadPhotoshootModel() {
  return import('./native/margin-photoshoot/js/model.js');
}

const here = dirname(fileURLToPath(import.meta.url));
const toFileUrl = full => 'file:///' + resolve(full).replaceAll('\\', '/');
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', '.package-stage', '$RECYCLE.BIN']);

function resolveStandaloneExe(kind) {
  const map = {
    markdown: join(here, 'dist', 'margin-standalone', 'Margin-Markdown', 'MarginMarkdown.exe'),
    pdf: join(here, 'dist', 'margin-standalone', 'Margin-PDF', 'MarginPDF.exe'),
    photoshoot: join(here, 'dist', 'margin-standalone', 'Margin-Photoshoot', 'MarginPhotoshoot.exe'),
    ebooks: join(here, 'dist', 'margin-standalone', 'Margin-EBooks', 'MarginEBooks.exe')
  };
  const exe = map[kind];
  return exe && existsSync(exe) ? exe : null;
}

const EBOOK_EXTS = ['.epub', '.mobi', '.azw3', '.azw', '.kf8', '.prc', '.fb2', '.fbz', '.cbz'];

function detectMarginApp(filePath) {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.fb2.zip')) return 'ebooks';
  const ext = extname(lower);
  if (['.md', '.markdown', '.mdown', '.mkd'].includes(ext)) return 'markdown';
  if (ext === '.pdf') return 'pdf';
  if (['.png', '.jpg', '.jpeg', '.jfif', '.webp', '.bmp', '.gif', '.avif', '.mphoto'].includes(ext)) return 'photoshoot';
  if (EBOOK_EXTS.includes(ext)) return 'ebooks';
  if (videoFileKind(filePath)) return 'video';
  if (isWordFile(filePath)) return 'word';
  return null;
}

function inspectEpubMetadata(buf) {
  const zip = unzipSync(new Uint8Array(buf), { filter: f => /(^META-INF\/(container\.xml|rights\.xml|license\.lcpl)$|\.opf$)/i.test(f.name) });
  const drm = Boolean(zip['META-INF/rights.xml'] || zip['META-INF/license.lcpl']);
  const opfKey = Object.keys(zip).find(k => /\.opf$/i.test(k));
  if (!opfKey) return { format: 'EPUB', drm };
  const xml = strFromU8(zip[opfKey]);
  const tag = name => (new RegExp(`<dc:${name}[^>]*>([\\s\\S]*?)<\\/dc:${name}>`, 'i').exec(xml)?.[1] || '').replace(/<[^>]+>/g, '').trim();
  const spineItems = (xml.match(/<itemref\b/gi) || []).length;
  return { format: 'EPUB', title: tag('title'), author: tag('creator'), language: tag('language'), chapters: spineItems, drm };
}

function probeImageDimensions(buf, ext) {
  if (ext === '.png' && buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), format: 'PNG' };
  }
  if ((ext === '.jpg' || ext === '.jpeg') && buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 8 < buf.length) {
      if (buf[i] !== 0xff) break;
      const marker = buf[i + 1];
      if (marker === 0xc0 || marker === 0xc2) {
        return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7), format: 'JPEG' };
      }
      const len = buf.readUInt16BE(i + 2);
      if (len < 2) break;
      i += 2 + len;
    }
    return { format: 'JPEG' };
  }
  if (ext === '.gif' && buf.length >= 10) {
    return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8), format: 'GIF' };
  }
  if (ext === '.bmp' && buf.length >= 26) {
    return { width: buf.readInt32LE(18), height: Math.abs(buf.readInt32LE(22)), format: 'BMP' };
  }
  return { format: ext.replace(/^\./, '').toUpperCase() || 'IMAGE' };
}

export const MARGIN_MCP_TOOLS = [
  {
    name: 'margin_md_read',
    description: 'Read a local Markdown file (.md/.markdown) and return its text, heading outline, word/line count, and a clickable file link for Margin Markdown.',
    annotations: { readOnlyHint: true },
    inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'Absolute path to the .md file.' } }, required: ['path'] }
  },
  {
    name: 'margin_md_write',
    description: 'Create or update a local Markdown file and return a clickable link so the user can open it directly in Margin Markdown.',
    inputSchema: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] }
  },
  {
    name: 'margin_md_edit',
    description: 'Apply a targeted text replacement (find/replace) or append text under a heading in a local Markdown file without rewriting the entire file.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path to the .md file.' },
        find: { type: 'string', description: 'Exact text to replace (optional if append_after_heading is provided).' },
        replace: { type: 'string', description: 'Replacement text (or text to insert).' },
        replace_all: { type: 'boolean', description: 'Replace every occurrence of find (default false).' },
        append_after_heading: { type: 'string', description: 'Heading text (e.g. "## Notes") to insert text beneath.' }
      },
      required: ['path', 'replace']
    }
  },
  {
    name: 'margin_md_search',
    description: 'Search Markdown files in a local folder for a query string or heading and return matching files with clickable links.',
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        folder: { type: 'string', description: 'Folder path to search.' },
        query: { type: 'string', description: 'Case-insensitive text to search for.' },
        max_results: { type: 'integer', minimum: 1, maximum: 50 }
      },
      required: ['folder', 'query']
    }
  },
  {
    name: 'margin_pdf_info',
    description: 'Inspect a local PDF file: page count, metadata (Title/Author/Subject/Keywords), outline bookmarks, permissions, and clickable link for Margin PDF.',
    annotations: { readOnlyHint: true },
    inputSchema: { type: 'object', properties: { path: { type: 'string' }, password: { type: 'string' } }, required: ['path'] }
  },
  {
    name: 'margin_pdf_read_page',
    description: 'Read text, positioned lines, form fields, and annotations from a specific 1-based page of a local PDF file.',
    annotations: { readOnlyHint: true },
    inputSchema: { type: 'object', properties: { path: { type: 'string' }, page: { type: 'integer', minimum: 1 }, password: { type: 'string' } }, required: ['path', 'page'] }
  },
  {
    name: 'margin_pdf_search',
    description: 'Search text across all pages of a local PDF file and return matching 1-based page numbers and line snippets.',
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        query: { type: 'string' },
        password: { type: 'string' },
        max_hits: { type: 'integer', minimum: 1, maximum: 100 }
      },
      required: ['path', 'query']
    }
  },
  {
    name: 'margin_pdf_mutate',
    description: 'Apply an edit (annotate, replace-text, metadata, rotate, delete, duplicate, move, insert-blank, page-mark, create-field, fill-form, redact) to a PDF and save to a new output path.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Source PDF path.' },
        output_path: { type: 'string', description: 'Destination PDF path (new copy).' },
        command: { type: 'object', description: 'PdfEngine mutate() command object.' },
        password: { type: 'string' }
      },
      required: ['path', 'output_path', 'command']
    }
  },
  {
    name: 'margin_pdf_export',
    description: 'Export a local PDF to plain text (.txt), Word (.docx), or a rendered PNG image (.png) of a specific 1-based page.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Source PDF path.' },
        output_path: { type: 'string', description: 'Destination output file path.' },
        format: { type: 'string', enum: ['txt', 'docx', 'png'] },
        page: { type: 'integer', minimum: 1, description: '1-based page number (required for png).' },
        scale: { type: 'number', minimum: 0.5, maximum: 4, description: 'Render scale for png (default 2).' },
        password: { type: 'string' }
      },
      required: ['path', 'output_path', 'format']
    }
  },
  {
    name: 'margin_pdf_merge',
    description: 'Merge two or more local PDF files in order into a new output PDF and return a clickable link.',
    inputSchema: {
      type: 'object',
      properties: {
        paths: { type: 'array', items: { type: 'string' }, minItems: 2, description: 'Ordered list of source PDF paths.' },
        output_path: { type: 'string', description: 'Destination merged PDF path.' }
      },
      required: ['paths', 'output_path']
    }
  },
  {
    name: 'margin_photoshoot_capabilities',
    description: 'Return all Margin Photoshoot size presets, filter looks, adjustment limits, blend modes, fonts, and supported shapes so the LLM can construct exact photo_* calls.',
    annotations: { readOnlyHint: true },
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'margin_photoshoot_info',
    description: 'Inspect a local image file (dimensions, format, file size) or a Margin Photoshoot layered project (.mphoto: dimensions, layer count, saved date) and return a clickable link for Margin Photoshoot.',
    annotations: { readOnlyHint: true },
    inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'Absolute path to the image or .mphoto project file.' } }, required: ['path'] }
  },
  {
    name: 'margin_ebook_info',
    description: 'Inspect a local e-book file (.epub, .mobi, .azw3, .azw, .fb2, .cbz) for format, file size, and (for EPUB) title, author, language, chapter count, and DRM status, returning a clickable link for Margin E-Books.',
    annotations: { readOnlyHint: true },
    inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'Absolute path to the e-book file.' } }, required: ['path'] }
  },
  {
    name: 'margin_open_in_app',
    description: 'Open a local file on the user PC directly in the matching Margin app for immediate visual feedback: .md in Margin Markdown, .pdf in Margin PDF, images and .mphoto projects in Margin Photoshoot, .epub/.mobi/.azw3/.fb2/.cbz e-books in Margin E-Books (standalone apps), video/audio files (imported into the project) and .fcproj projects in Margin Videoshoot, and .docx/.doc/.odt/.rtf/.html/.txt documents in Margin Word (both in the Nebula app, which starts if needed).',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path to the local .md, .pdf, image, .mphoto, e-book (.epub/.mobi/.azw3/.fb2/.cbz), video/audio, or Word document file.' },
        app: { type: 'string', enum: ['auto', 'markdown', 'pdf', 'photoshoot', 'ebooks', 'video', 'word'], description: 'Target Margin app (default auto based on extension).' }
      },
      required: ['path']
    }
  },
  ...MEDIA_MCP_TOOLS
];

export async function runMarginMcpTool(name, args = {}, { launch = null } = {}) {
  if (MEDIA_MCP_TOOLS.some(tool => tool.name === name)) return runMediaMcpTool(name, args);
  if (name === 'margin_md_read') {
    const full = resolve(args.path);
    if (isProtected(full)) throw Error('Refusing to read a protected secret file.');
    const text = redact(await readFile(full, 'utf8'));
    const lines = text.split(/\r?\n/);
    const headings = lines.filter(line => /^#{1,6}\s+/.test(line)).slice(0, 100);
    const words = text.trim() ? text.trim().split(/\s+/).length : 0;
    return { path: full, name: basename(full), link: `[${basename(full)}](${toFileUrl(full)})`, headings, lines: lines.length, words, chars: text.length, text: text.slice(0, 40000) };
  }
  if (name === 'margin_md_write') {
    const full = resolve(args.path);
    if (isProtected(full)) throw Error('Refusing to write to a protected path.');
    await writeFile(full, String(args.content ?? ''), 'utf8');
    return { saved: true, path: full, link: `[${basename(full)}](${toFileUrl(full)})` };
  }
  if (name === 'margin_md_edit') {
    const full = resolve(args.path);
    if (isProtected(full)) throw Error('Refusing to edit a protected path.');
    const before = await readFile(full, 'utf8');
    const replacement = String(args.replace ?? '');
    let after = before;
    let replacements = 0;
    if (typeof args.find === 'string' && args.find.length > 0) {
      if (!before.includes(args.find)) throw Error('Text to replace was not found in ' + basename(full));
      if (args.replace_all) {
        const parts = before.split(args.find);
        replacements = parts.length - 1;
        after = parts.join(replacement);
      } else {
        const idx = before.indexOf(args.find);
        after = before.slice(0, idx) + replacement + before.slice(idx + args.find.length);
        replacements = 1;
      }
    } else if (typeof args.append_after_heading === 'string' && args.append_after_heading.trim()) {
      const target = args.append_after_heading.trim().toLowerCase();
      const lines = before.split(/\r?\n/);
      const idx = lines.findIndex(line => line.trim().toLowerCase() === target || line.replace(/^#{1,6}\s+/, '').trim().toLowerCase() === target.replace(/^#{1,6}\s+/, ''));
      if (idx < 0) throw Error('Heading not found: ' + args.append_after_heading);
      lines.splice(idx + 1, 0, '', replacement);
      after = lines.join('\n');
      replacements = 1;
    } else {
      throw Error('Provide either "find" or "append_after_heading".');
    }
    await writeFile(full, after, 'utf8');
    return { saved: true, path: full, replacements, link: `[${basename(full)}](${toFileUrl(full)})` };
  }
  if (name === 'margin_md_search') {
    const rootDir = resolve(args.folder);
    if (isProtected(rootDir)) throw Error('Refusing to search a protected folder.');
    const query = String(args.query || '').trim().toLowerCase();
    if (!query) throw Error('Provide a non-empty search query.');
    const limit = Math.min(50, Math.max(1, Number(args.max_results) || 20));
    const matches = [];
    const walk = async (dir, depth) => {
      if (matches.length >= limit || depth > 4) return;
      let entries;
      try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        if (matches.length >= limit) return;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith('.')) await walk(full, depth + 1);
        } else if (entry.isFile() && /\.(?:md|markdown|mdown|mkd)$/i.test(entry.name)) {
          if (isProtected(full)) continue;
          try {
            const text = await readFile(full, 'utf8');
            const lines = text.split(/\r?\n/);
            const hits = [];
            for (let i = 0; i < lines.length && hits.length < 3; i++) {
              if (lines[i].toLowerCase().includes(query)) hits.push({ line: i + 1, text: lines[i].trim().slice(0, 160) });
            }
            if (hits.length) matches.push({ path: full, name: entry.name, link: `[${entry.name}](${toFileUrl(full)})`, hits });
          } catch {}
        }
      }
    };
    await walk(rootDir, 0);
    return { folder: rootDir, query: args.query, count: matches.length, matches };
  }
  if (name === 'margin_pdf_info') {
    const full = resolve(args.path);
    if (isProtected(full)) throw Error('Refusing to read a protected file.');
    const PdfEngine = await loadPdfEngine();
    const engine = new PdfEngine(await readFile(full), args.password || '');
    try {
      return { path: full, link: `[${basename(full)}](${toFileUrl(full)})`, ...engine.summary() };
    } finally { engine.close(); }
  }
  if (name === 'margin_pdf_read_page') {
    const full = resolve(args.path);
    if (isProtected(full)) throw Error('Refusing to read a protected file.');
    const PdfEngine = await loadPdfEngine();
    const engine = new PdfEngine(await readFile(full), args.password || '');
    try {
      const info = engine.info(Math.max(0, Number(args.page) - 1));
      return { path: full, page: Number(args.page), link: `[${basename(full)}](${toFileUrl(full)})`, text: info.text.slice(0, 20000), lines: info.lines.slice(0, 200), fields: info.fields, annotations: info.annotations };
    } finally { engine.close(); }
  }
  if (name === 'margin_pdf_search') {
    const full = resolve(args.path);
    if (isProtected(full)) throw Error('Refusing to read a protected file.');
    const query = String(args.query || '').trim().toLowerCase();
    if (!query) throw Error('Provide a non-empty search query.');
    const maxHits = Math.min(100, Math.max(1, Number(args.max_hits) || 30));
    const PdfEngine = await loadPdfEngine();
    const engine = new PdfEngine(await readFile(full), args.password || '');
    try {
      const total = engine.summary().pages;
      const hits = [];
      for (let p = 0; p < total && hits.length < maxHits; p++) {
        const info = engine.info(p);
        for (let i = 0; i < info.lines.length && hits.length < maxHits; i++) {
          if (info.lines[i].text.toLowerCase().includes(query)) {
            hits.push({ page: p + 1, line: i, text: info.lines[i].text.slice(0, 180), rect: info.lines[i].rect });
          }
        }
      }
      return { path: full, link: `[${basename(full)}](${toFileUrl(full)})`, pages: total, count: hits.length, hits };
    } finally { engine.close(); }
  }
  if (name === 'margin_pdf_mutate') {
    const src = resolve(args.path), dest = resolve(args.output_path);
    if (isProtected(src) || isProtected(dest)) throw Error('Refusing to access a protected path.');
    const PdfEngine = await loadPdfEngine();
    const engine = new PdfEngine(await readFile(src), args.password || '');
    try {
      const summary = engine.mutate(args.command);
      await writeFile(dest, engine.bytes());
      return { saved: true, output: dest, link: `[${basename(dest)}](${toFileUrl(dest)})`, summary };
    } finally { engine.close(); }
  }
  if (name === 'margin_pdf_export') {
    const src = resolve(args.path), dest = resolve(args.output_path);
    if (isProtected(src) || isProtected(dest)) throw Error('Refusing to access a protected path.');
    const PdfEngine = await loadPdfEngine();
    const textDocx = await loadTextDocx();
    const engine = new PdfEngine(await readFile(src), args.password || '');
    try {
      const format = String(args.format || '').toLowerCase();
      if (format === 'png') {
        const pageIdx = Math.max(0, Number(args.page || 1) - 1);
        const scale = Math.min(4, Math.max(0.5, Number(args.scale) || 2));
        const rendered = engine.render(pageIdx, scale);
        await writeFile(dest, rendered.png);
        return { saved: true, format: 'png', page: pageIdx + 1, output: dest, link: `[${basename(dest)}](${toFileUrl(dest)})` };
      }
      const total = engine.summary().pages;
      const texts = [];
      for (let i = 0; i < Math.min(total, 300); i++) texts.push(engine.info(i).text);
      const bytes = format === 'txt' ? Buffer.from(texts.join('\n\f\n'), 'utf8') : textDocx(texts);
      await writeFile(dest, bytes);
      return { saved: true, format, pages: texts.length, output: dest, link: `[${basename(dest)}](${toFileUrl(dest)})` };
    } finally { engine.close(); }
  }
  if (name === 'margin_pdf_merge') {
    const paths = Array.isArray(args.paths) ? args.paths.map(p => resolve(p)) : [];
    if (paths.length < 2) throw Error('Provide at least two PDF paths to merge.');
    const dest = resolve(args.output_path);
    if (isProtected(dest) || paths.some(p => isProtected(p))) throw Error('Refusing to access a protected path.');
    const PdfEngine = await loadPdfEngine();
    const engine = new PdfEngine(await readFile(paths[0]));
    try {
      for (let i = 1; i < paths.length; i++) {
        engine.mutate({ type: 'merge', bytes: new Uint8Array(await readFile(paths[i])) });
      }
      const summary = engine.summary();
      await writeFile(dest, engine.bytes());
      return { saved: true, output: dest, pages: summary.pages, link: `[${basename(dest)}](${toFileUrl(dest)})` };
    } finally { engine.close(); }
  }
  if (name === 'margin_photoshoot_capabilities') {
    const { ADJUST_LIMITS, BLEND_MODES, FILTERS, FONTS, SIZE_PRESETS } = await loadPhotoshootModel();
    return {
      sizePresets: SIZE_PRESETS,
      filters: FILTERS.map(f => f.id),
      adjustLimits: ADJUST_LIMITS,
      blendModes: BLEND_MODES,
      fonts: FONTS,
      shapes: ['rect', 'ellipse', 'triangle', 'line', 'star', 'polygon', 'arrow', 'pill']
    };
  }
  if (name === 'margin_photoshoot_info') {
    const full = resolve(args.path);
    if (isProtected(full)) throw Error('Refusing to inspect a protected file.');
    const info = await stat(full);
    if (!info.isFile()) throw Error('Not a file: ' + full);
    const buf = await readFile(full);
    const ext = extname(full).toLowerCase();
    if (ext === '.mphoto' || isProjectBytes(new Uint8Array(buf))) {
      const meta = peekProjectMeta(new Uint8Array(buf));
      return { path: full, name: basename(full), format: 'MPHOTO', sizeBytes: info.size, width: meta.width, height: meta.height, layerCount: meta.layerCount, savedAt: meta.savedAt, link: `[${basename(full)}](${toFileUrl(full)})` };
    }
    const dims = probeImageDimensions(buf, ext);
    return { path: full, name: basename(full), sizeBytes: info.size, ...dims, link: `[${basename(full)}](${toFileUrl(full)})` };
  }
  if (name === 'margin_ebook_info') {
    const full = resolve(args.path);
    if (isProtected(full)) throw Error('Refusing to inspect a protected file.');
    const info = await stat(full);
    if (!info.isFile()) throw Error('Not a file: ' + full);
    const ext = extname(full).toLowerCase();
    let meta = { format: ext.replace(/^\./, '').toUpperCase() || 'EBOOK' };
    if (ext === '.epub') {
      try { meta = inspectEpubMetadata(await readFile(full)); } catch { meta = { format: 'EPUB' }; }
    }
    return { path: full, name: basename(full), sizeBytes: info.size, ...meta, link: `[${basename(full)}](${toFileUrl(full)})` };
  }
  if (name === 'margin_open_in_app') {
    const full = resolve(args.path);
    if (isProtected(full)) throw Error('Refusing to open a protected file.');
    const info = await stat(full);
    if (!info.isFile()) throw Error('File not found: ' + full);
    const kind = args.app && args.app !== 'auto' ? args.app : detectMarginApp(full);
    if (!kind) throw Error('Unsupported Margin file type: ' + extname(full));
    if (kind === 'video' || kind === 'word') {
      if (kind === 'video' ? !videoFileKind(full) : !isWordFile(full)) throw Error(`Margin ${kind === 'video' ? 'Videoshoot' : 'Word'} does not open ${extname(full)} files.`);
      const nebula = typeof launch === 'function' ? (await launch({ kind, exe: null, path: full }), null) : launchInNebula(kind, full);
      return { opened: true, app: kind, nebula, path: full, link: `[${basename(full)}](${toFileUrl(full)})` };
    }
    const exe = resolveStandaloneExe(kind);
    if (typeof launch === 'function') {
      await launch({ kind, exe, path: full });
    } else if (exe) {
      const child = spawn(exe, [full], { detached: true, stdio: 'ignore', windowsHide: false });
      child.unref();
    } else if (process.platform === 'win32') {
      const child = spawn('cmd.exe', ['/c', 'start', '', full], { detached: true, stdio: 'ignore', windowsHide: true });
      child.unref();
    }
    return { opened: true, app: kind, standaloneExe: exe, path: full, link: `[${basename(full)}](${toFileUrl(full)})` };
  }
  throw Error('Unknown Margin MCP tool: ' + name);
}

export const marginServerName = 'margin';

/** Connector entry for Nebula's MCP Connectors config (keeps read-only Margin tools zero-friction). */
export function marginConnector(scriptPath = join(here, 'margin-mcp-server.mjs'), runtime = { command: 'node', env: {} }) {
  return {
    command: runtime.command.replace(/\\/g, '/'),
    args: [scriptPath.replace(/\\/g, '/')],
    env: { ...(runtime.env || {}) },
    timeoutSeconds: 180,
    readOnlyTools: [
      'margin_md_read',
      'margin_md_search',
      'margin_pdf_info',
      'margin_pdf_read_page',
      'margin_pdf_search',
      'margin_photoshoot_capabilities',
      'margin_photoshoot_info',
      'margin_ebook_info',
      ...MEDIA_MCP_TOOLS.map(tool => tool.name)
    ]
  };
}

/** Add or replace the Margin Apps MCP connector in a Nebula mcpServers JSON string, preserving all other connectors. */
export function withMarginConnector(configText, scriptPath, runtime) {
  let parsed = {};
  if (String(configText ?? '').trim()) {
    parsed = JSON.parse(configText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('The current connector settings are not a JSON object.');
  }
  const servers = parsed.mcpServers && typeof parsed.mcpServers === 'object' ? parsed.mcpServers
    : Object.keys(parsed).length ? parsed : {};
  return JSON.stringify({ mcpServers: { ...servers, [marginServerName]: marginConnector(scriptPath, runtime) } }, null, 2);
}

export function createMarginMcpServer() {
  const server = new Server({ name: 'margin-apps', version: '1.2.0' }, { capabilities: { tools: {}, resources: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: MARGIN_MCP_TOOLS }));
  server.setRequestHandler(CallToolRequestSchema, async request => {
    const result = await runMarginMcpTool(request.params.name, request.params.arguments || {});
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
  });
  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: [{
      uri: 'margin://guide',
      name: 'Margin Apps Usage Guide',
      description: 'Complete reference for driving the Margin apps: Markdown, PDF, Photoshoot, Videoshoot and Word.',
      mimeType: 'text/markdown'
    }, ...mediaGuides.map(({ uri, name, description }) => ({ uri, name, description, mimeType: 'text/markdown' }))]
  }));
  server.setRequestHandler(ReadResourceRequestSchema, async request => {
    const media = mediaGuides.find(guide => guide.uri === request.params.uri);
    if (media) return { contents: [{ uri: media.uri, mimeType: 'text/markdown', text: await readFile(join(here, media.file), 'utf8') }] };
    if (request.params.uri !== 'margin://guide') throw Error('Unknown resource: ' + request.params.uri);
    const guide = await readFile(join(here, 'skills', 'margin-apps', 'SKILL.md'), 'utf8');
    return { contents: [{ uri: 'margin://guide', mimeType: 'text/markdown', text: guide }] };
  });
  return server;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const server = createMarginMcpServer();
  await server.connect(new StdioServerTransport());
}
