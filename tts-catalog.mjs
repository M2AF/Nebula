// Kokoro-82M voice catalog, speech chunking, and TTS settings normalization.
// Shared cleanly between main process, renderer UI, and tests (zero dependencies).

export const KOKORO_MODEL_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX';
export const KOKORO_PACKAGE = 'kokoro-js@1.2.1';
export const KOKORO_VERSION = '1.2.1';
export const DEFAULT_KOKORO_VOICE = 'af_heart';

export const KOKORO_VOICES = Object.freeze([
  // Top-rated American Female
  { id: 'af_heart', name: 'Heart', accent: 'US', gender: 'Female', grade: 'A', featured: true },
  { id: 'af_bella', name: 'Bella', accent: 'US', gender: 'Female', grade: 'A-', featured: true },
  { id: 'af_nicole', name: 'Nicole', accent: 'US', gender: 'Female', grade: 'B-', featured: true },
  { id: 'af_aoede', name: 'Aoede', accent: 'US', gender: 'Female', grade: 'C+' },
  { id: 'af_kore', name: 'Kore', accent: 'US', gender: 'Female', grade: 'C+' },
  { id: 'af_sarah', name: 'Sarah', accent: 'US', gender: 'Female', grade: 'C+' },
  { id: 'af_alloy', name: 'Alloy', accent: 'US', gender: 'Female', grade: 'C' },
  { id: 'af_nova', name: 'Nova', accent: 'US', gender: 'Female', grade: 'C' },
  { id: 'af_sky', name: 'Sky', accent: 'US', gender: 'Female', grade: 'C-' },
  { id: 'af_jessica', name: 'Jessica', accent: 'US', gender: 'Female', grade: 'D' },
  { id: 'af_river', name: 'River', accent: 'US', gender: 'Female', grade: 'D' },
  // American Male
  { id: 'am_michael', name: 'Michael', accent: 'US', gender: 'Male', grade: 'C+', featured: true },
  { id: 'am_fenrir', name: 'Fenrir', accent: 'US', gender: 'Male', grade: 'C+', featured: true },
  { id: 'am_puck', name: 'Puck', accent: 'US', gender: 'Male', grade: 'C+', featured: true },
  { id: 'am_echo', name: 'Echo', accent: 'US', gender: 'Male', grade: 'D' },
  { id: 'am_eric', name: 'Eric', accent: 'US', gender: 'Male', grade: 'D' },
  { id: 'am_liam', name: 'Liam', accent: 'US', gender: 'Male', grade: 'D' },
  { id: 'am_onyx', name: 'Onyx', accent: 'US', gender: 'Male', grade: 'D' },
  { id: 'am_santa', name: 'Santa', accent: 'US', gender: 'Male', grade: 'D-' },
  { id: 'am_adam', name: 'Adam', accent: 'US', gender: 'Male', grade: 'F+' },
  // British Female
  { id: 'bf_emma', name: 'Emma', accent: 'UK', gender: 'Female', grade: 'B-', featured: true },
  { id: 'bf_isabella', name: 'Isabella', accent: 'UK', gender: 'Female', grade: 'C' },
  { id: 'bf_alice', name: 'Alice', accent: 'UK', gender: 'Female', grade: 'D' },
  { id: 'bf_lily', name: 'Lily', accent: 'UK', gender: 'Female', grade: 'D' },
  // British Male
  { id: 'bm_george', name: 'George', accent: 'UK', gender: 'Male', grade: 'C', featured: true },
  { id: 'bm_fable', name: 'Fable', accent: 'UK', gender: 'Male', grade: 'C' },
  { id: 'bm_lewis', name: 'Lewis', accent: 'UK', gender: 'Male', grade: 'D+' },
  { id: 'bm_daniel', name: 'Daniel', accent: 'UK', gender: 'Male', grade: 'D' }
]);

const VALID_VOICE_IDS = new Set(KOKORO_VOICES.map(v => v.id));

export function isValidKokoroVoice(id) {
  return typeof id === 'string' && VALID_VOICE_IDS.has(id);
}

export function normalizeTtsQuality(value) {
  return value === 'q8' ? 'q8' : 'fp32';
}

export function normalizeTtsEngine(value) {
  return value === 'kokoro' ? 'kokoro' : 'system';
}

export function normalizeTtsSpeed(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 1;
  return Math.round(Math.max(0.6, Math.min(1.8, n)) * 100) / 100;
}

export function normalizeKokoroVoice(value) {
  return isValidKokoroVoice(value) ? value : DEFAULT_KOKORO_VOICE;
}

/**
 * Split long text into natural sentence chunks for low-latency streaming playback.
 * The first chunk is kept shorter (`firstMax`) so speech starts almost immediately,
 * while subsequent chunks are grouped up to `max` chars (safely under Kokoro's 510-phoneme cap).
 */
export function splitSpeechChunks(input, { firstMax = 140, max = 300 } = {}) {
  const clean = String(input || '')
    .replace(/https?:\/\/\S+/gi, 'link')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return [];

  // Split on sentence-ending punctuation followed by whitespace (avoiding decimals like 3.14).
  const rawSentences = [];
  let start = 0;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (ch === '.' || ch === '!' || ch === '?') {
      // Skip decimals like 3.14 or ellipses mid-token
      const prev = clean[i - 1] || '';
      const next = clean[i + 1] || '';
      if (ch === '.' && /\d/.test(prev) && /\d/.test(next)) continue;
      while (i + 1 < clean.length && (clean[i + 1] === '.' || clean[i + 1] === '!' || clean[i + 1] === '?' || clean[i + 1] === '"' || clean[i + 1] === "'" || clean[i + 1] === ')')) {
        i++;
      }
      if (i + 1 >= clean.length || /\s/.test(clean[i + 1])) {
        const piece = clean.slice(start, i + 1).trim();
        if (piece) rawSentences.push(piece);
        start = i + 1;
      }
    }
  }
  const tail = clean.slice(start).trim();
  if (tail) rawSentences.push(tail);

  // Break any oversized single sentence at comma/semicolon/space boundaries.
  const atomic = [];
  for (const sentence of rawSentences) {
    if (sentence.length <= max) {
      atomic.push(sentence);
      continue;
    }
    let rest = sentence;
    while (rest.length > max) {
      let cut = -1;
      for (const sep of ['; ', ', ', ' — ', ' - ', ' ']) {
        const idx = rest.lastIndexOf(sep, max);
        if (idx > Math.floor(max * 0.45)) { cut = idx + sep.length; break; }
      }
      if (cut <= 0) cut = max;
      const head = rest.slice(0, cut).trim();
      if (head) atomic.push(head);
      rest = rest.slice(cut).trim();
    }
    if (rest) atomic.push(rest);
  }

  // Group sentences into playback chunks: first chunk shorter for instant start.
  const chunks = [];
  for (const part of atomic) {
    const cap = chunks.length <= 1 ? firstMax : max;
    const last = chunks[chunks.length - 1];
    if (last && (last.length + 1 + part.length) <= cap) {
      chunks[chunks.length - 1] = last + ' ' + part;
    } else {
      chunks.push(part);
    }
  }
  return chunks;
}

/**
 * Convert raw Markdown into natural spoken prose for Read Aloud (stories, notes, articles).
 * Strips syntax markers (#, **, links, images, HTML, frontmatter) while preserving paragraph & heading pauses.
 */
export function markdownToSpeakableText(input) {
  let text = String(input || '').replace(/\r\n?/g, '\n');
  if (!text.trim()) return '';

  // Strip YAML frontmatter at the very start of the file.
  text = text.replace(/^---\n[\s\S]*?\n---(?:\n|$)/, '');

  // Replace fenced code blocks (``` or ~~~) with a brief spoken note.
  text = text.replace(/^[ \t]*(```+|~~~+)[^\n]*\n[\s\S]*?^[ \t]*\1[ \t]*$/gm, '\n(code block).\n');

  // Drop reference-style link definitions like [id]: https://...
  text = text.replace(/^[ \t]*\[[^\]]+\]:[ \t]+\S+.*$/gm, '');

  const lines = text.split('\n');
  const paragraphs = [];
  let buffer = [];

  const ensurePause = s => {
    const t = s.trim();
    if (!t) return '';
    return /[.!?:;…"'”’)\]]$/.test(t) ? t : t + '.';
  };

  const cleanInline = s => s
    // Images: ![alt](url) -> omit completely so URLs/alt noise aren't read.
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/!\[[^\]]*\]\[[^\]]*\]/g, '')
    // Markdown links: [label](url) or [label][ref] -> label
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1')
    // Autolinks: <https://...> -> link
    .replace(/<https?:\/\/[^>]+>/gi, 'link')
    // Inline code: `code` -> code
    .replace(/`([^`]+)`/g, '$1')
    // HTML tags
    .replace(/<\/?[a-z][^>]*>/gi, ' ')
    // Bold / italic / strikethrough markers (avoid stripping underscores inside snake_case identifiers)
    .replace(/(\*\*|__|~~)([\s\S]*?)\1/g, '$2')
    .replace(/\*([^*\n]+)\*/g, '$1')
    .replace(/(^|[^\w])_([^_\n]+)_(?=[^\w]|$)/g, '$1$2')
    // Unescape Markdown backslash escapes
    .replace(/\\([\\`*_{}[\]()#+\-.!>~|])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

  const flush = () => {
    if (!buffer.length) return;
    const joined = cleanInline(buffer.join(' '));
    buffer = [];
    if (joined) paragraphs.push(ensurePause(joined));
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flush();
      continue;
    }
    // Horizontal rules (---, ***, ___)
    if (/^([-*_])(?:\s*\1){2,}$/.test(trimmed)) {
      flush();
      continue;
    }
    // Markdown table delimiter row (| --- | :---: |)
    if (/^\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$/.test(trimmed)) {
      continue;
    }
    // Strip leading blockquote markers (> )
    let line = trimmed.replace(/^(?:>\s*)+/, '').trim();
    // Strip GitHub callout tags ([!NOTE], [!TIP], etc.)
    line = line.replace(/^\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/i, '').trim();
    if (!line) {
      flush();
      continue;
    }
    // ATX Headings (# Heading) -> own paused line
    const heading = /^#{1,6}\s+(.+?)\s*#*$/.exec(line);
    if (heading) {
      flush();
      const cleaned = cleanInline(heading[1]);
      if (cleaned) paragraphs.push(ensurePause(cleaned));
      continue;
    }
    // List items (- item, * item, 1. item, - [x] task) -> own paused line
    const listItem = /^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.+)$/.exec(line);
    if (listItem) {
      flush();
      const cleaned = cleanInline(listItem[1]);
      if (cleaned) paragraphs.push(ensurePause(cleaned));
      continue;
    }
    // Table data row (| col1 | col2 |) -> comma-separated paused line
    if (/^\|.*\|$/.test(line)) {
      flush();
      const cells = line.replace(/^\||\|$/g, '').split('|').map(c => cleanInline(c)).filter(Boolean);
      if (cells.length) paragraphs.push(ensurePause(cells.join(', ')));
      continue;
    }
    // Regular prose line (soft wraps join cleanly into the current paragraph)
    buffer.push(line);
  }
  flush();

  return paragraphs.join(' ').replace(/\s+/g, ' ').trim();
}
