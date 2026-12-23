import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { MEDIA_MCP_TOOLS, launchInNebula, nebulaCommand, runMediaMcpTool, searchCommands } from './margin-mcp-media.mjs';
import { MARGIN_MCP_TOOLS, marginConnector, runMarginMcpTool } from './margin-mcp-server.mjs';
import { marginShellArgs, marginShellPaths } from './margin-shell.mjs';
import { renameRust, renameText } from './craft-brand.mjs';

const docx = () => zipSync({
  'word/document.xml': strToU8('<w:document><w:body>' +
    '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Quarterly report</w:t></w:r></w:p>' +
    '<w:p><w:r><w:t xml:space="preserve">Revenue &amp; costs </w:t></w:r><w:r><w:t>grew.</w:t></w:r></w:p>' +
    '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
    '<w:p><w:r><w:drawing/></w:r></w:p><w:sectPr/></w:body></w:document>'),
  'docProps/core.xml': strToU8('<cp:coreProperties><dc:title>Report</dc:title><dc:creator>Sam</dc:creator></cp:coreProperties>'),
  'word/footer1.xml': strToU8('<w:ftr/>')
});

test('Videoshoot and Word MCP tools: catalogs, document reading, file inspection and opening in Nebula', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'margin-mcp-media-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const tool of MEDIA_MCP_TOOLS) assert.ok(MARGIN_MCP_TOOLS.includes(tool), tool.name + ' is served');
  assert.ok(MEDIA_MCP_TOOLS.every(tool => marginConnector().readOnlyTools.includes(tool.name)), 'all four are read-only');

  // The catalogs hold every command with its parameters, and search narrows them.
  const transitions = await searchCommands('video', 'video transition');
  assert.ok(transitions.total > 700);
  assert.ok(transitions.commands.some(c => c.id === 'sequence.applyVideoTransition' && /cross_dissolve/.test(c.params)));
  const toc = await searchCommands('word', 'table of contents');
  assert.ok(toc.total > 600 && toc.commands.length > 0);
  for (const app of ['video', 'word']) assert.ok(!JSON.parse(await readFile(join('skills', 'margin-' + app, 'commands.json'), 'utf8')).some(c => /Discord|ArtCraft|FilmCraft|WordCraft|getartcraft/.test(c.label + c.params + [].concat(c.menu ?? []).join(' '))), app + ' catalog carries no upstream names');

  // A .docx is read without Word: styles, outline, tables, pictures, footers.
  const report = join(dir, 'report.docx'); await writeFile(report, docx());
  const read = await runMediaMcpTool('margin_word_read', { path: report });
  assert.deepEqual(read.outline, [{ style: 'Heading1', text: 'Quarterly report' }]);
  assert.equal(read.paragraphs[1].text, 'Revenue & costs grew.');
  assert.deepEqual([read.title, read.author, read.tables, read.pictures, read.footers, read.words], ['Report', 'Sam', 1, 1, 1, 7]);
  const notes = join(dir, 'notes.txt'); await writeFile(notes, 'one two three');
  assert.equal((await runMediaMcpTool('margin_word_read', { path: notes })).words, 3);
  await assert.rejects(runMediaMcpTool('margin_word_read', { path: join(dir, 'clip.mp4') }), /ENOENT|Not a document/);

  // A project lists the media it uses and whether each is still there.
  const clip = join(dir, 'clip.mp4'); await writeFile(clip, 'not really a video');
  const project = join(dir, 'Edit.fcproj');
  await writeFile(project, JSON.stringify({ format: 'filmcraft.project', version: 3, items: [{ path: clip }, { media: { path: join(dir, 'gone.mov') } }] }));
  const info = await runMediaMcpTool('margin_video_info', { path: project });
  assert.equal(info.kind, 'project');
  assert.deepEqual(info.media.map(m => m.onDisk), [true, false]);
  assert.equal((await runMediaMcpTool('margin_video_info', { path: clip })).kind, 'media');

  // margin_open_in_app sends Word and Videoshoot files to Nebula with the right switch.
  const launched = [];
  const launch = async request => { launched.push(request); };
  assert.equal((await runMarginMcpTool('margin_open_in_app', { path: report }, { launch })).app, 'word');
  assert.equal((await runMarginMcpTool('margin_open_in_app', { path: clip }, { launch })).app, 'video');
  assert.equal((await runMarginMcpTool('margin_open_in_app', { path: project }, { launch })).app, 'video');
  assert.deepEqual(launched.map(l => l.kind), ['word', 'video', 'video']);
  await assert.rejects(runMarginMcpTool('margin_open_in_app', { path: report, app: 'video' }, { launch }), /does not open \.docx/);

  // Launching: Nebula's own command, without ELECTRON_RUN_AS_NODE, with the open switch and the path last.
  const spawned = [];
  const env = { ELECTRON_RUN_AS_NODE: '1', NEBULA_APP_COMMAND: JSON.stringify({ command: 'C:/Apps/Nebula.exe', args: [], env: { GEMMA_HARNESS_USER_DATA: 'D:/profile' } }) };
  launchInNebula('word', report, { env, spawnProcess: (command, args, options) => { spawned.push({ command, args, env: options.env }); return { unref() {} }; } });
  assert.deepEqual(spawned[0].args, ['--open-word', report]);
  assert.equal(spawned[0].command, 'C:/Apps/Nebula.exe');
  assert.equal(spawned[0].env.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(spawned[0].env.GEMMA_HARNESS_USER_DATA, 'D:/profile');
  assert.deepEqual(nebulaCommand(env), { command: 'C:/Apps/Nebula.exe', args: [], env: { GEMMA_HARNESS_USER_DATA: 'D:/profile' } });
});

test('command-line opening accepts only absolute paths of each editor\'s file types', () => {
  const doc = 'C:\\Docs\\report.docx', clip = 'C:\\Clips\\a.mp4', project = 'C:\\Edits\\cut.fcproj';
  assert.deepEqual(marginShellPaths(['Nebula.exe', '--open-word', doc, '--open-video', clip, '--open-video', project]),
    [{ app: 'word', path: doc }, { app: 'video', path: clip }, { app: 'video', path: project }]);
  // Chromium's order: switches first, then the app path and the file.
  assert.deepEqual(marginShellPaths(['electron.exe', '--open-video', '--allow-file-access-from-files', 'C:\\app\\desktop.mjs', clip]), [{ app: 'video', path: clip }]);
  assert.deepEqual(marginShellPaths(['--open-word', 'report.docx', 'C:\\x\\virus.exe', clip]), []);
  assert.deepEqual(marginShellPaths(['Nebula.exe', doc, clip]), [], 'no flag, nothing opens');
  assert.deepEqual(marginShellArgs('video', clip), ['--open-video', clip]);
});

test('branding rename touches Rust string literals and translation tables only', () => {
  const source = 'struct FilmCraftApp; // FilmCraft comment\nlet a = "About FilmCraft"; let f = "filmcraft.project"; let r = r#"Join the ArtCraft Discord"#;';
  const renamed = renameRust(source, 'filmcraft');
  assert.match(renamed, /struct FilmCraftApp; \/\/ FilmCraft comment/);
  assert.match(renamed, /"About Margin Videoshoot"/);
  assert.match(renamed, /"filmcraft\.project"/);
  assert.match(renamed, /r#"Join the Nebula Discord"#/);
  assert.equal(renameText('About WordCraft\tÜber WordCraft', 'wordcraft'), 'About Margin Word\tÜber Margin Word');
});

test('every command the Videoshoot and Word skills name is in the editor catalog', async () => {
  for (const app of ['video', 'word']) {
    const ids = new Set(JSON.parse(await readFile(join('skills', 'margin-' + app, 'commands.json'), 'utf8')).map(c => c.id));
    const skill = await readFile(join('skills', 'margin-' + app, 'SKILL.md'), 'utf8');
    const named = [...new Set([...skill.matchAll(/`([a-z]+\.[a-zA-Z]+(?:\.[a-zA-Z]+)*)/g)].map(m => m[1]))];
    assert.ok(named.length > 20, app + ' skill names its commands');
    assert.deepEqual(named.filter(id => !ids.has(id)), [], app + ' skill names only real commands');
  }
});
