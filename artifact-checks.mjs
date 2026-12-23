import { stat, readFile, open } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { PNG } from 'pngjs';
import { unzipSync, strFromU8 } from 'fflate';
import { transparencyRequested } from './image-transparency.mjs';

// Generators commonly snap to a latent grid. "Exact" requests must match;
// otherwise allow half a 64-pixel grid step, capped at 5% on either axis.
export function checkPixels({width,height,data}, task) {
  if (!(width>0 && height>0 && data?.length===width*height*4)) return 'invalid image pixels';
  const size = /\b(\d{2,5})\s*(?:px)?\s*[x×]\s*(\d{2,5})\s*(?:px|pixels?)?\b/i.exec(task);
  if (size) {
    const fits = (n,t) => Math.abs(n-t) <= (/\bexact(?:ly)?\b/i.test(task) ? 0 : Math.min(32,t*.05));
    if (!fits(width,+size[1]) || !fits(height,+size[2])) return 'requested '+size[1]+'×'+size[2]+', got '+width+'×'+height;
  }
  const needsTransparency = transparencyRequested(task);
  let clear = false, visible = false;
  for (let i=3; i<data.length && !(visible && (!needsTransparency || clear)); i+=4) {
    clear ||= data[i] <= 8;
    visible ||= data[i] >= 32;
  }
  if (needsTransparency && (!clear || !visible)) return 'expected both transparent and visible pixels';
  if (!visible) return 'the saved PNG has no visible pixels';
  return '';
}

export async function checkImage(path, task) {
  if (!path) return {ok:false, problem:'no PNG was produced'};
  try {
    const bytes = await readFile(path);
    if (bytes.length < 24 || bytes.readUInt32BE(16)*bytes.readUInt32BE(20)>100000000) throw Error();
    const problem = checkPixels(PNG.sync.read(bytes), task);
    return {ok:!problem,problem};
  } catch { return {ok:false,problem:'the saved PNG could not be decoded'}; }
}

// Only wrap the local application tools supplied by the host. Never look up a
// connector by a model-provided name. Probe contents stay inside the host.
export const documentEdit = /^(?:md_(?:new|replace|insert|rewrite|save|save_copy)|pdf_(?:edit_text|annotate|fill_form|pages|ocr|metadata|create_field|marks|redact|undo|save|export)|photo_(?:new|add_text|add_shape|edit_layer|layer_action|canvas|paint|recolor|remove_background|history|export)|word_(?:command|insert_picture|save)|video_(?:command|import|save|export))$/;

function readRequest(family,args,output) {
  if (family==='md') return ['md_read',{ tab:output?.opened?.tab ?? output?.edited?.tab ?? args.tab, lines:2000 }];
  if (family==='pdf') return ['pdf_read_page',{ id:args.id, page:args.page ?? 1 }];
  if (family==='photo') return ['photo_state',{ tab:output?.tab ?? args.tab }];
  if (family==='word' && (args.params?.text || args.params?.replace)) return ['word_read',{limit:50000}];
  return [family+'_state',{}];
}
const clean = text => String(text ?? '').replace(/\r\n/g,'\n');
const occurrences = (value,part) => clean(value).split(part).length-1;

export function confirmEdit(name,args,before,after) {
  // A new document is proven by a blank editor afterwards, even when the editor was already blank (a new
  // document may also get a new id, so this comes before the unchanged and same-document rules).
  if (name==='word_command' && args.command==='file.new' && !args.params?.text) return !!after && typeof after.text==='string' && after.text.trim()==='';
  if (!after || JSON.stringify(before) === JSON.stringify(after)) return false;
  const isNew = name==='md_new' || name==='photo_new';
  if (!before && !isNew) return false;
  if (before && !isNew && ['id','tab'].some(k=>before[k]!=null && after[k]!==before[k])) return false;
  if (name.startsWith('md_')) {
    if (typeof after.text!=='string') return false;
    const a=clean(after.text), b=clean(before?.text);
    if (name==='md_new' || name==='md_rewrite') return a===clean(args.text);
    if (name==='md_replace') return a===(args.all ? b.replaceAll(args.find,()=>args.replace) : b.replace(args.find,()=>args.replace));
    return !!args.text && occurrences(a,args.text)>occurrences(b,args.text);
  }
  if (name==='pdf_edit_text') {
    // The edited line and its new text, worked out as pdf_edit_text does: by find (text on the line, replaced in
    // place) or by line number (the whole line replaced).
    const wanted=args.find==null ? '' : String(args.find).toLowerCase();
    const line=args.line ?? before.lines?.find(l=>wanted && l.text.toLowerCase().includes(wanted))?.line;
    const old=before.lines?.find(l=>l.line===line)?.text;
    if (old==null) return false;
    const at=wanted ? old.toLowerCase().indexOf(wanted) : -1;
    const expected=wanted && at>=0 ? old.slice(0,at)+(args.text ?? '')+old.slice(at+wanted.length) : args.text;
    if (old===expected) return false;
    return expected ? after.lines?.some(l=>l.text===expected) && occurrences(after.text,expected)>occurrences(before.text,expected)
      : occurrences(after.text,old)<occurrences(before.text,old);
  }
  if (name==='pdf_fill_form') return after.fields?.some(f=>(f.name===args.field || f.index===args.field) && String(f.value)===String(args.value));
  if (name==='pdf_pages') return before.pages!==after.pages || before.text!==after.text;
  if (name==='pdf_annotate') return after.comments?.length>before.comments?.length;
  if (name.startsWith('photo_')) {
    const current=after.current;
    if (!current || (!isNew && current.tab!==before.current?.tab)) return false;
    if (args.width && current.width!==args.width && name!=='photo_add_shape') return false;
    if (args.height && current.height!==args.height && name!=='photo_add_shape') return false;
    if (name==='photo_new') return current.tab!==before?.current?.tab;
    if (name==='photo_add_text' || name==='photo_add_shape') return current.layers?.some(layer=>
      !before.current.layers?.some(l=>l.id===layer.id) && (args.text ? layer.text===args.text : layer.shape===args.shape));
    if (args.props) return current.layers?.some(layer=>layer.id===(args.layer ?? current.selected) &&
      Object.entries(args.props).every(([k,v])=>JSON.stringify(layer[k])===JSON.stringify(v)));
    return JSON.stringify(before.current)!==JSON.stringify(current);
  }
  if (name==='word_command' && (args.params?.text || args.params?.replace)) {
    const target=args.params.replace || args.params.text;
    return occurrences(after.text,target)>occurrences(before.text,target);
  }
  if (name==='video_import' || name==='video_command' || name==='word_command' || name==='word_insert_picture') {
    const content = obj => JSON.stringify(obj,(key,v)=>['selection','playhead','cursor','unsaved','dirty','activePanel','zoom'].includes(key)?undefined:v);
    const desired=args.params?.name ?? args.params?.text;
    return content(before)!==content(after) && (!desired || content(after).includes(JSON.stringify(desired)));
  }
  // Unsupported operations stay unverified rather than trusting an acknowledgement.
  return false;
}

// Saved files are read back from disk, apart from the editor that wrote them, and
// compared with what the editor shows now or with text this run confirmed.
// Problems name the mismatch, never the document's contents.
const PAGE_TEXT = 12000, ALL_PAGES = 60, MAX_READBACK = 256*1024*1024;
const flat = text => String(text ?? '').normalize('NFKC').replace(/[\x00-\x08\x0e-\x1f]/g,'').replace(/\s+/g,' ').trim();
const named = {amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '};
const entities = text => text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi,(m,e)=>{
  if (e[0]!=='#') return named[e.toLowerCase()] ?? m;
  const n=/^#x/i.test(e) ? parseInt(e.slice(2),16) : parseInt(e.slice(1),10);
  return n>=0 && n<=0x10ffff ? String.fromCodePoint(n) : m;
});
const starts = (bytes,text,at=0) => bytes.length>=at+text.length && bytes.toString('latin1',at,at+text.length)===text;
const utf8 = bytes => bytes[0]===0xff && bytes[1]===0xfe ? bytes.subarray(2).toString('utf16le')
  : new TextDecoder('utf-8',{fatal:true}).decode(bytes[0]===0xef && bytes[1]===0xbb && bytes[2]===0xbf ? bytes.subarray(3) : bytes);
const range = (from,to) => Array.from({length:Math.max(0,to-from+1)},(_,i)=>from+i);

function zipEntries(bytes,names) {
  if (!starts(bytes,'PK\x03\x04')) return null;
  const files=unzipSync(bytes,{filter:file=>names.includes(file.name)});
  return Object.fromEntries(Object.entries(files).map(([k,v])=>[k,strFromU8(v)]));
}
// Paragraph text from WordprocessingML, one line per paragraph. Deleted text is not w:t.
const wordText = xml => entities((xml.match(/<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>|<\/w:p>|<w:tab\/>|<w:br\/>/g) || [])
  .map(t=>t==='</w:p>' || t==='<w:br/>' ? '\n' : t==='<w:tab/>' ? '\t' : t.replace(/<[^>]*>/g,'')).join(''));
function docxXml(bytes) {
  const rels=zipEntries(bytes,['_rels/.rels']);
  if (!rels) return null;
  const main=/<Relationship\b[^>]*Type="[^"]*\/officeDocument"[^>]*>/.exec(rels['_rels/.rels'] ?? '')?.[0];
  const part=(/Target="\/?([^"]+)"/.exec(main ?? '')?.[1]) || 'word/document.xml';
  const xml=zipEntries(bytes,[part])[part];
  return xml==null ? null : xml;
}

const normStyle = value => String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const hasEnabledTag = (xml, tag) => {
  const re = new RegExp(`<w:${tag}(?:\\s([^>]*))?\\/?>`, 'gi');
  for (const m of xml.matchAll(re)) {
    const attrs = m[1] || '';
    if (!/w:val="(?:0|false|none)"/i.test(attrs)) return true;
  }
  return false;
};

/** Independently inspect WordprocessingML XML for requested formatting changes. */
export function checkDocxFormatting(xml, expectations = []) {
  if (!xml || !expectations.length) return '';
  for (const item of expectations) {
    if (item.kind === 'style') {
      const want = normStyle(item.value);
      const found = [...xml.matchAll(/<w:pStyle\b[^>]*w:val="([^"]+)"/gi)].some(m => normStyle(m[1]) === want);
      if (!found) return 'formatting applied in this run (' + item.value + ') is missing from the saved docx file';
    } else if (item.kind === 'bold' && !hasEnabledTag(xml, 'b')) {
      return 'formatting applied in this run (bold) is missing from the saved docx file';
    } else if (item.kind === 'italic' && !hasEnabledTag(xml, 'i')) {
      return 'formatting applied in this run (italic) is missing from the saved docx file';
    } else if (item.kind === 'underline' && !hasEnabledTag(xml, 'u')) {
      return 'formatting applied in this run (underline) is missing from the saved docx file';
    } else if (item.kind === 'strike' && !hasEnabledTag(xml, 'strike')) {
      return 'formatting applied in this run (strikethrough) is missing from the saved docx file';
    } else if (item.kind === 'align') {
      const want = String(item.value || '').toLowerCase();
      const found = new RegExp(`<w:jc\\b[^>]*w:val="${want}"`, 'i').test(xml);
      if (!found) return 'formatting applied in this run (align ' + want + ') is missing from the saved docx file';
    }
  }
  return '';
}

function wordFormatExpectation(command, params = {}) {
  if (command === 'para.style' && params.style) return { kind: 'style', value: String(params.style) };
  if (command === 'format.bold') return { kind: 'bold' };
  if (command === 'format.italic') return { kind: 'italic' };
  if (command === 'format.underline') return { kind: 'underline' };
  if (command === 'format.strike' || command === 'format.strikethrough') return { kind: 'strike' };
  if (command === 'para.align' && params.align) return { kind: 'align', value: String(params.align) };
  if (command === 'para.alignCenter') return { kind: 'align', value: 'center' };
  if (command === 'para.alignRight') return { kind: 'align', value: 'right' };
  if (command === 'para.alignJustify') return { kind: 'align', value: 'both' };
  return null;
}
function odtText(bytes) {
  const files=zipEntries(bytes,['mimetype','content.xml']);
  if (files?.mimetype?.trim()!=='application/vnd.oasis.opendocument.text' || files['content.xml']==null) return null;
  return entities(files['content.xml'].replace(/<text:s\b[^>]*\/>/g,' ').replace(/<text:tab\/>/g,'\t')
    .replace(/<\/text:(?:p|h)>|<text:line-break\/>/g,'\n').replace(/<[^>]*>/g,''));
}
const htmlText = text => entities(text.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi,'').replace(/<br\b[^>]*>|<\/(?:p|div|h[1-6]|li|tr)>/gi,'\n').replace(/<[^>]*>/g,''));
const rtfText = text => text.replace(/\\u(-?\d+)\??/g,(_,n)=>String.fromCharCode((+n+65536)%65536))
  .replace(/\\'([0-9a-f]{2})/gi,(_,h)=>Buffer.from([parseInt(h,16)]).toString('latin1'))
  .replace(/\\par[d]?\b ?/g,'\n').replace(/\\[a-z]+-?\d* ?/gi,'').replace(/\\([\\{}])/g,'$1').replace(/[{}]/g,'');
const unescapeMarks = text => text.replace(/\\([\\`*_{}[\]()#+\-.!|>~&%$^])/g,'$1');

async function withPdf(bytes,use,{password=''}={}) {
  if (bytes.length>MAX_READBACK || !bytes.subarray(0,1024).toString('latin1').includes('%PDF-')) return 'the saved file is not a PDF';
  const { default: mupdf } = await import('mupdf');
  let doc;
  try { doc=new mupdf.PDFDocument(new Uint8Array(bytes)); } catch { return 'the saved PDF could not be opened'; }
  try {
    if (password) {
      if (!doc.needsPassword()) return 'the saved PDF is not password protected';
      if (doc.authenticatePassword(password + '-invalid') !== 0) return 'the saved PDF accepted an incorrect password';
      if (doc.authenticatePassword(password) === 0) return 'the saved PDF could not be unlocked with the requested password';
    } else if (doc.needsPassword()) {
      return 'the saved PDF is password protected, so it could not be read back';
    }
    return await use({count:doc.countPages(), page:index=>{
      const page=doc.loadPage(index);
      try {
        const st=page.toStructuredText('preserve-images');
        let text;
        try { text=st.asText(); } finally { st.destroy(); }
        return {text,
          comments:page.getAnnotations().filter(a=>a.getType()!=='Widget').slice(0,100).map(a=>[a.getType(),a.getContents() || '']),
          fields:page.getWidgets().slice(0,100).map(w=>[w.getName(),String(w.getValue() ?? '')])};
      } finally { page.destroy(); }
    }});
  } finally { doc.destroy(); }
}

// Width and height from the file's own header; null when it is not that format or is cut short.
export function imageSize(bytes,format) {
  const b=Buffer.from(bytes.buffer ?? bytes,bytes.byteOffset ?? 0,bytes.byteLength ?? bytes.length);
  if (format==='png') {
    if (!starts(b,'\x89PNG\r\n\x1a\n') || !starts(b,'IHDR',12) || !starts(b,'IEND',b.length-8)) return null;
    return [b.readUInt32BE(16),b.readUInt32BE(20)];
  }
  if (format==='jpg' || format==='jpeg') {
    if (b[0]!==0xff || b[1]!==0xd8 || b.lastIndexOf(Buffer.from([0xff,0xd9]))<b.length-64) return null;
    for (let at=2; at+9<b.length;) {
      if (b[at]!==0xff) return null;
      const marker=b[at+1];
      if (marker===0xff) { at++; continue; }
      if (marker>=0xc0 && marker<=0xcf && ![0xc4,0xc8,0xcc].includes(marker)) return [b.readUInt16BE(at+7),b.readUInt16BE(at+5)];
      at+=2+b.readUInt16BE(at+2);
    }
    return null;
  }
  if (format==='webp') {
    if (!starts(b,'RIFF') || !starts(b,'WEBP',8) || b.length<30 || b.readUInt32LE(4)+8>b.length) return null;
    if (starts(b,'VP8X',12)) return [1+b.readUIntLE(24,3),1+b.readUIntLE(27,3)];
    if (starts(b,'VP8L',12)) return [1+(b[21] | (b[22]&0x3f)<<8),1+(b[22]>>6 | b[23]<<2 | (b[24]&0xf)<<10)];
    if (starts(b,'VP8 ',12)) return [b.readUInt16LE(26)&0x3fff,b.readUInt16LE(28)&0x3fff];
    return null;
  }
  if (format==='bmp') {
    if (!starts(b,'BM') || b.length<26 || b.readUInt32LE(2)>b.length) return null;
    return [b.readInt32LE(18),Math.abs(b.readInt32LE(22))];
  }
  if (format==='tiff' || format==='tif') {
    const le=starts(b,'II*\0'), be=starts(b,'MM\0*');
    if (!le && !be) return null;
    const u16=at=>le?b.readUInt16LE(at):b.readUInt16BE(at), u32=at=>le?b.readUInt32LE(at):b.readUInt32BE(at);
    const ifd=u32(4);
    if (ifd+2>b.length) return null;
    const size={};
    for (let i=0, n=u16(ifd); i<n && ifd+14+i*12<=b.length; i++) {
      const at=ifd+2+i*12, tag=u16(at);
      if (tag===256 || tag===257) size[tag]=u16(at+2)===3 ? u16(at+8) : u32(at+8);
    }
    return size[256] && size[257] ? [size[256],size[257]] : null;
  }
  return null;
}

// Inspect a saved Margin Videoshoot .fcproj JSON file independently of the editor.
export function inspectVideoProject(bytes) {
  let raw;
  try { raw = JSON.parse(utf8(bytes)); } catch { return null; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Object.keys(raw).length) return null;
  const serialized = JSON.stringify(raw);
  const clipEntries = [];
  const trackNames = new Set();
  const seen = new Set();
  const walk = (node, trackHint = '') => {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) { for (const item of node) walk(item, trackHint); return; }
    const nextTrack = typeof node.name === 'string' && /^(?:Video|Audio)\s*\d+|^[VA]\d+$/i.test(node.name) ? node.name : trackHint;
    if (nextTrack) trackNames.add(nextTrack);
    const startVal = node.start ?? node.startTicks ?? node.timelineStart ?? node.position ?? node.offset;
    const durVal = node.duration ?? node.durationTicks ?? node.length;
    const clipName = node.name ?? node.clipName ?? node.label ?? node.fileName;
    if (typeof clipName === 'string' && (startVal !== undefined || durVal !== undefined) && (node.clip != null || node.item != null || node.mediaId != null || node.source != null || nextTrack)) {
      clipEntries.push({
        name: clipName,
        track: nextTrack || String(node.track ?? ''),
        start: typeof startVal === 'number' ? startVal : (typeof startVal?.ticks === 'number' ? startVal.ticks : null),
        duration: typeof durVal === 'number' ? durVal : (typeof durVal?.ticks === 'number' ? durVal.ticks : null)
      });
    }
    for (const value of Object.values(node)) walk(value, nextTrack);
  };
  walk(raw);
  return { raw, serialized, clips: clipEntries, tracks: [...trackNames] };
}

function expectedSequenceClips(sequence) {
  if (!sequence || typeof sequence !== 'object') return [];
  const tracks = [
    ...(Array.isArray(sequence.video) ? sequence.video : []),
    ...(Array.isArray(sequence.audio) ? sequence.audio : []),
    ...(Array.isArray(sequence.tracks) ? sequence.tracks : [])
  ];
  const out = [];
  for (const track of tracks) {
    const items = Array.isArray(track?.items) ? track.items : (Array.isArray(track?.clips) ? track.clips : []);
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      out.push({
        name: String(item.name || item.fileName || ''),
        track: String(track.name || ''),
        start: typeof item.start === 'number' ? item.start : (typeof item.startTicks === 'number' ? item.startTicks : null),
        duration: typeof item.duration === 'number' ? item.duration : (typeof item.durationTicks === 'number' ? item.durationTicks : null)
      });
    }
  }
  return out;
}

export async function checkVideoProject(path, state = null) {
  const bytes = await readFile(path);
  const project = inspectVideoProject(bytes);
  if (!project) return 'the saved project is not a valid .fcproj JSON file';
  if (state?.sequence?.name && !project.serialized.includes(String(state.sequence.name))) {
    return 'the saved project is missing the active sequence (' + state.sequence.name + ')';
  }
  const expectedClips = expectedSequenceClips(state?.sequence);
  if (expectedClips.length) {
    // Check that each expected clip name appears in the saved project, and when structured clips are present,
    // verify count and order on matching tracks.
    for (const clip of expectedClips) {
      if (clip.name && !project.serialized.includes(clip.name)) {
        return 'the saved project is missing clip ' + clip.name;
      }
    }
    if (project.clips.length) {
      if (project.clips.length < expectedClips.length) {
        return 'the saved project has fewer clips (' + project.clips.length + ') than the active sequence (' + expectedClips.length + ')';
      }
      const expectedVideo = expectedClips.filter(c => /video|^v\d/i.test(c.track));
      const savedVideo = project.clips.filter(c => /video|^v\d/i.test(c.track));
      if (expectedVideo.length >= 2 && savedVideo.length >= expectedVideo.length) {
        const expOrder = expectedVideo.map(c => c.name);
        const gotOrder = savedVideo.slice(0, expOrder.length).map(c => c.name);
        if (JSON.stringify(expOrder) !== JSON.stringify(gotOrder)) {
          return 'the saved project clip order differs from the active sequence';
        }
        for (let i = 0; i < expectedVideo.length; i++) {
          if (expectedVideo[i].start != null && savedVideo[i].start != null && expectedVideo[i].start !== savedVideo[i].start) {
            return 'the saved project clip timing differs from the active sequence';
          }
          if (expectedVideo[i].duration != null && savedVideo[i].duration != null && expectedVideo[i].duration !== savedVideo[i].duration) {
            return 'the saved project clip duration differs from the active sequence';
          }
        }
      }
    }
  }
  return '';
}

// Walk the top-level boxes of an MP4 or MOV file without loading it.
export async function checkMovie(path) {
  const file=await open(path,'r');
  try {
    const {size}=await file.stat(), header=Buffer.alloc(16), boxes=new Set();
    for (let at=0, count=0; at<size; count++) {
      if (count>10000 || at+8>size) return 'the video file is cut short or not an MP4/MOV file';
      await file.read(header,0,16,at);
      let length=header.readUInt32BE(0);
      const type=header.toString('latin1',4,8);
      if (!/^[a-z0-9 ]{4}$/i.test(type)) return 'the video file is not an MP4/MOV file';
      if (length===1) length=Number(header.readBigUInt64BE(8));
      else if (length===0) length=size-at;
      if (length<8 || at+length>size) return 'the video file is cut short';
      boxes.add(type);
      at+=length;
    }
    return boxes.has('moov') && boxes.has('mdat') ? '' : 'the video file has no playable movie';
  } finally { await file.close(); }
}

const pagesToCheck = (count,touched=new Set()) => count<=ALL_PAGES ? range(1,count)
  : [...new Set([...range(1,10),...[...touched].filter(n=>n>=1 && n<=count).slice(0,50),...range(count-4,count)])].sort((a,b)=>a-b);
const json = value => JSON.stringify(value);

const readBack = {
  // The saved file must match the open PDF: page count, and each page's text, comments and form values.
  async pdf({name,args,path,read,touched}) {
    const first=await read('pdf_read_page',{id:args.id,page:1});
    if (!Number.isInteger(first?.pages)) return 'the open PDF could not be read for comparison';
    const format=name==='pdf_save' ? 'pdf' : args.format;
    const view=n=>n===1 ? first : read('pdf_read_page',{id:args.id,page:n});
    const bytes=await readFile(path);
    if (format==='png') {
      const page=await view(args.page ?? 1), size=imageSize(bytes,'png');
      if (!size) return 'the saved file is not a complete PNG';
      // Pages are rendered at twice their size in points.
      return page?.size && size.every((n,i)=>Math.abs(n-page.size[i]*2)<=2) ? '' : 'the PNG is not the size of page '+(args.page ?? 1);
    }
    const pages=pagesToCheck(first.pages,touched.get(args.id));
    if (format==='txt' || format==='docx') {
      let parts;
      if (format==='txt') parts=utf8(bytes).split('\n\f\n');
      else {
        const xml=docxXml(bytes);
        if (xml==null) return 'the saved file is not a Word document';
        parts=xml.split(/<w:br\b[^>]*w:type="page"[^>]*\/>/).map(wordText);
      }
      if (parts.length!==first.pages) return 'the export has '+parts.length+' pages of text; the open PDF has '+first.pages;
      for (const n of pages) if (flat(parts[n-1].slice(0,PAGE_TEXT))!==flat((await view(n))?.text)) return 'page '+n+' text in the export differs from the open PDF';
      return '';
    }
    return withPdf(bytes,async file=>{
      if (file.count!==first.pages) return 'the saved PDF has '+file.count+' pages; the open PDF has '+first.pages;
      for (const n of pages) {
        const shown=await view(n), saved=file.page(n-1);
        if (!shown) return 'page '+n+' of the open PDF could not be read for comparison';
        if (flat(saved.text.slice(0,PAGE_TEXT))!==flat(shown?.text)) return 'page '+n+' text in the saved PDF differs from the open PDF';
        if (json(saved.comments)!==json((shown.comments || []).map(c=>[c.type,c.contents || '']))) return 'page '+n+' comments in the saved PDF differ from the open PDF';
        if (json(saved.fields)!==json((shown.fields || []).map(f=>[f.name,String(f.value ?? '')]))) return 'page '+n+' form values in the saved PDF differ from the open PDF';
      }
      return '';
    },{password:args.password || ''});
  },
  // The exported image must be the requested format at the design's size times the scale.
  async photo({args,path,read}) {
    const design=(await read('photo_state',{tab:args.tab}))?.current;
    if (!(design?.width>0 && design?.height>0)) return 'the design could not be read for comparison';
    const format=args.format || 'png', bytes=await readFile(path);
    if (format==='pdf') return withPdf(bytes,async file=>file.count>0 ? '' : 'the exported PDF has no pages');
    const size=imageSize(bytes,format), scale=args.scale ?? 1;
    if (!size) return 'the exported file is not a complete '+format.toUpperCase()+' image';
    const want=[Math.round(design.width*scale),Math.round(design.height*scale)];
    return size.every((n,i)=>Math.abs(n-want[i])<=1) ? '' : 'the exported image is '+size.join('×')+'; the design at this scale is '+want.join('×');
  },
  // The saved file must be the requested format, and hold the text and formatting this run added that the editor still shows.
  async word({args,path,read,inserted,formatted}) {
    const format=args.format || 'docx', bytes=await readFile(path);
    let text=null, rawXml=null;
    try {
      if (format==='docx') { rawXml=docxXml(bytes); text=rawXml==null ? null : wordText(rawXml); }
      else if (format==='odt') text=odtText(bytes);
      else if (format==='pdf') {
        let pages='';
        const problem=await withPdf(bytes,async file=>{ for (let i=0; i<Math.min(file.count,300); i++) pages+=file.page(i).text+'\n'; return ''; },{password:args.password || ''});
        if (problem) return problem;
        text=pages;
      } else {
        const decoded=utf8(bytes);
        if (format==='rtf') text=/^\s*\{\\rtf/.test(decoded) ? rtfText(decoded) : null;
        else if (format==='html') text=/<[a-z][a-z0-9]*\b[^>]*>/i.test(decoded) ? htmlText(decoded) : null;
        else text=format==='md' || format==='tex' ? unescapeMarks(decoded) : decoded;
      }
    } catch { text=null; }
    if (text==null) return 'the saved file is not a valid '+format+' file';
    const saved=flat(text), shown=flat((await read('word_read',{limit:50000}))?.text);
    if (shown && !saved) return 'the saved file has no text, but the open document does';
    for (const part of inserted) if (shown.includes(flat(part)) && !saved.includes(flat(part))) return 'text added in this run is missing from the saved '+format+' file';
    if (format==='docx' && formatted?.length) {
      const formatProblem = checkDocxFormatting(rawXml, formatted);
      if (formatProblem) return formatProblem;
    }
    return '';
  },
  async video({name,path,read}) {
    if (name==='video_export') return checkMovie(path);
    if (name==='video_save') return checkVideoProject(path, await read('video_state',{}));
    return '';
  }
};

export function withDocumentChecks(tools) {
  const readers=new Map(tools.map(t=>[t.definition.function.name,t.run]));
  // proven: the edit calls already confirmed in this run, so an exact repeat that changes nothing can be told apart.
  const touched=new Map(), inserted=new Set(), formatted=[], proven=new Set();
  return tools.map(tool=>{
    const name=tool.definition.function.name;
    if (!documentEdit.test(name)) return tool;
    const family=name.split('_')[0];
    const saving= /_(?:save|save_copy|export)$/.test(name);
    return {...tool,run:async (args,signal)=>{
      const lookup=async (reader,params)=>(await readers.get(reader)?.(params,signal))?.data;
      const read=async output=>{
        try {
          const [reader,params]=readRequest(family,args,output);
          // A snapshot, not a live view: an editor that hands back objects it keeps mutating would make "before" change
          // along with the edit, so a real change could never be confirmed.
          const view=await lookup(reader,params);
          return view==null ? view : JSON.parse(JSON.stringify(view));
        } catch { return null; }
      };
      const before=saving ? null : await read();
      signal?.throwIfAborted();
      const start=Date.now();
      const output=await tool.run(args,signal);
      let confirmed=false, problem='', repeat=false;
      try {
        if (saving && output.savedPath) {
          const info=await stat(output.savedPath);
          confirmed=info.isFile() && info.size>0 && info.mtimeMs>=start-2;
          if (!confirmed) problem='the saved file is missing, empty or older than this save';
          else if (family==='md') {
            confirmed=clean(await readFile(output.savedPath,'utf8'))===clean(output.savedText);
            if (!confirmed) problem='the saved file differs from the open document';
          } else {
            problem=await readBack[family]({name,args,path:output.savedPath,read:lookup,touched,inserted,formatted});
            confirmed=!problem;
          }
        } else if (!saving) {
          if (family==='pdf' && Number.isInteger(args.page)) touched.set(args.id,(touched.get(args.id) ?? new Set()).add(args.page));
          const after=await read(output.data);
          confirmed=!!confirmEdit(name,args,before,after);
          const signature=name+' '+JSON.stringify(args);
          if (confirmed) proven.add(signature);
          // The same edit sent again after it landed, with the editor exactly as it was: nothing changed, so it is
          // reported as a repeat instead of an unproven edit (which would cancel the proof of an earlier save).
          else if (proven.has(signature) && before!=null && after!=null && JSON.stringify(before)===JSON.stringify(after)) repeat=true;
          const added=args.params?.replace || args.params?.text;
          if (confirmed && name==='word_command' && typeof added==='string' && flat(added)) inserted.add(added);
          if (confirmed && name==='word_command') {
            const fmt = wordFormatExpectation(args.command, args.params);
            if (fmt) formatted.push(fmt);
          }
        }
      } catch {
        // Preserve the successful operation and report the missing evidence.
        confirmed=false;
        if (saving && output.savedPath) problem ||= 'the saved file could not be read back';
      }
      // A verified save leaves a receipt of the bytes it wrote, so a run resumed after a restart can recognise its own
      // file instead of saving again (run-evidence.mjs).
      let receipt=null;
      if (confirmed && saving && output.savedPath)
        receipt=await readFile(output.savedPath).then(bytes=>({path:output.savedPath,sha256:createHash('sha256').update(bytes).digest('hex')}),()=>null);
      return {data:{...output.data,documentVerified:confirmed,...(repeat?{documentRepeat:true}:{}),...(problem?{documentProblem:problem}:{}),...(receipt?{receipt}:{})}, ...(output.image?{image:output.image}:{})};
    }};
  });
}
