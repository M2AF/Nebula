// Plain text and web page books for Margin E-Books, in foliate-js's book interface (sections, toc, resolveHref…).
// foliate-js reads EPUB, MOBI/AZW3, FB2 and CBZ; these two formats are ours. A text book is split into chapters at
// heading lines ("Chapter 3", "PART II", "Prologue"…), or into even parts when it has none, so pages stay quick.

const numberWord = '(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|(?:twenty|thirty|forty|fifty)-(?:one|two|three|four|five|six|seven|eight|nine)|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|last)';
const headingLine = new RegExp(`^\\s*(?:(?:chapter|book|part|volume|act|section|letter|canto)\\s+(?:[0-9]+|[ivxlcdm]+|${numberWord})\\b(?:\\s*[.:\\-–—]\\s*.{0,80}|\\s*)|prologue|epilogue|introduction|preface|foreword|afterword)\\s*[.:]?\\s*$`, 'i');
const partChars = 60000;

/** Decode text bytes: UTF-8 (with or without BOM) or UTF-16 with a BOM, else Windows-1252. */
export function decodeText(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (data[0] === 0xff && data[1] === 0xfe) return new TextDecoder('utf-16le').decode(data.subarray(2));
  if (data[0] === 0xfe && data[1] === 0xff) return new TextDecoder('utf-16be').decode(data.subarray(2));
  try { return new TextDecoder('utf-8', {fatal: true}).decode(data).replace(/^﻿/, ''); }
  catch { return new TextDecoder('windows-1252').decode(data); }
}

/** Split a text book into [{title, paragraphs}]. Pure: no DOM. */
export function splitChapters(text, {fallbackTitle = 'Part'} = {}) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  // Paragraphs are separated by blank lines; a file without blank lines has one paragraph per line.
  const blankSeparated = lines.some((line, i) => !line.trim() && i > 0 && i < lines.length - 1);
  const chapters = [];
  let current = {title: '', paragraphs: []}, buffer = [];
  const flush = () => {
    const paragraph = buffer.join(blankSeparated ? ' ' : '\n').replace(/[ \t]+/g, ' ').trim();
    if (paragraph) current.paragraphs.push(paragraph);
    buffer = [];
  };
  for (const line of lines) {
    if (headingLine.test(line) && line.trim().length <= 90) {
      flush();
      if (current.title || current.paragraphs.length) chapters.push(current);
      current = {title: line.trim(), paragraphs: []};
      continue;
    }
    if (!line.trim()) { flush(); continue; }
    buffer.push(line.trim());
    if (!blankSeparated) flush();
  }
  flush();
  if (current.title || current.paragraphs.length) chapters.push(current);
  // No headings (or one huge chapter): even parts at paragraph boundaries.
  const result = [];
  for (const chapter of chapters) {
    let size = 0, part = {title: chapter.title, paragraphs: []};
    for (const paragraph of chapter.paragraphs) {
      if (size > partChars && part.paragraphs.length) { result.push(part); part = {title: '', paragraphs: []}; size = 0; }
      part.paragraphs.push(paragraph); size += paragraph.length;
    }
    if (part.title || part.paragraphs.length) result.push(part);
  }
  // Text before the first heading (a title page) is the Opening; without headings, parts are numbered.
  const headed = chapters.some(chapter => chapter.title);
  let n = 0;
  result.forEach((part, index) => { if (!part.title) part.title = headed && index === 0 ? 'Opening' : `${fallbackTitle} ${++n}`; });
  return result.length ? result : [{title: `${fallbackTitle} 1`, paragraphs: []}];
}

const escape = value => String(value).replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
const page = (title, body, lang = '') => `<!DOCTYPE html><html${lang ? ` lang="${escape(lang)}"` : ''}><head><meta charset="utf-8"><title>${escape(title)}</title></head><body>${body}</body></html>`;

/** A foliate book from HTML strings, one per section. */
function bookFromSections(sections, metadata) {
  const urls = new Map();
  const book = {
    metadata,
    dir: 'ltr',
    rendition: {},
    sections: sections.map((section, index) => ({
      id: index,
      size: section.html.length,
      linear: 'yes',
      load: () => {
        if (!urls.has(index)) urls.set(index, URL.createObjectURL(new Blob([section.html], {type: 'text/html'})));
        return urls.get(index);
      },
      unload: () => { const url = urls.get(index); if (url) URL.revokeObjectURL(url); urls.delete(index); },
      createDocument: () => new DOMParser().parseFromString(section.html, 'text/html'),
    })),
    toc: sections.map((section, index) => ({label: section.title, href: String(index)})),
    resolveHref: href => ({index: Math.max(0, Math.min(sections.length - 1, Number.parseInt(href, 10) || 0)), anchor: doc => doc.body}),
    splitTOCHref: href => [Number.parseInt(href, 10) || 0, null],
    getTOCFragment: doc => doc.body,
    isExternal: href => /^[a-z][a-z0-9+.-]*:/i.test(href),
    destroy: () => { for (const url of urls.values()) URL.revokeObjectURL(url); urls.clear(); },
  };
  return book;
}

export function makeTextBook(bytes, name) {
  const title = String(name || 'Untitled').replace(/\.[^.]+$/, '');
  const chapters = splitChapters(decodeText(bytes));
  return bookFromSections(chapters.map(chapter => ({
    title: chapter.title,
    html: page(chapter.title, `<h2>${escape(chapter.title)}</h2>` + chapter.paragraphs.map(p => `<p>${escape(p).replace(/\n/g, '<br>')}</p>`).join('')),
  })), {title});
}

/** A web page book: scripts, frames, forms and event handlers are removed (the reader's CSP blocks them anyway);
 * long pages are split at <h1>/<h2>. Pictures with relative addresses cannot load (the page's folder is not shared). */
export function makeHtmlBook(bytes, name) {
  const doc = new DOMParser().parseFromString(decodeText(bytes), 'text/html');
  for (const el of doc.querySelectorAll('script,iframe,frame,frameset,object,embed,form,link[rel~="import"],meta[http-equiv],base')) el.remove();
  for (const el of doc.querySelectorAll('*')) for (const attr of [...el.attributes])
    if (/^on/i.test(attr.name) || (/^(href|src|xlink:href|action|formaction)$/i.test(attr.name) && /^\s*javascript:/i.test(attr.value))) el.removeAttribute(attr.name);
  const title = doc.title?.trim() || String(name || 'Untitled').replace(/\.[^.]+$/, '');
  const author = doc.querySelector('meta[name="author" i]')?.getAttribute('content') || '';
  const styles = [...doc.querySelectorAll('style')].map(style => style.outerHTML).join('');
  const lang = doc.documentElement.getAttribute('lang') || '';
  // Split the body at top-level headings.
  const sections = [];
  let current = {title, nodes: []};
  for (const node of [...doc.body.childNodes]) {
    if (node.nodeType === 1 && /^H[12]$/.test(node.tagName) && current.nodes.some(n => n.textContent.trim())) {
      sections.push(current);
      current = {title: node.textContent.trim().slice(0, 120) || title, nodes: []};
    } else if (node.nodeType === 1 && /^H[12]$/.test(node.tagName) && !sections.length) current.title = node.textContent.trim().slice(0, 120) || title;
    current.nodes.push(node);
  }
  sections.push(current);
  const serialize = nodes => nodes.map(node => node.nodeType === 1 ? node.outerHTML : escape(node.textContent)).join('');
  return bookFromSections(sections.map(section => ({title: section.title, html: page(section.title, styles + serialize(section.nodes), lang)})), {title, author});
}
