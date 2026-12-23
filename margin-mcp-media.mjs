// Margin Videoshoot and Margin Word tools for the Margin MCP server (margin-mcp-server.mjs), so external agents
// (Agent Office, Claude, Codex) and Nebula connectors can work with both apps the way they can with Markdown, PDF and
// Photoshoot: search each editor's full command catalog, inspect video, audio, project and document files, and open
// files in the running Nebula app. Editing inside the editors is done by Gemma's video_* and word_* tools; the
// catalogs here use the same command ids and parameters, and the guides (margin://video-guide, margin://word-guide)
// are the same skills Gemma follows.
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { unzipSync, strFromU8 } from 'fflate';
import { isProtected, redact } from './pc-files.mjs';
import { marginShellArgs } from './margin-shell.mjs';
import { videoMediaExtensions } from './video-host.mjs';
import { wordExtensions } from './word-host.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const toFileUrl = full => 'file:///' + resolve(full).replaceAll('\\', '/');
const link = full => `[${basename(full)}](${toFileUrl(full)})`;
const MAX_DOCUMENT_BYTES = 256 * 1024 * 1024;

export const videoFileKind = path => {
  const ext = extname(path).slice(1).toLowerCase();
  return ext === 'fcproj' ? 'project' : videoMediaExtensions.includes(ext) ? 'media' : null;
};
export const isWordFile = path => wordExtensions.includes(extname(path).slice(1).toLowerCase());

const catalogs = {};
/** The editor's command catalog: commands.json in the app's skill folder, refreshed by the end-to-end checks. */
async function catalog(app) {
  catalogs[app] ??= JSON.parse(await readFile(join(here, 'skills', app === 'video' ? 'margin-video' : 'margin-word', 'commands.json'), 'utf8'));
  return catalogs[app];
}

/** Commands whose id, label, menu or parameters contain every word of `query` (all commands when empty). */
export async function searchCommands(app, query = '', limit = 40) {
  const words = String(query).toLowerCase().split(/\s+/).filter(Boolean), all = await catalog(app);
  const hits = all.filter(c => { const text = [c.id, c.label, [].concat(c.menu ?? []).join(' '), c.params].join(' ').toLowerCase(); return words.every(w => text.includes(w)); });
  const max = Math.min(200, Math.max(1, Number(limit) || 40));
  return { total: all.length, matches: hits.length, commands: hits.slice(0, max).map(({ id, label, menu, params }) => ({ id, label, menu, params })) };
}

async function probe(full) {
  try {
    const { stdout } = await promisify(execFile)('ffprobe', ['-v', 'error', '-show_entries', 'format=duration,format_name,bit_rate:stream=index,codec_type,codec_name,width,height,r_frame_rate,sample_rate,channels', '-of', 'json', full], { timeout: 30000, windowsHide: true });
    const info = JSON.parse(stdout);
    return {
      container: info.format?.format_name, durationSeconds: info.format?.duration ? Number(Number(info.format.duration).toFixed(3)) : undefined,
      streams: (info.streams || []).map(s => ({ type: s.codec_type, codec: s.codec_name, ...(s.width ? { width: s.width, height: s.height, fps: s.r_frame_rate } : {}), ...(s.sample_rate ? { sampleRate: Number(s.sample_rate), channels: s.channels } : {}) }))
    };
  } catch (error) {
    return { probe: error.code === 'ENOENT' ? 'Install FFmpeg (ffprobe) for duration and stream details.' : 'ffprobe could not read this file.' };
  }
}

/** Media file paths a saved project refers to, found anywhere in its JSON. */
function projectMedia(value, found = new Set()) {
  if (typeof value === 'string') { if (/^([A-Za-z]:[\\/]|\/|file:)/.test(value) && videoFileKind(value) === 'media') found.add(value); }
  else if (Array.isArray(value)) for (const v of value) projectMedia(v, found);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) projectMedia(v, found);
  return found;
}

const xmlText = xml => xml.replace(/<w:tab\/>/g, '\t').replace(/<w:br[^>]*\/>/g, '\n').replace(/<[^>]+>/g, '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/** Paragraphs (style and text), tables and pictures of a .docx body, read without Word. */
function readDocx(bytes) {
  const zip = unzipSync(new Uint8Array(bytes), { filter: f => /^(word\/document\.xml|docProps\/core\.xml|word\/(header|footer)\d*\.xml|word\/(foot|end)notes\.xml|word\/comments\.xml)$/.test(f.name) });
  const body = zip['word/document.xml'] ? strFromU8(zip['word/document.xml']) : '';
  if (!body) throw Error('This file has no Word document body (word/document.xml).');
  const paragraphs = [...body.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)].map(([p]) => ({
    style: /<w:pStyle w:val="([^"]+)"/.exec(p)?.[1] || 'Normal',
    text: [...p.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br[^>]*\/>/g)].map(m => m[1] !== undefined ? xmlText(m[1]) : m[0].startsWith('<w:tab') ? '\t' : '\n').join('')
  }));
  const core = zip['docProps/core.xml'] ? strFromU8(zip['docProps/core.xml']) : '';
  const count = name => Object.keys(zip).filter(n => new RegExp(`^word/${name}\\d*\\.xml$`).test(n)).length;
  return {
    title: xmlText(/<dc:title>([\s\S]*?)<\/dc:title>/.exec(core)?.[1] || ''), author: xmlText(/<dc:creator>([\s\S]*?)<\/dc:creator>/.exec(core)?.[1] || ''),
    paragraphs, tables: (body.match(/<w:tbl>/g) || []).length, pictures: (body.match(/<w:drawing[\s/>]|<v:imagedata/g) || []).length,
    headers: count('header'), footers: count('footer'), footnotes: zip['word/footnotes.xml'] ? Math.max(0, (strFromU8(zip['word/footnotes.xml']).match(/<w:footnote /g) || []).length - 2) : 0,
    comments: zip['word/comments.xml'] ? (strFromU8(zip['word/comments.xml']).match(/<w:comment /g) || []).length : 0,
    trackedChanges: (body.match(/<w:(ins|del) /g) || []).length, sections: (body.match(/<w:sectPr/g) || []).length,
    tableOfContents: /TOC \\/.test(body)
  };
}

function readOdt(bytes) {
  const zip = unzipSync(new Uint8Array(bytes), { filter: f => f.name === 'content.xml' });
  const xml = zip['content.xml'] ? strFromU8(zip['content.xml']) : '';
  if (!xml) throw Error('This file has no OpenDocument content.xml.');
  const paragraphs = [...xml.matchAll(/<text:(h|p)\b([^>]*)>([\s\S]*?)<\/text:\1>/g)].map(([, kind, attrs, inner]) => ({
    style: kind === 'h' ? 'Heading' + (/text:outline-level="(\d)"/.exec(attrs)?.[1] || '1') : 'Normal', text: xmlText(inner.replace(/<text:tab\/>/g, '\t'))
  }));
  return { paragraphs, tables: (xml.match(/<table:table /g) || []).length, pictures: (xml.match(/<draw:image /g) || []).length };
}

/** How another program launches Nebula: set by Nebula for its own connector, else the installed or built app. */
export function nebulaCommand(env = process.env) {
  if (env.NEBULA_APP_COMMAND) { const c = JSON.parse(env.NEBULA_APP_COMMAND); return { command: c.command, args: c.args || [], env: c.env || {} }; }
  const candidates = [
    env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs', 'Nebula', 'Nebula.exe'),
    join(here, 'dist', 'chat-workspace', 'Nebula-win32-x64', 'Nebula.exe')
  ].filter(Boolean);
  const exe = candidates.find(existsSync);
  return exe ? { command: exe, args: [], env: {} } : null;
}

export function launchInNebula(app, path, { spawnProcess = spawn, env = process.env } = {}) {
  const nebula = nebulaCommand(env);
  if (!nebula) throw Error('Nebula was not found on this PC. Open the file from Margin ' + (app === 'word' ? 'Word' : 'Videoshoot') + ' instead.');
  const childEnv = { ...env, ...nebula.env };
  delete childEnv.ELECTRON_RUN_AS_NODE; // the connector may run on Nebula's own Node; the app must start as an app
  const child = spawnProcess(nebula.command, [...nebula.args, ...marginShellArgs(app, path)], { detached: true, stdio: 'ignore', windowsHide: false, env: childEnv });
  child.unref?.();
  return nebula.command;
}

export const MEDIA_MCP_TOOLS = [
  {
    name: 'margin_video_commands',
    description: 'Search Margin Videoshoot\'s full editor command catalog (~750 commands: import, sequences, timeline placement, razor/trim/ripple, transitions, effects and keyframes, Lumetri colour, titles and shapes (graphics.*), captions, audio gain and mixing, markers, export). Returns ids, menus and exact parameters, the same ones Nebula\'s video_command tool runs. Read margin://video-guide for the production workflow.',
    annotations: { readOnlyHint: true },
    inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'Words that must all appear (for example "transition", "graphics text", "audio gain", "timeline place"). Empty lists everything.' }, limit: { type: 'number', description: 'Most results (default 40, max 200).' } } }
  },
  {
    name: 'margin_video_info',
    description: 'Inspect a local video, audio or image file (container, duration, streams via FFmpeg when installed) or a Margin Videoshoot project (.fcproj: format, size, media it uses and whether each is still on disk). Returns a clickable file link.',
    annotations: { readOnlyHint: true },
    inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'Absolute path to the file.' } }, required: ['path'] }
  },
  {
    name: 'margin_word_commands',
    description: 'Search Margin Word\'s full command catalog (~690 commands: typing, styles and headings, lists, tables, pictures, headers and footers, page numbers, table of contents, footnotes, comments, track changes, page setup, find and replace). Returns ids, ribbon locations and exact parameters, the same ones Nebula\'s word_command tool runs. Read margin://word-guide for the document-building workflow.',
    annotations: { readOnlyHint: true },
    inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'Words that must all appear (for example "heading", "table", "page number", "footnote"). Empty lists everything.' }, limit: { type: 'number', description: 'Most results (default 40, max 200).' } } }
  },
  {
    name: 'margin_word_read',
    description: 'Read a local document without opening it: .docx/.docm/.dotx (paragraphs with their styles, heading outline, tables, pictures, headers/footers, footnotes, comments, tracked changes, table of contents), .odt, or text formats (.md, .txt, .html, .tex, .rtf as raw text). Returns a clickable file link.',
    annotations: { readOnlyHint: true },
    inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'Absolute path to the document.' }, max_paragraphs: { type: 'number', description: 'Most paragraphs returned (default 400).' } }, required: ['path'] }
  }
];

export async function runMediaMcpTool(name, args = {}) {
  if (name === 'margin_video_commands') return searchCommands('video', args.query, args.limit);
  if (name === 'margin_word_commands') return searchCommands('word', args.query, args.limit);
  if (name === 'margin_video_info') {
    const full = resolve(String(args.path || ''));
    if (isProtected(full)) throw Error('Refusing to inspect a protected file.');
    const info = await stat(full);
    if (!info.isFile()) throw Error('Not a file: ' + full);
    const kind = videoFileKind(full);
    if (!kind) throw Error('Not a file Margin Videoshoot uses: ' + extname(full));
    const base = { path: full, name: basename(full), kind, sizeBytes: info.size, link: link(full) };
    if (kind === 'media') return { ...base, ...(await probe(full)) };
    if (info.size > 512 * 1024 * 1024) throw Error('This project is larger than Margin Videoshoot opens.');
    const project = JSON.parse(await readFile(full, 'utf8'));
    const media = [...projectMedia(project)].map(p => { const local = p.replace(/^file:\/\/\/?/, ''); return { path: local, onDisk: existsSync(local) }; });
    return { ...base, format: project.format, version: project.version ?? project.formatVersion, media };
  }
  if (name === 'margin_word_read') {
    const full = resolve(String(args.path || ''));
    if (isProtected(full)) throw Error('Refusing to read a protected file.');
    const info = await stat(full);
    if (!info.isFile()) throw Error('Not a file: ' + full);
    if (!isWordFile(full)) throw Error('Not a document Margin Word opens: ' + extname(full));
    if (info.size > MAX_DOCUMENT_BYTES) throw Error('This document is larger than Margin Word opens.');
    const ext = extname(full).slice(1).toLowerCase(), bytes = await readFile(full), max = Math.min(5000, Math.max(1, Number(args.max_paragraphs) || 400));
    const base = { path: full, name: basename(full), format: ext, sizeBytes: info.size, link: link(full) };
    if (['docx', 'docm', 'dotx', 'dotm'].includes(ext) || ['odt', 'ott'].includes(ext)) {
      const doc = ext.startsWith('o') ? readOdt(bytes) : readDocx(bytes), text = doc.paragraphs.map(p => p.text).join('\n');
      return { ...base, ...doc, words: text.trim() ? text.trim().split(/\s+/).length : 0,
        outline: doc.paragraphs.filter(p => /^(Heading\d|Title|Subtitle)$/i.test(p.style)).map(p => ({ style: p.style, text: redact(p.text) })).slice(0, 200),
        paragraphs: doc.paragraphs.slice(0, max).map(p => ({ style: p.style, text: redact(p.text) })), truncated: doc.paragraphs.length > max };
    }
    if (ext === 'doc') return { ...base, note: 'Legacy .doc is binary; open it with margin_open_in_app to read it in Margin Word.' };
    const text = redact(bytes.toString('utf8'));
    return { ...base, words: text.trim() ? text.trim().split(/\s+/).length : 0, text: text.slice(0, 60000), truncated: text.length > 60000 };
  }
  throw Error('Unknown Margin MCP tool: ' + name);
}

export const mediaGuides = [
  { uri: 'margin://video-guide', name: 'Margin Videoshoot Guide', description: 'How to build a finished video in Margin Videoshoot: import, timeline, transitions, titles, music, colour, captions, export.', file: 'skills/margin-video/SKILL.md' },
  { uri: 'margin://word-guide', name: 'Margin Word Guide', description: 'How to build a well-formed document in Margin Word: styles, headings, lists, tables, pictures, TOC, headers and footers, export.', file: 'skills/margin-word/SKILL.md' }
];
