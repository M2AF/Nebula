// Zero-dependency VS Code–grade syntax tokenizer for the built-in Code Explorer.
// Produces safe per-line token arrays: Array<Array<{ type: string, text: string }>>.
// Token types map directly to CSS classes (.tok-keyword, .tok-control, .tok-fn, .tok-type, .tok-string, etc.).

const CONTROL_WORDS = {
  js: new Set(['import', 'export', 'from', 'as', 'default', 'return', 'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'break', 'continue', 'try', 'catch', 'finally', 'throw', 'await', 'yield', 'with']),
  py: new Set(['import', 'from', 'as', 'return', 'if', 'elif', 'else', 'for', 'while', 'break', 'continue', 'try', 'except', 'finally', 'raise', 'with', 'yield', 'pass', 'match', 'case', 'assert']),
  c: new Set(['if', 'else', 'for', 'while', 'do', 'switch', 'case', 'default', 'break', 'continue', 'return', 'goto', 'try', 'catch', 'throw', 'using', 'import', 'package', 'await', 'yield', 'defer', 'select', 'match']),
  rust: new Set(['use', 'return', 'if', 'else', 'for', 'while', 'loop', 'match', 'break', 'continue', 'await', 'yield', 'where', 'in']),
  shell: new Set(['if', 'then', 'else', 'elif', 'fi', 'for', 'in', 'do', 'done', 'while', 'until', 'case', 'esac', 'return', 'exit', 'break', 'continue', 'foreach', 'switch', 'try', 'catch', 'finally', 'throw']),
  sql: new Set(['select', 'from', 'where', 'join', 'inner', 'left', 'right', 'outer', 'full', 'on', 'group', 'by', 'order', 'having', 'limit', 'offset', 'union', 'all', 'distinct', 'insert', 'into', 'values', 'update', 'set', 'delete', 'create', 'alter', 'drop', 'table', 'view', 'index', 'as', 'and', 'or', 'not', 'in', 'is', 'like', 'between', 'case', 'when', 'then', 'else', 'end'])
};

const KEYWORD_WORDS = {
  js: new Set(['const', 'let', 'var', 'function', 'class', 'extends', 'implements', 'interface', 'type', 'enum', 'namespace', 'declare', 'abstract', 'public', 'private', 'protected', 'readonly', 'static', 'async', 'new', 'delete', 'typeof', 'instanceof', 'void', 'in', 'of', 'this', 'super', 'get', 'set', 'constructor', 'keyof', 'infer', 'satisfies']),
  py: new Set(['def', 'class', 'lambda', 'async', 'await', 'global', 'nonlocal', 'del', 'and', 'or', 'not', 'in', 'is', 'self', 'cls']),
  c: new Set(['const', 'let', 'var', 'auto', 'static', 'extern', 'inline', 'virtual', 'override', 'final', 'public', 'private', 'protected', 'class', 'struct', 'enum', 'union', 'typedef', 'template', 'typename', 'namespace', 'new', 'delete', 'sizeof', 'typeof', 'void', 'int', 'long', 'short', 'char', 'float', 'double', 'bool', 'boolean', 'byte', 'signed', 'unsigned', 'uint8_t', 'uint16_t', 'uint32_t', 'uint64_t', 'int32_t', 'int64_t', 'size_t', 'string', 'func', 'interface', 'type', 'map', 'chan', 'go', 'this', 'super', 'self', 'async', 'val', 'fun', 'object', 'data', 'sealed', 'abstract', 'final', 'readonly', 'ref', 'out', 'in']),
  rust: new Set(['fn', 'let', 'mut', 'const', 'static', 'pub', 'mod', 'crate', 'struct', 'enum', 'impl', 'trait', 'type', 'async', 'move', 'ref', 'self', 'Self', 'super', 'unsafe', 'extern', 'dyn', 'as', 'box', 'macro_rules']),
  shell: new Set(['function', 'local', 'export', 'readonly', 'declare', 'set', 'unset', 'param', 'begin', 'process', 'end', 'filter', 'class', 'enum', 'echo', 'write-output', 'write-host', 'get-item', 'set-item', 'new-item', 'remove-item']),
  sql: new Set(['primary', 'key', 'foreign', 'references', 'unique', 'default', 'null', 'not', 'check', 'constraint', 'int', 'integer', 'bigint', 'text', 'varchar', 'char', 'boolean', 'bool', 'float', 'double', 'decimal', 'numeric', 'date', 'timestamp', 'json', 'jsonb', 'uuid', 'blob', 'asc', 'desc', 'exists', 'if'])
};

const CONST_WORDS = {
  js: new Set(['true', 'false', 'null', 'undefined', 'NaN', 'Infinity', 'globalThis', 'window', 'document', 'process', 'console']),
  py: new Set(['True', 'False', 'None', 'Ellipsis', 'NotImplemented']),
  c: new Set(['true', 'false', 'null', 'nullptr', 'NULL', 'nil', 'TRUE', 'FALSE']),
  rust: new Set(['true', 'false', 'None', 'Some', 'Ok', 'Err']),
  shell: new Set(['true', 'false', '$true', '$false', '$null']),
  sql: new Set(['true', 'false', 'null'])
};

const BUILTIN_TYPES = new Set([
  'Array', 'Object', 'String', 'Number', 'Boolean', 'Symbol', 'BigInt', 'Function',
  'Promise', 'Map', 'Set', 'WeakMap', 'WeakSet', 'Date', 'RegExp', 'Error', 'TypeError',
  'RangeError', 'SyntaxError', 'URL', 'URLSearchParams', 'Buffer', 'Uint8Array', 'Int32Array',
  'Float32Array', 'Float64Array', 'ArrayBuffer', 'DataView', 'Blob', 'File', 'FormData',
  'Headers', 'Request', 'Response', 'AbortController', 'AbortSignal', 'EventTarget',
  'MutationObserver', 'ResizeObserver', 'IntersectionObserver', 'WebSocket', 'JSON', 'Math',
  'Intl', 'Proxy', 'Reflect', 'Record', 'Partial', 'Required', 'Readonly', 'Pick', 'Omit',
  'Option', 'Result', 'Vec', 'Box', 'Arc', 'Rc', 'String', 'str', 'i8', 'i16', 'i32', 'i64',
  'isize', 'u8', 'u16', 'u32', 'u64', 'usize', 'f32', 'f64', 'bool', 'char',
  'dict', 'list', 'tuple', 'set', 'frozenset', 'bytes', 'bytearray', 'int', 'float', 'object', 'Exception'
]);

const REGEX_PREV_TOKENS = new Set(['', '(', '[', '{', ',', ';', ':', '=', '!', '?', '&', '|', '^', '~', '+', '-', '*', '/', '%', '<', '>']);
const REGEX_PREV_WORDS = new Set(['return', 'throw', 'case', 'in', 'of', 'typeof', 'instanceof', 'void', 'delete', 'new', 'yield', 'await']);

function pushLines(lines, type, text) {
  const parts = text.split('\n');
  for (let i = 0; i < parts.length; i++) {
    if (i > 0) lines.push([]);
    if (parts[i]) lines[lines.length - 1].push({ type, text: parts[i] });
  }
}

function familyOf(language) {
  switch (language) {
    case 'javascript': case 'typescript': return 'js';
    case 'python': case 'ruby': case 'perl': case 'r': case 'julia': case 'elixir': return 'py';
    case 'rust': case 'zig': return 'rust';
    case 'c': case 'cpp': case 'csharp': case 'java': case 'kotlin': case 'swift': case 'go': case 'dart': case 'php':
    case 'objc': case 'scala': case 'groovy': case 'shader': case 'solidity': case 'verilog': case 'prisma': return 'c';
    case 'shell': case 'powershell': case 'batch': case 'ahk': case 'nsis': return 'shell';
    case 'sql': case 'lua': case 'haskell': case 'vhdl': case 'graphql': return 'sql';
    case 'json': return 'json';
    case 'html': case 'xml': return 'xml';
    case 'css': return 'css';
    case 'markdown': case 'rst': case 'asciidoc': return 'markdown';
    case 'yaml': case 'toml': case 'ini': case 'hcl': case 'nix': case 'proto': case 'nginx': case 'diff': case 'latex': return 'config';
    case 'fsharp': case 'vb': case 'erlang': case 'clojure': case 'ocaml': case 'lisp': case 'asm': case 'pascal': case 'fortran': case 'cobol': return 'c';
    default: return 'plain';
  }
}

function tokenizeJson(code) {
  const lines = [[]];
  const re = /("(?:\\.|[^"\\])*")(\s*:)?|(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b|([{}[\]:,])|(\s+|.)/g;
  let m;
  while ((m = re.exec(code)) !== null) {
    if (m[1]) {
      pushLines(lines, m[2] ? 'prop' : 'string', m[1]);
      if (m[2]) pushLines(lines, 'punct', m[2]);
    } else if (m[3]) pushLines(lines, 'comment', m[3]);
    else if (m[4]) pushLines(lines, 'number', m[4]);
    else if (m[5]) pushLines(lines, 'const', m[5]);
    else if (m[6]) pushLines(lines, 'punct', m[6]);
    else pushLines(lines, 'plain', m[7]);
  }
  return lines;
}

function tokenizeXml(code) {
  const lines = [[]];
  const len = code.length;
  let i = 0;
  while (i < len) {
    if (code.startsWith('<!--', i)) {
      const end = code.indexOf('-->', i + 4);
      const stop = end === -1 ? len : end + 3;
      pushLines(lines, 'comment', code.slice(i, stop));
      i = stop;
      continue;
    }
    if (code.startsWith('<!', i)) {
      const end = code.indexOf('>', i + 2);
      const stop = end === -1 ? len : end + 1;
      pushLines(lines, 'keyword', code.slice(i, stop));
      i = stop;
      continue;
    }
    if (code[i] === '<' && /[a-zA-Z/?]/.test(code[i + 1] || '')) {
      const end = code.indexOf('>', i + 1);
      const stop = end === -1 ? len : end + 1;
      const chunk = code.slice(i, stop);
      // Parse tag start, tag name, attributes, and closing bracket
      const tagRe = /(<\/?\??)([a-zA-Z_][\w:-]*)|([a-zA-Z_:][\w:.-]*)(\s*=\s*)("[^"]*"|'[^']*'|[^\s"'=<>`]+)|([a-zA-Z_:][\w:.-]*)|(\/?>)|(\s+|.)/g;
      let tm;
      while ((tm = tagRe.exec(chunk)) !== null) {
        if (tm[1]) { pushLines(lines, 'punct', tm[1]); pushLines(lines, 'tag', tm[2]); }
        else if (tm[3]) { pushLines(lines, 'attr', tm[3]); pushLines(lines, 'punct', tm[4]); pushLines(lines, 'string', tm[5]); }
        else if (tm[6]) pushLines(lines, 'attr', tm[6]);
        else if (tm[7]) pushLines(lines, 'punct', tm[7]);
        else pushLines(lines, 'plain', tm[8]);
      }
      i = stop;
      continue;
    }
    const next = code.indexOf('<', i + 1);
    const stop = next === -1 ? len : next;
    pushLines(lines, 'plain', code.slice(i, stop));
    i = stop;
  }
  return lines;
}

function tokenizeCss(code) {
  const lines = [[]];
  let i = 0;
  const len = code.length;
  let inBlock = 0;
  while (i < len) {
    if (code.startsWith('/*', i)) {
      const end = code.indexOf('*/', i + 2);
      const stop = end === -1 ? len : end + 2;
      pushLines(lines, 'comment', code.slice(i, stop));
      i = stop; continue;
    }
    if (code[i] === '"' || code[i] === "'") {
      const q = code[i]; let j = i + 1;
      while (j < len && code[j] !== q) { if (code[j] === '\\') j++; j++; }
      const stop = Math.min(len, j + 1);
      pushLines(lines, 'string', code.slice(i, stop));
      i = stop; continue;
    }
    if (code[i] === '{') { inBlock++; pushLines(lines, 'punct', '{'); i++; continue; }
    if (code[i] === '}') { inBlock = Math.max(0, inBlock - 1); pushLines(lines, 'punct', '}'); i++; continue; }
    if (code[i] === '@') {
      const m = /^@[a-zA-Z-]+/.exec(code.slice(i));
      if (m) { pushLines(lines, 'control', m[0]); i += m[0].length; continue; }
    }
    if (inBlock > 0) {
      const prop = /^((?:--)?[a-zA-Z_-][\w-]*)(\s*:)/.exec(code.slice(i));
      if (prop) {
        pushLines(lines, 'prop', prop[1]);
        pushLines(lines, 'punct', prop[2]);
        i += prop[0].length; continue;
      }
      const hex = /^#[0-9a-fA-F]{3,8}\b/.exec(code.slice(i));
      if (hex) { pushLines(lines, 'string', hex[0]); i += hex[0].length; continue; }
      const num = /^-?\d+(?:\.\d+)?(?:px|rem|em|vh|vw|dvh|dvw|%|deg|ms|s|fr|ch|vmin|vmax)?\b/.exec(code.slice(i));
      if (num) { pushLines(lines, 'number', num[0]); i += num[0].length; continue; }
      const fn = /^([a-zA-Z_-][\w-]*)(\()/.exec(code.slice(i));
      if (fn) { pushLines(lines, 'fn', fn[1]); pushLines(lines, 'punct', '('); i += fn[0].length; continue; }
      const kw = /^!important\b/.exec(code.slice(i));
      if (kw) { pushLines(lines, 'control', kw[0]); i += kw[0].length; continue; }
    } else {
      const sel = /^([.#]?[a-zA-Z_][\w-]*|::?[a-zA-Z-]+(?:\([^)]*\))?|\[[^\]]+\])/.exec(code.slice(i));
      if (sel) { pushLines(lines, 'tag', sel[0]); i += sel[0].length; continue; }
    }
    const plain = /^[^\s/{}"'@#0-9a-zA-Z_.:![-]+|^\s+|^./.exec(code.slice(i));
    pushLines(lines, 'plain', plain[0]);
    i += plain[0].length;
  }
  return lines;
}

function tokenizeMarkdown(code) {
  const lines = [];
  let inFence = false;
  for (const line of code.split('\n')) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      lines.push([{ type: 'comment', text: line }]);
      continue;
    }
    if (inFence) {
      lines.push([{ type: 'string', text: line }]);
      continue;
    }
    if (/^\s*#{1,6}\s/.test(line)) {
      lines.push([{ type: 'keyword', text: line }]);
      continue;
    }
    const tokens = [];
    const re = /(`[^`]+`)|(\*\*[^*]+\*\*|__[^_]+__)|(\[[^\]]+\]\([^)]+\))|(^>\s.*$)|(^\s*[-*+]\s|\s*\d+\.\s)|([^`*_[\]>]+|.)/g;
    let m;
    while ((m = re.exec(line)) !== null) {
      if (m[1]) tokens.push({ type: 'string', text: m[1] });
      else if (m[2]) tokens.push({ type: 'type', text: m[2] });
      else if (m[3]) tokens.push({ type: 'fn', text: m[3] });
      else if (m[4]) tokens.push({ type: 'comment', text: m[4] });
      else if (m[5]) tokens.push({ type: 'control', text: m[5] });
      else tokens.push({ type: 'plain', text: m[6] });
    }
    lines.push(tokens);
  }
  return lines;
}

function tokenizeConfig(code) {
  const lines = [];
  for (const line of code.split('\n')) {
    if (/^\s*[#;]/.test(line)) { lines.push([{ type: 'comment', text: line }]); continue; }
    if (/^\s*\[[^\]]+\]\s*$/.test(line)) { lines.push([{ type: 'type', text: line }]); continue; }
    const m = /^(\s*-?\s*)([a-zA-Z0-9_.-]+)(\s*[:=]\s*)(.*)$/.exec(line);
    if (!m) { lines.push([{ type: 'plain', text: line }]); continue; }
    const tokens = [];
    if (m[1]) tokens.push({ type: 'punct', text: m[1] });
    tokens.push({ type: 'prop', text: m[2] });
    tokens.push({ type: 'punct', text: m[3] });
    const rest = m[4];
    if (/^(true|false|yes|no|null|on|off)\b/i.test(rest)) tokens.push({ type: 'const', text: rest });
    else if (/^-?\d+(?:\.\d+)?$/.test(rest.trim())) tokens.push({ type: 'number', text: rest });
    else if (/^["']/.test(rest.trim())) tokens.push({ type: 'string', text: rest });
    else tokens.push({ type: 'string', text: rest });
    lines.push(tokens);
  }
  return lines;
}

function tokenizeCodeFamily(code, family) {
  const lines = [[]];
  const controls = CONTROL_WORDS[family] || new Set();
  const keywords = KEYWORD_WORDS[family] || new Set();
  const consts = CONST_WORDS[family] || new Set();
  const len = code.length;
  let i = 0;
  let prevSig = '';
  let prevWord = '';

  const isIdentStart = ch => /[a-zA-Z_$]/.test(ch);
  const isIdentPart = ch => /[a-zA-Z0-9_$]/.test(ch);

  while (i < len) {
    const ch = code[i];
    const next = code[i + 1] || '';

    // Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      let j = i + 1;
      while (j < len && (code[j] === ' ' || code[j] === '\t' || code[j] === '\n' || code[j] === '\r')) j++;
      pushLines(lines, 'plain', code.slice(i, j));
      i = j; continue;
    }

    // Line comments
    if ((family === 'js' || family === 'c' || family === 'rust') && ch === '/' && next === '/') {
      const end = code.indexOf('\n', i);
      const stop = end === -1 ? len : end;
      pushLines(lines, 'comment', code.slice(i, stop));
      i = stop; continue;
    }
    if ((family === 'py' || family === 'shell') && ch === '#') {
      const end = code.indexOf('\n', i);
      const stop = end === -1 ? len : end;
      pushLines(lines, 'comment', code.slice(i, stop));
      i = stop; continue;
    }
    if (family === 'sql' && ch === '-' && next === '-') {
      const end = code.indexOf('\n', i);
      const stop = end === -1 ? len : end;
      pushLines(lines, 'comment', code.slice(i, stop));
      i = stop; continue;
    }

    // Block comments
    if ((family === 'js' || family === 'c' || family === 'rust' || family === 'sql') && ch === '/' && next === '*') {
      const end = code.indexOf('*/', i + 2);
      const stop = end === -1 ? len : end + 2;
      pushLines(lines, 'comment', code.slice(i, stop));
      i = stop; continue;
    }
    if (family === 'shell' && ch === '<' && next === '#') {
      const end = code.indexOf('#>', i + 2);
      const stop = end === -1 ? len : end + 2;
      pushLines(lines, 'comment', code.slice(i, stop));
      i = stop; continue;
    }

    // Preprocessor / Decorators / Attributes
    if (family === 'c' && ch === '#') {
      const m = /^#[a-zA-Z_]\w*/.exec(code.slice(i));
      if (m) { pushLines(lines, 'control', m[0]); i += m[0].length; prevSig = '#'; prevWord = ''; continue; }
    }
    if ((family === 'py' || family === 'js' || family === 'c') && ch === '@') {
      const m = /^@[a-zA-Z_][\w.]*/.exec(code.slice(i));
      if (m) { pushLines(lines, 'type', m[0]); i += m[0].length; prevSig = '@'; prevWord = ''; continue; }
    }

    // Python triple-quoted strings
    if (family === 'py' && (code.startsWith('"""', i) || code.startsWith("'''", i))) {
      const q = code.slice(i, i + 3);
      let j = i + 3;
      while (j < len && !code.startsWith(q, j)) { if (code[j] === '\\') j++; j++; }
      const stop = Math.min(len, j + 3);
      pushLines(lines, 'string', code.slice(i, stop));
      i = stop; prevSig = 'str'; prevWord = ''; continue;
    }

    // Template literal strings (JS/TS)
    if (family === 'js' && ch === '`') {
      let j = i + 1;
      let buf = '`';
      while (j < len) {
        if (code[j] === '\\' && j + 1 < len) { buf += code[j] + code[j + 1]; j += 2; continue; }
        if (code[j] === '`') { buf += '`'; j++; break; }
        if (code[j] === '$' && code[j + 1] === '{') {
          if (buf) { pushLines(lines, 'string', buf); buf = ''; }
          pushLines(lines, 'punct', '${');
          j += 2;
          let depth = 1;
          const exprStart = j;
          while (j < len && depth > 0) {
            if (code[j] === '{') depth++;
            else if (code[j] === '}') depth--;
            if (depth > 0) j++;
          }
          const inner = tokenizeCodeFamily(code.slice(exprStart, j), 'js');
          for (let li = 0; li < inner.length; li++) {
            if (li > 0) lines.push([]);
            for (const tok of inner[li]) lines[lines.length - 1].push(tok);
          }
          if (j < len && code[j] === '}') { pushLines(lines, 'punct', '}'); j++; }
          continue;
        }
        buf += code[j++];
      }
      if (buf) pushLines(lines, 'string', buf);
      i = j; prevSig = 'str'; prevWord = ''; continue;
    }

    // Single or double quoted strings
    if (ch === '"' || ch === "'") {
      // Rust lifetime `'a` vs char literal `'x'`
      if (family === 'rust' && ch === "'" && /[a-zA-Z_]/.test(next) && code[i + 2] !== "'") {
        const m = /^'[a-zA-Z_]\w*/.exec(code.slice(i));
        if (m) { pushLines(lines, 'type', m[0]); i += m[0].length; prevSig = 'id'; prevWord = ''; continue; }
      }
      let j = i + 1;
      while (j < len && code[j] !== ch && code[j] !== '\n') {
        if (code[j] === '\\') j++;
        j++;
      }
      const stop = j < len && code[j] === ch ? j + 1 : j;
      pushLines(lines, 'string', code.slice(i, stop));
      i = stop; prevSig = 'str'; prevWord = ''; continue;
    }

    // JS/TS regex literal
    if (family === 'js' && ch === '/' && next !== '/' && next !== '*' && (REGEX_PREV_TOKENS.has(prevSig) || REGEX_PREV_WORDS.has(prevWord))) {
      let j = i + 1;
      let inClass = false;
      let closed = false;
      while (j < len && code[j] !== '\n') {
        if (code[j] === '\\') { j += 2; continue; }
        if (code[j] === '[') inClass = true;
        else if (code[j] === ']') inClass = false;
        else if (code[j] === '/' && !inClass) { closed = true; j++; break; }
        j++;
      }
      if (closed) {
        while (j < len && /[dgimsuvy]/.test(code[j])) j++;
        pushLines(lines, 'regex', code.slice(i, j));
        i = j; prevSig = 'regex'; prevWord = ''; continue;
      }
    }

    // Numbers
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(next))) {
      const m = /^(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?[\d_]+)?)[nufUL]*/.exec(code.slice(i));
      if (m) {
        pushLines(lines, 'number', m[0]);
        i += m[0].length; prevSig = 'num'; prevWord = ''; continue;
      }
    }

    // PowerShell / Shell $variables
    if (family === 'shell' && ch === '$') {
      const m = /^\$(?:\{[^}]+\}|[a-zA-Z_][\w:]*|[?@$#*!0-9])/.exec(code.slice(i));
      if (m) {
        const type = consts.has(m[0].toLowerCase()) ? 'const' : 'prop';
        pushLines(lines, type, m[0]);
        i += m[0].length; prevSig = 'id'; prevWord = ''; continue;
      }
    }

    // Identifiers, keywords, functions, types, properties
    if (isIdentStart(ch)) {
      let j = i + 1;
      while (j < len && isIdentPart(code[j])) j++;
      const word = code.slice(i, j);
      const cmp = family === 'sql' || family === 'shell' ? word.toLowerCase() : word;
      let k = j;
      while (k < len && (code[k] === ' ' || code[k] === '\t')) k++;
      const nextChar = code[k] || '';

      let type = 'ident';
      if (controls.has(cmp)) type = 'control';
      else if (keywords.has(cmp)) type = 'keyword';
      else if (consts.has(cmp)) type = 'const';
      else if (prevWord === 'function' || prevWord === 'def' || prevWord === 'fn' || prevWord === 'func' || prevWord === 'fun') type = 'fn';
      else if (prevWord === 'class' || prevWord === 'extends' || prevWord === 'implements' || prevWord === 'interface' || prevWord === 'struct' || prevWord === 'enum' || prevWord === 'trait' || prevWord === 'new') type = 'type';
      else if (nextChar === '(') type = BUILTIN_TYPES.has(word) ? 'type' : 'fn';
      else if (BUILTIN_TYPES.has(word)) type = 'type';
      else if (/^[A-Z][A-Z0-9_]{2,}$/.test(word)) type = 'const';
      else if (/^[A-Z][a-zA-Z0-9]*$/.test(word) && word.length > 1) type = 'type';
      else if (prevSig === '.' || nextChar === ':') type = 'prop';

      pushLines(lines, type, word);
      i = j;
      prevSig = 'id';
      prevWord = cmp;
      continue;
    }

    // Operators and punctuation
    if (/[()[\]{}.,;:?]/.test(ch)) {
      pushLines(lines, 'punct', ch);
      i++; prevSig = ch; prevWord = ''; continue;
    }
    const op = /^(?:===|!==|=>|<=|>=|&&|\|\||\?\?|\.\.\.|<<|>>|::|->|\+\+|--|[+\-*/%=!<>&|^~])/.exec(code.slice(i));
    if (op) {
      pushLines(lines, 'op', op[0]);
      i += op[0].length; prevSig = op[0][op[0].length - 1]; prevWord = ''; continue;
    }

    pushLines(lines, 'plain', ch);
    i++; prevSig = ch; prevWord = '';
  }

  return lines;
}

/**
 * Tokenize `code` for `language` into an array of lines, each an array of `{ type, text }` spans.
 * Safe for direct textContent DOM rendering (never produces raw HTML).
 */
export function highlightLines(code, language = 'plaintext') {
  const normalized = String(code ?? '').replace(/\r\n/g, '\n');
  const family = familyOf(language);
  if (family === 'plain') return normalized.split('\n').map(line => (line ? [{ type: 'plain', text: line }] : []));
  if (family === 'json') return tokenizeJson(normalized);
  if (family === 'xml') return tokenizeXml(normalized);
  if (family === 'css') return tokenizeCss(normalized);
  if (family === 'markdown') return tokenizeMarkdown(normalized);
  if (family === 'config') return tokenizeConfig(normalized);
  return tokenizeCodeFamily(normalized, family);
}
