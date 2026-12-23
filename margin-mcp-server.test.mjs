import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PdfEngine } from './pdf-engine.mjs';
import { MARGIN_MCP_TOOLS, marginServerName, runMarginMcpTool, withMarginConnector } from './margin-mcp-server.mjs';
import { photoshootDocumentLink } from './photoshoot-document-link.mjs';

test('margin-mcp-server exposes full Markdown, PDF, Photoshoot, and PC-open tools with clickable links', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'margin-mcp-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  assert.ok(MARGIN_MCP_TOOLS.length >= 13);

  // Markdown write + read + edit + search
  const mdPath = join(dir, 'notes.md');
  const w = await runMarginMcpTool('margin_md_write', { path: mdPath, content: '# Title\n\n## Section A\nHello world\n' });
  assert.equal(w.saved, true);
  assert.match(w.link, /\[notes\.md\]\(file:\/\/\//);
  const r = await runMarginMcpTool('margin_md_read', { path: mdPath });
  assert.deepEqual(r.headings, ['# Title', '## Section A']);
  assert.equal(r.words, 7);

  const e1 = await runMarginMcpTool('margin_md_edit', { path: mdPath, find: 'Hello world', replace: 'Hello Nebula' });
  assert.equal(e1.replacements, 1);
  const e2 = await runMarginMcpTool('margin_md_edit', { path: mdPath, append_after_heading: 'Section A', replace: '- Added bullet' });
  assert.equal(e2.replacements, 1);
  const updatedMd = await readFile(mdPath, 'utf8');
  assert.ok(updatedMd.includes('Hello Nebula'));
  assert.ok(updatedMd.includes('- Added bullet'));

  const ms = await runMarginMcpTool('margin_md_search', { folder: dir, query: 'Nebula' });
  assert.equal(ms.count, 1);
  assert.equal(ms.matches[0].name, 'notes.md');

  // PDF info + mutate + search + export + merge
  const pdfPath = join(dir, 'doc.pdf');
  const pdfPath2 = join(dir, 'doc2.pdf');
  const outPdf = join(dir, 'doc-edited.pdf');
  const mergedPdf = join(dir, 'merged.pdf');
  const outTxt = join(dir, 'doc.txt');
  const outPng = join(dir, 'page1.png');
  const engine = new PdfEngine();
  await writeFile(pdfPath, engine.bytes());
  await writeFile(pdfPath2, engine.bytes());
  engine.close();

  const info = await runMarginMcpTool('margin_pdf_info', { path: pdfPath });
  assert.equal(info.pages, 1);
  assert.match(info.link, /\[doc\.pdf\]\(file:\/\/\//);

  const mut = await runMarginMcpTool('margin_pdf_mutate', {
    path: pdfPath,
    output_path: outPdf,
    command: { type: 'metadata', Title: 'MCP Report', Subject: 'Review' }
  });
  assert.equal(mut.saved, true);
  assert.equal(mut.summary.metadata.title, 'MCP Report');
  assert.equal(mut.summary.metadata.subject, 'Review');

  const merged = await runMarginMcpTool('margin_pdf_merge', { paths: [pdfPath, pdfPath2], output_path: mergedPdf });
  assert.equal(merged.saved, true);
  assert.equal(merged.pages, 2);

  const expTxt = await runMarginMcpTool('margin_pdf_export', { path: pdfPath, output_path: outTxt, format: 'txt' });
  assert.equal(expTxt.saved, true);
  const expPng = await runMarginMcpTool('margin_pdf_export', { path: pdfPath, output_path: outPng, format: 'png', page: 1, scale: 1 });
  assert.equal(expPng.saved, true);
  assert.ok((await stat(outPng)).size > 100);

  // Photoshoot capabilities + image info + link detector
  const caps = await runMarginMcpTool('margin_photoshoot_capabilities');
  assert.ok(caps.shapes.includes('star'));
  assert.ok('exposure' in caps.adjustLimits);
  assert.ok(Array.isArray(caps.fonts) && caps.fonts.length > 0);
  const imgInfo = await runMarginMcpTool('margin_photoshoot_info', { path: outPng });
  assert.equal(imgInfo.format, 'PNG');
  assert.ok(imgInfo.width > 0 && imgInfo.height > 0);

  // Visual open in app (mock launcher)
  const launched = [];
  const openRes = await runMarginMcpTool('margin_open_in_app', { path: mdPath }, { launch: info => launched.push(info) });
  assert.equal(openRes.opened, true);
  assert.equal(openRes.app, 'markdown');
  assert.equal(launched.length, 1);

  // E-book info & open in Margin E-Books
  const { zipSync, strToU8 } = await import('fflate');
  const epubPath = join(dir, 'gatsby.epub');
  await writeFile(epubPath, zipSync({
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'OEBPS/content.opf': strToU8('<package><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>The Great Gatsby</dc:title><dc:creator>F. Scott Fitzgerald</dc:creator><dc:language>en</dc:language></metadata><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>')
  }));
  const ebookInfo = await runMarginMcpTool('margin_ebook_info', { path: epubPath });
  assert.equal(ebookInfo.format, 'EPUB');
  assert.equal(ebookInfo.title, 'The Great Gatsby');
  assert.equal(ebookInfo.author, 'F. Scott Fitzgerald');
  assert.equal(ebookInfo.chapters, 2);
  assert.equal(ebookInfo.drm, false);
  const openEbook = await runMarginMcpTool('margin_open_in_app', { path: epubPath }, { launch: info => launched.push(info) });
  assert.equal(openEbook.opened, true);
  assert.equal(openEbook.app, 'ebooks');

  // Photoshoot .mphoto project info & open in Margin Photoshoot
  const { packProject } = await import('./native/margin-photoshoot/js/project.js');
  const mphotoPath = join(dir, 'poster.mphoto');
  await writeFile(mphotoPath, packProject({ doc: { name: 'Poster', width: 1080, height: 1080, layers: [{ id: '1', type: 'shape' }, { id: '2', type: 'text' }] } }));
  const projInfo = await runMarginMcpTool('margin_photoshoot_info', { path: mphotoPath });
  assert.equal(projInfo.format, 'MPHOTO');
  assert.equal(projInfo.width, 1080);
  assert.equal(projInfo.layerCount, 2);
  const openProj = await runMarginMcpTool('margin_open_in_app', { path: mphotoPath }, { launch: info => launched.push(info) });
  assert.equal(openProj.opened, true);
  assert.equal(openProj.app, 'photoshoot');

  // Connector config merge preserves existing connectors
  const mergedConfig = JSON.parse(withMarginConnector(JSON.stringify({ mcpServers: { github: { url: 'https://x' } } }), 'C:/app/margin-mcp-server.mjs'));
  assert.deepEqual(Object.keys(mergedConfig.mcpServers), ['github', marginServerName]);
  assert.ok(mergedConfig.mcpServers[marginServerName].readOnlyTools.includes('margin_md_read'));
  assert.ok(mergedConfig.mcpServers[marginServerName].readOnlyTools.includes('margin_ebook_info'));

  assert.equal(photoshootDocumentLink('file:///C:/Users/you/Pictures/photo.png'), true);
  assert.equal(photoshootDocumentLink('https://example.com/photo.png'), false);
});
