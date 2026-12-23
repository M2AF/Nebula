// Shared, browser-safe catalog of VS Code & Notepad++ code editor languages and file types.
// Used by both the Electron main process (code-explorer.mjs, desktop.mjs) and renderer (code-explorer-ui.mjs).

export const CODE_FILE_TYPES = Object.freeze([
  { id: 'plaintext', label: 'Plain Text', extensions: ['txt', 'text', 'log', 'out', 'nfo', 'asc'], defaultExt: 'txt', badge: 'TXT' },
  { id: 'javascript', label: 'JavaScript', extensions: ['js', 'mjs', 'cjs', 'es6', 'pac'], defaultExt: 'js', badge: 'JS' },
  { id: 'javascript', label: 'JavaScript JSX', extensions: ['jsx'], defaultExt: 'jsx', badge: 'JSX', filterOnly: true },
  { id: 'typescript', label: 'TypeScript', extensions: ['ts', 'mts', 'cts'], defaultExt: 'ts', badge: 'TS' },
  { id: 'typescript', label: 'TypeScript JSX', extensions: ['tsx'], defaultExt: 'tsx', badge: 'TSX', filterOnly: true },
  { id: 'html', label: 'HTML', extensions: ['html', 'htm', 'xhtml', 'shtml', 'mhtml', 'hta'], defaultExt: 'html', badge: '<>' },
  { id: 'css', label: 'CSS', extensions: ['css'], defaultExt: 'css', badge: '#' },
  { id: 'css', label: 'SCSS', extensions: ['scss'], defaultExt: 'scss', badge: 'SCS', filterOnly: true },
  { id: 'css', label: 'Sass', extensions: ['sass'], defaultExt: 'sass', badge: 'SAS', filterOnly: true },
  { id: 'css', label: 'Less', extensions: ['less'], defaultExt: 'less', badge: 'LES', filterOnly: true },
  { id: 'json', label: 'JSON', extensions: ['json', 'json5', 'webmanifest', 'ipynb', 'map', 'geojson'], defaultExt: 'json', badge: '{}' },
  { id: 'json', label: 'JSON with Comments', extensions: ['jsonc'], defaultExt: 'jsonc', badge: '{}', filterOnly: true },
  { id: 'json', label: 'JSON Lines', extensions: ['jsonl', 'ndjson'], defaultExt: 'jsonl', badge: '{}', filterOnly: true },
  { id: 'xml', label: 'XML', extensions: ['xml', 'xsd', 'xsl', 'xslt', 'plist', 'csproj', 'vbproj', 'fsproj', 'vcxproj', 'props', 'targets', 'xaml', 'rss', 'atom', 'pom', 'manifest', 'resx', 'wsdl', 'dtd'], defaultExt: 'xml', badge: '<>' },
  { id: 'xml', label: 'SVG', extensions: ['svg'], defaultExt: 'svg', badge: 'SVG', filterOnly: true },
  { id: 'markdown', label: 'Markdown', extensions: ['md', 'markdown', 'mdown', 'mkd', 'mkdn', 'mdx'], defaultExt: 'md', badge: 'MD' },
  { id: 'python', label: 'Python', extensions: ['py', 'pyw', 'pyi', 'py3', 'pyx', 'pxd', 'rpy', 'cpy'], defaultExt: 'py', badge: 'PY' },
  { id: 'c', label: 'C', extensions: ['c', 'h', 'i'], defaultExt: 'c', badge: 'C' },
  { id: 'cpp', label: 'C++', extensions: ['cpp', 'cc', 'cxx', 'c++', 'hpp', 'hh', 'hxx', 'h++', 'inl', 'tpp', 'cu', 'cuh', 'ino'], defaultExt: 'cpp', badge: 'C++' },
  { id: 'csharp', label: 'C#', extensions: ['cs', 'csx', 'cake'], defaultExt: 'cs', badge: 'C#' },
  { id: 'java', label: 'Java', extensions: ['java', 'jav', 'jsp', 'gradle'], defaultExt: 'java', badge: 'JV' },
  { id: 'kotlin', label: 'Kotlin', extensions: ['kt', 'kts'], defaultExt: 'kt', badge: 'KT' },
  { id: 'swift', label: 'Swift', extensions: ['swift'], defaultExt: 'swift', badge: 'SW' },
  { id: 'objc', label: 'Objective-C', extensions: ['m', 'mm'], defaultExt: 'm', badge: 'OC' },
  { id: 'go', label: 'Go', extensions: ['go'], defaultExt: 'go', badge: 'GO' },
  { id: 'rust', label: 'Rust', extensions: ['rs'], defaultExt: 'rs', badge: 'RS' },
  { id: 'zig', label: 'Zig', extensions: ['zig', 'zon'], defaultExt: 'zig', badge: 'ZIG' },
  { id: 'ruby', label: 'Ruby', extensions: ['rb', 'rbw', 'rake', 'gemspec', 'ru', 'erb'], defaultExt: 'rb', badge: 'RB' },
  { id: 'php', label: 'PHP', extensions: ['php', 'phtml', 'php3', 'php4', 'php5', 'phps', 'inc'], defaultExt: 'php', badge: 'PHP' },
  { id: 'perl', label: 'Perl', extensions: ['pl', 'pm', 't', 'pod', 'cgi'], defaultExt: 'pl', badge: 'PL' },
  { id: 'lua', label: 'Lua', extensions: ['lua', 'luau'], defaultExt: 'lua', badge: 'LUA' },
  { id: 'dart', label: 'Dart', extensions: ['dart'], defaultExt: 'dart', badge: 'DRT' },
  { id: 'r', label: 'R', extensions: ['r', 'rmd', 'rprofile'], defaultExt: 'r', badge: 'R' },
  { id: 'julia', label: 'Julia', extensions: ['jl'], defaultExt: 'jl', badge: 'JL' },
  { id: 'scala', label: 'Scala', extensions: ['scala', 'sc', 'sbt'], defaultExt: 'scala', badge: 'SC' },
  { id: 'groovy', label: 'Groovy', extensions: ['groovy', 'gvy', 'gy', 'gsh'], defaultExt: 'groovy', badge: 'GV' },
  { id: 'fsharp', label: 'F#', extensions: ['fs', 'fsi', 'fsx', 'fsscript'], defaultExt: 'fs', badge: 'F#' },
  { id: 'vb', label: 'Visual Basic', extensions: ['vb', 'vbs', 'bas', 'cls', 'frm'], defaultExt: 'vb', badge: 'VB' },
  { id: 'haskell', label: 'Haskell', extensions: ['hs', 'lhs'], defaultExt: 'hs', badge: 'HS' },
  { id: 'elixir', label: 'Elixir', extensions: ['ex', 'exs'], defaultExt: 'ex', badge: 'EX' },
  { id: 'erlang', label: 'Erlang', extensions: ['erl', 'hrl'], defaultExt: 'erl', badge: 'ERL' },
  { id: 'clojure', label: 'Clojure', extensions: ['clj', 'cljs', 'cljc', 'edn'], defaultExt: 'clj', badge: 'CLJ' },
  { id: 'ocaml', label: 'OCaml', extensions: ['ml', 'mli'], defaultExt: 'ml', badge: 'ML' },
  { id: 'lisp', label: 'Lisp / Scheme', extensions: ['lisp', 'lsp', 'cl', 'el', 'scm', 'ss', 'rkt'], defaultExt: 'lisp', badge: 'LSP' },
  { id: 'asm', label: 'Assembly', extensions: ['asm', 's', 'nasm', 'masm'], defaultExt: 'asm', badge: 'ASM' },
  { id: 'pascal', label: 'Pascal / Delphi', extensions: ['pas', 'pp', 'dpr', 'dfm', 'lpr'], defaultExt: 'pas', badge: 'PAS' },
  { id: 'fortran', label: 'Fortran', extensions: ['f', 'for', 'f90', 'f95', 'f03', 'f08'], defaultExt: 'f90', badge: 'F90' },
  { id: 'cobol', label: 'COBOL', extensions: ['cob', 'cbl', 'cpy'], defaultExt: 'cob', badge: 'COB' },
  { id: 'shell', label: 'Shell Script', extensions: ['sh', 'bash', 'zsh', 'ksh', 'csh', 'tcsh', 'fish', 'awk', 'sed'], defaultExt: 'sh', badge: 'SH' },
  { id: 'powershell', label: 'PowerShell', extensions: ['ps1', 'psm1', 'psd1', 'ps1xml'], defaultExt: 'ps1', badge: 'PS' },
  { id: 'batch', label: 'Batch', extensions: ['bat', 'cmd', 'nt'], defaultExt: 'bat', badge: 'BAT' },
  { id: 'sql', label: 'SQL', extensions: ['sql', 'ddl', 'dml', 'psql', 'mysql', 'sqlite', 'plsql', 'dsql'], defaultExt: 'sql', badge: 'SQL' },
  { id: 'graphql', label: 'GraphQL', extensions: ['graphql', 'gql'], defaultExt: 'graphql', badge: 'GQL' },
  { id: 'proto', label: 'Protocol Buffers', extensions: ['proto'], defaultExt: 'proto', badge: 'PB' },
  { id: 'yaml', label: 'YAML', extensions: ['yml', 'yaml'], defaultExt: 'yml', badge: 'YML' },
  { id: 'toml', label: 'TOML', extensions: ['toml'], defaultExt: 'toml', badge: 'TML' },
  { id: 'ini', label: 'Config', extensions: ['ini', 'cfg', 'conf', 'config', 'properties', 'inf', 'reg', 'env', 'editorconfig', 'gitignore', 'gitattributes', 'npmrc', 'dockerignore', 'htaccess', 'service', 'desktop', 'sln'], defaultExt: 'ini', badge: 'CFG' },
  { id: 'plaintext', label: 'CSV / TSV', extensions: ['csv', 'tsv'], defaultExt: 'csv', badge: 'CSV', filterOnly: true },
  { id: 'diff', label: 'Diff / Patch', extensions: ['diff', 'patch'], defaultExt: 'diff', badge: 'DIF' },
  { id: 'shell', label: 'Dockerfile', extensions: ['dockerfile'], defaultExt: 'dockerfile', badge: 'DKR', filterOnly: true },
  { id: 'shell', label: 'Makefile', extensions: ['mk', 'mak', 'make'], defaultExt: 'mk', badge: 'MK', filterOnly: true },
  { id: 'shell', label: 'CMake', extensions: ['cmake'], defaultExt: 'cmake', badge: 'CMK', filterOnly: true },
  { id: 'hcl', label: 'Terraform / HCL', extensions: ['tf', 'tfvars', 'hcl'], defaultExt: 'tf', badge: 'TF' },
  { id: 'nix', label: 'Nix', extensions: ['nix'], defaultExt: 'nix', badge: 'NIX' },
  { id: 'latex', label: 'LaTeX / TeX', extensions: ['tex', 'sty', 'bib', 'ltx'], defaultExt: 'tex', badge: 'TEX' },
  { id: 'rst', label: 'reStructuredText', extensions: ['rst'], defaultExt: 'rst', badge: 'RST' },
  { id: 'asciidoc', label: 'AsciiDoc', extensions: ['adoc', 'asciidoc', 'asc'], defaultExt: 'adoc', badge: 'ADC' },
  { id: 'html', label: 'Vue', extensions: ['vue'], defaultExt: 'vue', badge: 'VUE', filterOnly: true },
  { id: 'html', label: 'Svelte', extensions: ['svelte'], defaultExt: 'svelte', badge: 'SVL', filterOnly: true },
  { id: 'html', label: 'Astro', extensions: ['astro'], defaultExt: 'astro', badge: 'AST', filterOnly: true },
  { id: 'html', label: 'Handlebars / Mustache', extensions: ['hbs', 'handlebars', 'mustache'], defaultExt: 'hbs', badge: 'HBS', filterOnly: true },
  { id: 'html', label: 'Jinja / Liquid / Twig', extensions: ['j2', 'jinja', 'jinja2', 'liquid', 'twig'], defaultExt: 'jinja2', badge: 'J2', filterOnly: true },
  { id: 'html', label: 'EJS / Pug', extensions: ['ejs', 'pug', 'jade'], defaultExt: 'ejs', badge: 'EJS', filterOnly: true },
  { id: 'shader', label: 'Shader (GLSL / HLSL / WGSL)', extensions: ['glsl', 'vert', 'frag', 'geom', 'comp', 'tesc', 'tese', 'hlsl', 'fx', 'wgsl', 'shader'], defaultExt: 'glsl', badge: 'SHD' },
  { id: 'solidity', label: 'Solidity', extensions: ['sol'], defaultExt: 'sol', badge: 'SOL' },
  { id: 'verilog', label: 'Verilog / SystemVerilog', extensions: ['v', 'sv', 'svh', 'vh'], defaultExt: 'v', badge: 'VLG' },
  { id: 'vhdl', label: 'VHDL', extensions: ['vhd', 'vhdl'], defaultExt: 'vhd', badge: 'VHD' },
  { id: 'ahk', label: 'AutoHotkey', extensions: ['ahk', 'ah2'], defaultExt: 'ahk', badge: 'AHK' },
  { id: 'nsis', label: 'NSIS / Inno Setup', extensions: ['nsi', 'nsh', 'iss'], defaultExt: 'nsi', badge: 'NSI' },
  { id: 'prisma', label: 'Prisma', extensions: ['prisma'], defaultExt: 'prisma', badge: 'PRS' },
  { id: 'nginx', label: 'Nginx / Apache', extensions: ['nginx', 'vcl', 'vhost'], defaultExt: 'nginx', badge: 'NGX' },
  { id: 'hcl', label: 'Docker Compose', extensions: ['yml', 'yaml'], defaultExt: 'yml', badge: 'YML', filterOnly: true, skipExtMap: true }
]);

const LANGUAGE_BY_NAME = Object.freeze({
  dockerfile: 'shell',
  containerfile: 'shell',
  makefile: 'shell',
  gnumakefile: 'shell',
  'cmakelists.txt': 'shell',
  justfile: 'shell',
  jenkinsfile: 'groovy',
  vagrantfile: 'ruby',
  gemfile: 'ruby',
  rakefile: 'ruby',
  podfile: 'ruby',
  procfile: 'yaml',
  '.gitignore': 'ini',
  '.gitattributes': 'ini',
  '.gitmodules': 'ini',
  '.npmrc': 'ini',
  '.yarnrc': 'yaml',
  '.editorconfig': 'ini',
  '.env': 'ini',
  '.dockerignore': 'ini',
  '.eslintrc': 'json',
  '.prettierrc': 'json',
  '.babelrc': 'json',
  '.htaccess': 'ini',
  '.bashrc': 'shell',
  '.bash_profile': 'shell',
  '.zshrc': 'shell',
  '.profile': 'shell',
  license: 'plaintext',
  readme: 'markdown',
  authors: 'plaintext',
  changelog: 'markdown'
});

const LANGUAGE_BY_EXT = Object.create(null);
const LANGUAGE_LABELS = Object.create(null);
const DEFAULT_EXT_BY_LANG = Object.create(null);
const BADGE_BY_LANG = Object.create(null);

for (const entry of CODE_FILE_TYPES) {
  if (!entry.filterOnly) {
    if (!LANGUAGE_LABELS[entry.id]) LANGUAGE_LABELS[entry.id] = entry.label;
    if (!DEFAULT_EXT_BY_LANG[entry.id]) DEFAULT_EXT_BY_LANG[entry.id] = entry.defaultExt;
    if (!BADGE_BY_LANG[entry.id]) BADGE_BY_LANG[entry.id] = entry.badge;
  }
  if (entry.skipExtMap) continue;
  for (const ext of entry.extensions) {
    const dotted = '.' + ext.toLowerCase();
    if (!LANGUAGE_BY_EXT[dotted]) LANGUAGE_BY_EXT[dotted] = entry.id;
  }
}

/** Unique selectable languages for the status-bar language mode picker. */
export const SELECTABLE_LANGUAGES = Object.freeze(
  CODE_FILE_TYPES
    .filter(e => !e.filterOnly)
    .map(e => ({ id: e.id, label: e.label, defaultExt: e.defaultExt, extensions: e.extensions, badge: e.badge }))
);

function baseName(filePath = '') {
  const s = String(filePath || '').replace(/\\/g, '/');
  const idx = s.lastIndexOf('/');
  return idx >= 0 ? s.slice(idx + 1) : s;
}

function extName(name = '') {
  const idx = name.lastIndexOf('.');
  if (idx <= 0) return '';
  return name.slice(idx).toLowerCase();
}

export function detectLanguage(filePath = '') {
  const name = baseName(filePath).toLowerCase();
  if (!name) return 'plaintext';
  if (Object.hasOwn(LANGUAGE_BY_NAME, name)) return LANGUAGE_BY_NAME[name];
  if (name.startsWith('.env.')) return 'ini';
  if (name.startsWith('dockerfile.')) return 'shell';
  const ext = extName(name);
  return LANGUAGE_BY_EXT[ext] || 'plaintext';
}

export function languageLabel(lang) {
  return LANGUAGE_LABELS[lang] || 'Plain Text';
}

export function defaultExtensionForLanguage(lang) {
  return DEFAULT_EXT_BY_LANG[lang] || 'txt';
}

export function badgeForLanguage(language, ext = '') {
  if (language && BADGE_BY_LANG[language]) return BADGE_BY_LANG[language];
  const clean = String(ext || '').replace(/^\./, '').toUpperCase().slice(0, 3);
  return clean || 'TXT';
}

/** Return a suggested filename updated with the target language's default extension if it has none or is untitled. */
export function suggestedFilenameForLanguage(currentName = '', lang = 'plaintext', { forceExtension = false } = {}) {
  const clean = String(currentName || '').trim() || 'Untitled-1';
  const targetExt = defaultExtensionForLanguage(lang);
  const existingExt = extName(clean);
  if (existingExt && !forceExtension) return clean;
  const stem = existingExt ? clean.slice(0, -existingExt.length) : clean;
  return targetExt ? `${stem}.${targetExt}` : stem;
}

/**
 * Build Electron dialog.showSaveDialog / showOpenDialog `filters` array.
 * Puts the preferred language/extension first, followed by All Files (*.*), then all supported code types.
 */
export function buildSaveDialogFilters(preferred = '') {
  const pref = String(preferred || '').trim().toLowerCase();
  const prefExt = pref.startsWith('.') ? pref.slice(1) : (pref.includes('.') ? extName(pref).slice(1) : '');
  const prefLang = prefExt ? detectLanguage('.' + prefExt) : (LANGUAGE_LABELS[pref] ? pref : '');

  const seenNames = new Set();
  const allEntries = [];
  for (const entry of CODE_FILE_TYPES) {
    if (seenNames.has(entry.label)) continue;
    seenNames.add(entry.label);
    allEntries.push(entry);
  }

  let primary = null;
  if (prefExt) {
    primary = allEntries.find(e => e.defaultExt === prefExt) || allEntries.find(e => e.extensions.includes(prefExt));
  }
  if (!primary && prefLang) {
    primary = allEntries.find(e => e.id === prefLang && !e.filterOnly) || allEntries.find(e => e.id === prefLang);
  }

  const filters = [];
  if (primary) {
    filters.push({ name: `${primary.label}`, extensions: [...primary.extensions] });
  }
  filters.push({ name: 'All Files', extensions: ['*'] });
  for (const entry of allEntries) {
    if (primary && entry.label === primary.label) continue;
    filters.push({ name: `${entry.label}`, extensions: [...entry.extensions] });
  }
  return filters;
}
