import { documentEdit } from './artifact-checks.mjs';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { isSafeReadOnlyCommand } from './shell-tool.mjs';
import { readBackWorkspace, statWorkspace } from './workspace-tools.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const stable = value => Array.isArray(value) ? '[' + value.map(stable).join(',') + ']'
  : value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + stable(value[key])).join(',') + '}'
  : JSON.stringify(value ?? null);
const artifactKey = (name, args) => name + '\n' + stable(args ?? {});
const normalize = value => String(value).trim().replaceAll('\\','/').replace(/^(?:\.\/)+/,'');
const negative = /\b(?:cannot|can't|couldn't|unable|blocked|denied|failed|not (?:done|complete|created|saved|verified)|did not|haven't|could not)\b/i;
// Benign zero-count or past-tense bug descriptions ("0 failed", "previously failed", "no tests failed") in an otherwise
// proven run must not downgrade a verified fix to partial. Genuine failure admissions ("could not complete", "blocked") remain caught.
const benignNegative = /\b(?:0\s+failed|failed\s*[:=]\s*0|no\s+(?:tests?|checks?|specs?|cases?|errors?)\s+failed|none\s+failed|(?:previously|originally|initially|formerly|before(?:hand)?|had)\s+(?:been\s+)?(?:failed|failing|blocked|unable|did\s+not)|did\s+not\s+(?:exist|match|handle|include|return|pass|work)\s+(?:before|previously|originally)|where\s+[^.!?\n]{0,40}\b(?:failed|did\s+not)|because\s+[^.!?\n]{0,40}\b(?:failed|did\s+not))\b/gi;
const mutation = /^(?:workspace_(?:edit|write|patch|delete|rename)|(?:md|photo|pdf|word|video)_(?:save|export|new|change|edit|insert|replace|apply|delete|update|add|create|remove|set)|image_|model3d)/;
const readOnly = /^(?:workspace_(?:read|list|search|glob|symbols)|memory_search|skill_load|calculate|browser_(?:observe|read)|pc_(?:read|find))$/;
// Foreground commands only, as in agent.mjs: a background server started after a test run does not undo it.
const commandTools = /^(?:shell_run|wsl_run|verify_gate)$/;
const testCommand = /^(?:(?:npm(?:\.cmd)?|yarn|pnpm|bun|cargo|go|dotnet)\s+(?:(?:run\s+)?(?:test|lint|typecheck)|t)|node(?:\.exe)?\s+(?:--test|(?:\.\/)?[\w./-]+\.(?:test|spec)\.[cm]?js)|pytest|py(?:thon3?)?\s+-m\s+pytest|npx\s+(?:vitest|jest|tsc))\b/i;
const buildCommand = /^(?:(?:npm(?:\.cmd)?|pnpm|yarn|cargo|go|dotnet)\s+(?:run\s+)?(?:build|package)|make|cmake --build)\b/i;
// Strip a single safe leading prefix (cd/Set-Location, env vars, PowerShell `& `) and trailing `2>&1`,
// while rejecting bypasses like `|| true`, trailing `; cmd`, pipes, or file redirections (`>`).
function unwrapCheckCommand(command) {
  let s = String(command || '').trim();
  if (!s || /\|\|/.test(s)) return '';
  s = s.replace(/\s+2>&1\s*$/, '').trim();
  if (/[><|]/.test(s)) return '';
  s = s.replace(/^(?:(?:cd|Set-Location)\s+[^;&|]+(?:\s*&&\s*|\s*;\s*)|(?:[A-Za-z_]\w*=\S+\s+)+|&\s+)/i, '').trim();
  if (/[;&]/.test(s)) return '';
  return s;
}
const claimPattern = /\b(?:I(?:'ve| have)?\s+)?(?:created|wrote|saved|updated|edited)\b.{0,60}\b(?:file|[\w-]+\.\w{1,7})\b/i;

// Reading a request: URLs and quoted prose are not file names or instructions; a quoted bare file name is kept.
const urls = /\b(?:https?|ftp|file):\/\/[^\s)>\]"'`]+|\bwww\.[^\s)>\]"'`]+/gi;
const quoted = /"([^"\n]*)"|“([^”\n]*)”|‘([^’\n]*)’|`([^`\n]*)`|(?<!\w)'([^'\n]*)'(?!\w)/g;
const bareFile = /^\s*[\w./\\-]+\.[a-z][a-z0-9]{0,9}\s*$/i;
const plainText = text => String(text).replace(urls, ' ').replace(quoted, (...match) => {
  const inner = match.slice(1, 6).find(part => part !== undefined) ?? '';
  return bareFile.test(inner) ? ' ' + inner.trim() + ' ' : ' ';
});
// A relative path with an extension. Absolute paths (after a drive or slash) are outside what the workspace can prove.
const fileToken = /(?<![\w:/\\.-])[\w.-][\w./\\-]*\.[a-z][a-z0-9]{0,9}\b(?![\w/\\-]|\.\w)/gi;
const notFiles = /^(?:(?:[a-z]\.)+[a-z]|[\w.-]+\.(?:com|org|net|edu|gov|io|co|uk)|(?:node|next|nuxt|vue|react|three|express|d3|chart|p5|deno|ember|backbone|angular|svelte|anime|moment|nest|solid|alpine|htmx|electron|pixi|babylon|phaser|leaflet|socket)\.js)$/i;
const literalPattern = /\b(?:containing|with (?:the )?(?:text|words?|content)|that says|saying)\s+["'“‘`]([^"'”’`\n]+)["'”’`]|\bcontaining (?:the word )?([\w-]+)[.!]?\s*$/i;
const replacePattern = /\b(?:replace|change|fix(?:\s+the)?\s+typo)\s+["'“‘`]([^"'”’`\n]{2,120})["'”’`]\s+(?:with|to)\s+["'“‘`]([^"'”’`\n]{0,120})["'”’`]/i;

// Which named files a request asks to produce: the object of an output verb, or the destination after "to", "as",
// "called" in a clause that writes something. Files read from ("from data.csv", "parse data.csv") are inputs.
const filler = String.raw`(?:(?!(?:from|of|in|inside|using|with|on|by|like|about|for|that|which|to|into|than|and|or|based|then)\b)[\w-]+\s+){0,3}`;
const verbMarker = new RegExp(String.raw`\b(?:create|write|save|make|generate|produce|output|add|edit|update|modify|change|fix|patch|rewrite|overwrite|append|replace|export|emit|refactor|implement|build)\s+${filler}$`, 'i');
const toMarker = /\b(?:to|into|as|named|called|titled)\s+(?:(?:a|an|the|new|file|folder)\s+){0,2}$/i;
const toVerbs = /\b(?:create|write|save|make|generate|produce|output|add|edit|update|modify|change|fix|patch|rewrite|overwrite|append|replace|export|emit|copy|convert|put|insert|dump|redirect|store|download|extract|render|compile|build)\b/i;
const claimMarker = new RegExp(String.raw`\b(?:created|wrote|written|saved|updated|edited|modified|added|changed|generated|exported|fixed)\s+${filler}$`, 'i');
const deleteMarker = new RegExp(String.raw`\b(?:delete|remove|erase)\s+${filler}$`, 'i');
const renameMarker = /\b(?:rename|move|mv)\s+(?:(?:the|file)\s+){0,2}$/i;
const renameJoin = /^\s*(?:to|as|into)\s+(?:(?:the|a|new|file)\s+){0,2}$/i;
const listJoin = /^[\s,"'`“”‘’]*(?:(?:and|or|&|plus)[\s"'`“”‘’]*)?$/i;
// "Do not modify config.json", "never write to .env", "I have not changed a.js": a constraint or a denial, not a request
// or a claim. The negation must be within three words of the file's verb, in the same clause.
const negated = before => /\b(?:not|don'?t|never|without|avoid|mustn'?t|shouldn'?t|cannot|can'?t|haven'?t|hasn'?t|didn'?t)\s+(?:[\w-]+\s+){0,3}$/i
  .test(before.slice(-160).split(/[.;!?\n](?=\s|$)|\b(?:but|then|and then|however)\b/i).at(-1));
const requestedOutput = before => verbMarker.test(before.slice(-160)) ||
  (toMarker.test(before.slice(-160)) && toVerbs.test(before.slice(-400).split(/[.;!?\n](?=\s|$)/).at(-1)));

function fileTokens(text) {
  const plain = plainText(text);
  const tokens = [...plain.matchAll(fileToken)].filter(match => !notFiles.test(match[0]))
    .map(match => ({ name: normalize(match[0]), start: match.index, end: match.index + match[0].length }))
    .filter(token => !token.name.split('/').includes('..'));
  return { plain, tokens };
}

export function answerProse(answer) {
  return String(answer).replace(urls,' ').replace(fileToken, name => notFiles.test(name) ? name : ' ');
}

// Each file is classified by what precedes it; a list ("a.txt, b.txt and c.txt") shares the first item's role.
function classify(text, isOutput) {
  const { plain, tokens } = fileTokens(text);
  const outputs = [], deletes = [], renames = [];
  let previous = null;
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index], next = tokens[index + 1], before = plain.slice(0, token.start);
    if (negated(before)) { previous = null; continue; }
    if (renameMarker.test(before.slice(-160)) && next && renameJoin.test(plain.slice(token.end, next.start))) {
      renames.push({ from: token.name, to: next.name });
      previous = null;
      index++;
      continue;
    }
    const kind = deleteMarker.test(before.slice(-160)) ? deletes : isOutput(before) ? outputs
      : previous && listJoin.test(plain.slice(previous.end, token.start)) ? previous.kind : null;
    kind?.push(token.name);
    previous = kind ? { kind, end: token.end } : null;
  }
  return { outputs: [...new Set(outputs)], deletes: [...new Set(deletes)], renames };
}

export const outputTargets = task => classify(task, requestedOutput);
const claimedFiles = answer => classify(answer, before => claimMarker.test(before.slice(-160))).outputs;

export function requirements(task, { planOnly, imageMode } = {}) {
  const raw = String(task).trim().replace(/^(?:(?:please|can you|could you|would you|i need you to|go ahead and)\s+)+/i,'');
  const checks = [];
  if (planOnly) return checks;
  if (imageMode) return ['image'];
  if (/^(?:how|why|what|explain|describe|plan|suggest|review|should|don't|do not)\b/i.test(raw)) return checks;
  if (/^(?:is|are|does|do|did|has|have|which|where|when|who|whose|will|was|were)\b[^.!]*\?\s*$/i.test(raw)) return checks;
  const text = plainText(raw);
  const { deletes, renames } = outputTargets(raw);
  const isDocument = /\b(?:edit|update|save|export|modify|replace|insert|create|append)\b/i.test(text) && /\b(?:document|pdf|docx|photoshoot|video|margin)\b/i.test(text);
  if (/\b(?:generate|create|make|draw|render)\b.{0,45}\b(?:image|illustration|picture|logo|photo|portrait|artwork|png)\b/i.test(text)) checks.push('image');
  if (!checks.includes('image') && !/\.(?:pdf|docx|mp4)\b/i.test(text) && (deletes.length || renames.length ||
      (!isDocument && /\b(?:create|write|save|edit|update|make|copy|change|modify|add|replace|append)\b/i.test(text) && /\b(?:file|folder|directory)\b|\.[a-z]{1,6}\b/i.test(text)))) checks.push('file');
  if (/(?:^|[.!?]\s+)(?:fix|implement|refactor|patch|repair)\b/i.test(text) && !/\b(?:photo|picture|image|document)\b/i.test(text)) checks.push('code');
  if (/\b(?:run|execute|rerun)\b.{0,35}\b(?:tests?|test suite|lint|typecheck)\b/i.test(text)) checks.push('test');
  if (/^(?:build|compile|package)\b.*\b(?:app|project|installer|binary|executable|package|apk)\b/i.test(text)) checks.push('build');
  if (/^(?:research|browse|search (?:the )?(?:web|internet)|look up|find sources)\b/i.test(text)) checks.push('web');
  if (isDocument) checks.push('document');
  // Work handed to Agent Office counts only when the office itself reports the delegated task finished.
  if (!/^(?:open|show|start|launch|close)\b/i.test(text) && (/\bdelegat(?:e|ing|ion)\b/i.test(text) ||
      /\b(?:in|to|through|via|with|using)\s+(?:the\s+)?(?:agent\s+)?office\b|\boffice agents?\b|\bagent office\b.{0,60}\b(?:task|agent|work|do|run|build|write|fix|review)\b/i.test(text))) checks.push('office');
  return checks;
}

const explain = {
  file: 'no file change was observed', code: 'no test or verification passed after the last change',
  test: 'no passing test run was observed after the last change', build: 'no successful build was observed after the last change',
  web: 'no web page was opened', office: 'Agent Office did not report a delegated task as done', image: 'no decodable image was produced', document: 'the editor change or saved output could not be independently confirmed'
};
const hostOf = url => { try { return new URL(url).hostname.replace(/^www\./, '').toLowerCase(); } catch { return ''; } };
const matches = (path, name) => path === name || path.endsWith('/' + name);

export class RunEvidence {
  constructor(task, options = {}) {
    this.task = String(task);
    this.options = options;
    // Verified saves and exports of documents: tool + arguments -> the file and the sha256 of what it wrote.
    this.artifacts = new Map();
    // Workspace writes and edits this run completed: the call and the file hash it left, so a resumed run that
    // replays one while the file still holds that hash reports it instead of applying it a second time.
    this.workspaceReceipts = new Map();
    // Agent Office tasks this run delegated, and the last status the office reported for each task it read.
    this.delegated = new Set();
    this.officeTasks = new Map();
    // Text that verified document edits put in: [family, text]. After a restart an edit counts again only when a
    // verified save in the resumed run wrote a file that contains it.
    this.edits = [];
    this.pendingEdits = [];
    // Without a workspace there are no file, test or build tools to prove that work, so asking for that proof only
    // invites a made-up result. A claim of a written file is still checked in assess().
    this.required = requirements(task, options).filter(check => options.folder || !['file', 'code', 'test', 'build'].includes(check));
    this.targets = outputTargets(task);
    const literal = literalPattern.exec(this.task);
    this.literal = literal ? literal[1] || literal[2] : '';
    const rep = replacePattern.exec(this.task);
    this.removed = rep && !rep[2].includes(rep[1]) ? rep[1] : '';
    this.startedAt = Date.now();
    this.before = new Map();
    // path -> { hash, seq }. seq orders workspace writes against other changes (commands, document and image tools).
    this.writes = new Map();
    this.seq = 0;
    this.externalSeq = 0;
    this.hosts = new Set();
    this.recent = [];
    this.facts = new Set();
    this.failed = new Set();
    this.files = new Set();
    this.denied = false;
    this.changed = false;
    this.documentProof = new Map();
    this.stalls = 0;
    this.invalid = new Set();
    // Work done by mouse and keyboard in the Ubuntu VM: whether an action went through, and the requested file names
    // that appeared on its screen. Its files are out of reach of the checks for this computer.
    // outputTargets leaves out ~/ and absolute paths, which are the usual ones there, so their folders are dropped first.
    this.vmFiles = outputTargets(this.task.replace(/(?<![\w:/.-])~?\/(?:[\w.-]+\/)*/g, '')).outputs.map(file => basename(file).toLowerCase());
    this.vmActed = false;
    this.vmSeen = new Set();
  }
  /** Record the named files as they are before the run, so later checks can tell new work from what was already there. */
  async prepare() {
    const { outputs, deletes, renames } = this.targets;
    const names = new Set([...outputs, ...deletes, ...renames.flatMap(({ from, to }) => [from, to])]);
    await Promise.all([...names].map(async name => this.before.set(name, await this.fileState(name))));
  }
  async fileState(path) {
    if (!this.options.folder) return null;
    try { return await statWorkspace(this.options.folder, path); } catch { return null; }
  }
  written(path, text) { this.writes.set(normalize(path), { hash: digest(text), seq: ++this.seq }); }
  observe(name, args, result) {
    const ok = result.ok && !result.timedOut && (result.exitCode == null || result.exitCode === 0);
    if (!ok) {
      this.failed.add(name);
      this.denied ||= Boolean(result.denied || /user (?:denied|declined)/i.test(result.error || ''));
      return;
    }
    if (name.startsWith('workspace_') && args.path) this.files.add(args.path);
    const command = commandTools.test(name) ? String(args.command || '').trim() : '';
    const checkCmd = command ? unwrapCheckCommand(command) : '';
    const check = !checkCmd ? '' : testCommand.test(checkCmd) ? 'test' : buildCommand.test(checkCmd) ? 'buildCommand' : '';
    const editing = mutation.test(name) || documentEdit.test(name);
    if (editing || (command && !isSafeReadOnlyCommand(command))) {
      if (!name.startsWith('workspace_')) this.externalSeq = ++this.seq;
      // A change is progress: the next stall is the first since, so it gets the full set of nudges again.
      this.recent = [];
      this.stalls = 0;
      // Test and build results only count when they come after the last change.
      if (check !== 'buildCommand') for (const fact of ['test', 'build', 'buildCommand']) this.facts.delete(fact);
    }
    if (editing) {
      this.changed = true;
      // An exact repeat of an edit already proven, which left the editor unchanged (artifact-checks.mjs): it changes
      // nothing, so it neither proves nor cancels anything.
      if (documentEdit.test(name) && result.documentRepeat === true && result.documentVerified !== true) {
        // nothing to record
      } else if (documentEdit.test(name)) {
        const family = name.split('_')[0];
        const isSave = /_save|_export/.test(name);
        const key = family + (isSave ? '-save' : '-edit');
        if (!isSave) {
          // A new edit after an earlier save/export leaves the saved file stale until saved again.
          this.documentProof.delete(family + '-save');
          for (const [ak, av] of this.artifacts) if (av.name.startsWith(family + '_')) this.artifacts.delete(ak);
        }
        this.documentProof.set(key,result.documentVerified === true && this.documentProof.get(key)!==false);
        const inserted = [args.replace, args.text, args.params?.replace, args.params?.text].find(value => typeof value === 'string' && value.trim());
        if (!/_(?:save|save_copy|export)$/.test(name) && result.documentVerified === true && inserted && inserted.length <= 2000)
          this.edits = [...this.edits.filter(([family, text]) => !(family === name.split('_')[0] && text === inserted)), [name.split('_')[0], inserted]].slice(-16);
        if (/_(?:save|save_copy|export)$/.test(name) && result.documentVerified === true && typeof result.receipt?.path === 'string' && /^[a-f0-9]{64}$/.test(result.receipt?.sha256 ?? ''))
          this.artifacts.set(artifactKey(name, args), { name, args, path: result.receipt.path, sha256: result.receipt.sha256 });
        if ([...this.documentProof.values()].every(Boolean)) this.facts.add('document');
        else this.facts.delete('document');
      }
      const path = args.path == null ? '' : normalize(args.path);
      if (result.syntaxError) this.invalid.add(path);
      else this.invalid.delete(path);
      if (/^workspace_(?:write|edit)$/.test(name) && path && !result.reconciled && this.writes.has(path))
        this.workspaceReceipts.set(digest(artifactKey(name, args)), { path, sha256: this.writes.get(path).hash });
      if (name === 'workspace_delete') this.writes.delete(path);
      if (name === 'workspace_rename') {
        const from = normalize(args.from), to = normalize(args.to);
        if (this.writes.has(from)) { this.writes.set(to, this.writes.get(from)); this.writes.delete(from); }
        if (this.invalid.delete(from)) this.invalid.add(to);
      }
    }
    if (check && result.exitCode === 0) this.facts.add(check);
    // Agent Office's own task state (mcp_office_delegate_task / wait_for_task / read_task return its task brief).
    if (/^mcp_office_(?:delegate_task|wait_for_task|read_task)$/.test(name)) {
      let brief = null;
      try { brief = typeof result.result === 'string' ? JSON.parse(result.result) : result.result ?? null; } catch {}
      if (brief?.id) {
        if (name === 'mcp_office_delegate_task') this.delegated.add(String(brief.id));
        this.officeTasks.set(String(brief.id), String(brief.status ?? ''));
        const finished = [...this.officeTasks].some(([id, status]) => status === 'done' && (this.delegated.has(id) || !this.delegated.size));
        if (finished) this.facts.add('office'); else this.facts.delete('office');
      }
    }
    if (name.startsWith('mcp_noca_lite_') && typeof result.result === 'string' && /^Screen \d+ of VM /m.test(result.result)) {
      if (/^Done: /.test(result.result)) this.vmActed = true;
      const screen = result.result.toLowerCase();
      for (const file of this.vmFiles) if (screen.includes(file)) this.vmSeen.add(file);
    }
    if (/^browser_(?:observe|read)$/.test(name)) {
      const url = result.url || result.page?.url || '';
      if (/^https?:\/\//i.test(url)) { this.facts.add('web'); this.hosts.add(hostOf(url)); }
    }
    if (!readOnly.test(name)) return;
    const key = digest(JSON.stringify([name,args,result]));
    this.recent.push(key);
    if (this.recent.length > 10) this.recent.shift();
    if (this.recent.filter(x => x === key).length >= 3) {
      this.recent = [];
      return ++this.stalls;
    }
  }
  // Only content re-read inside the current workspace can count after restart.
  // Test/build results, approvals and external actions never carry over.
  async restore(prior) {
    // A document save or export from before the restart counts only while its file still holds the same bytes.
    for (const entry of Array.isArray(prior?.artifactReceipts) ? prior.artifactReceipts.slice(-16) : []) {
      if (typeof entry?.name !== 'string' || !documentEdit.test(entry.name) || typeof entry.path !== 'string' || typeof entry.sha256 !== 'string') continue;
      const bytes = await readFile(entry.path).catch(() => null);
      if (!bytes || digest(bytes) !== entry.sha256) continue;
      this.artifacts.set(artifactKey(entry.name, entry.args ?? {}), { ...entry, args: entry.args ?? {}, restored: true });
      const key = entry.name.split('_')[0] + '-save';
      this.documentProof.set(key, this.documentProof.get(key) !== false);
      if ([...this.documentProof.values()].every(Boolean)) this.facts.add('document');
      this.changed = true;
    }
    for (const entry of Array.isArray(prior?.workspaceReceipts) ? prior.workspaceReceipts.slice(-32) : []) {
      if (!this.options.folder || typeof entry?.key !== 'string' || typeof entry.path !== 'string' || typeof entry.sha256 !== 'string') continue;
      const text = await readBackWorkspace(this.options.folder, entry.path).catch(() => null);
      if (text !== null && digest(text) === entry.sha256) this.workspaceReceipts.set(entry.key, { path: entry.path, sha256: entry.sha256, restored: true });
    }
    this.pendingEdits = (Array.isArray(prior?.documentEdits) ? prior.documentEdits : [])
      .filter(entry => Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'string').slice(-16);
    if (!this.options.folder || !Array.isArray(prior?.writtenDigests)) return;
    for (const entry of prior.writtenDigests.slice(-64)) {
      if (!Array.isArray(entry)) continue;
      const [path, hash] = entry;
      if (typeof path !== 'string' || typeof hash !== 'string') continue;
      try {
        const text = await readBackWorkspace(this.options.folder, path);
        if (digest(text) !== hash) continue;
        this.written(path, text);
        this.files.add(path);
        this.changed = true;
      } catch { /* Missing or inaccessible files require fresh proof. */ }
    }
  }
  /**
   * The same document save, with the same arguments, that a run made before a restart, when its file still holds the
   * bytes of the receipt: the result to report instead of saving again (a copy would otherwise be saved twice).
   */
  async reconciled(name, args) {
    if (/^workspace_(?:write|edit)$/.test(name)) {
      // Each receipt answers one replay, so a run that makes the same edit twice still applies the second one.
      const key = digest(artifactKey(name, args)), prior = this.workspaceReceipts.get(key);
      if (!prior?.restored || !this.options.folder) return null;
      this.workspaceReceipts.delete(key);
      const text = await readBackWorkspace(this.options.folder, prior.path).catch(() => null);
      if (text === null || digest(text) !== prior.sha256) return null;
      return { reconciled: true, path: args.path, status: 'unchanged',
        note: 'Already applied before Nebula restarted: the file still holds the result of this exact change, so it was not applied again.' };
    }
    const receipt = this.artifacts.get(artifactKey(name, args));
    if (!receipt?.restored) return null;
    const bytes = await readFile(receipt.path).catch(() => null);
    if (!bytes || digest(bytes) !== receipt.sha256) { this.artifacts.delete(artifactKey(name, args)); return null; }
    return { reconciled: true, documentVerified: true, receipt: { path: receipt.path, sha256: receipt.sha256 },
      note: 'Already saved before Nebula restarted: the file still matches what was saved, so it was not saved again.' };
  }
  snapshot() {
    return { objective: this.task, required: this.required, facts: [...this.facts], files: [...this.files].slice(-24),
      writtenDigests: [...this.writes].filter(([path]) => !this.invalid.has(path)).slice(-64).map(([path, item]) => [path, item.hash]),
      artifactReceipts: [...this.artifacts.values()].slice(-16).map(({ name, args, path, sha256 }) => ({ name, args, path, sha256 })),
      workspaceReceipts: [...this.workspaceReceipts].slice(-32).map(([key, { path, sha256 }]) => ({ key, path, sha256 })),
      documentEdits: [...this.pendingEdits, ...this.edits].slice(-16),
      changed: this.changed, writes: [...this.writes.keys()], failed: [...this.failed], denied: this.denied, stalls: this.stalls };
  }
  /**
   * Checks the files the request and the answer name against the workspace as it is now: written content still
   * matches, requested outputs exist and are new or changed, deletions and renames happened, and any requested text
   * is present. Returns { ok, problems } with one short sentence fragment per problem.
   */
  async fileEvidence(claims) {
    const { folder } = this.options;
    const problems = [], current = new Map();
    let evidence = 0;
    for (const [path, { hash, seq }] of this.writes) {
      if (!(await this.fileState(path))?.exists) { problems.push(path + ' no longer exists'); continue; }
      let text;
      try { text = await readBackWorkspace(folder, path); } catch { problems.push(path + ' could not be read back'); continue; }
      // A command or tool run after the write (a formatter, a build) may legitimately change it.
      if (digest(text) !== hash && this.externalSeq < seq) { problems.push(path + ' changed after it was written'); continue; }
      current.set(path, text);
      evidence++;
    }
    const requested = this.targets.outputs;
    for (const name of new Set([...requested, ...claims])) {
      if ([...this.writes.keys()].some(path => matches(path, name))) continue;
      // A bare file name saved by a verified document save or export (Margin's Files folder, outside the workspace)
      // is proven by that save's receipt while the file still holds the same bytes.
      const receipt = !name.includes('/') && [...this.artifacts.values()].find(item => basename(item.path).toLowerCase() === name.toLowerCase());
      if (receipt) {
        const bytes = await readFile(receipt.path).catch(() => null);
        if (bytes && digest(bytes) === receipt.sha256) { current.set(name, bytes.toString('utf8')); evidence++; continue; }
      }
      const now = await this.fileState(name);
      if (!now) continue;
      // A file the answer mentions but the request did not may live outside the workspace; only an unchanged
      // workspace copy contradicts the claim.
      if (!now.exists) { if (requested.includes(name)) problems.push(name + ' does not exist'); continue; }
      const was = this.before.get(name);
      const fresh = was ? !was.exists || now.mtimeMs !== was.mtimeMs : now.mtimeMs >= this.startedAt;
      if (!fresh) { problems.push(name + ' was not changed'); continue; }
      let text = null;
      try { text = await readBackWorkspace(folder, name); } catch { /* binary or large: existence is the evidence */ }
      current.set(name, text);
      evidence++;
    }
    for (const name of this.targets.deletes) {
      if (!this.before.get(name)?.exists) continue;
      if ((await this.fileState(name))?.exists) problems.push(name + ' still exists');
      else evidence++;
    }
    for (const { from, to } of this.targets.renames) {
      if (!this.before.get(from)?.exists) continue;
      const [source, destination] = await Promise.all([this.fileState(from), this.fileState(to)]);
      if (source?.exists || !destination?.exists) problems.push(from + ' was not renamed to ' + to);
      else evidence++;
    }
    if (this.literal && !problems.length) {
      const texts = requested.length ? requested.map(name => [...current].find(([path]) => matches(path, name))?.[1]) : [...current.values()];
      const has = text => typeof text === 'string' && text.includes(this.literal);
      if (!(requested.length ? texts.every(has) : texts.some(has)))
        problems.push((requested.length ? requested.join(', ') : 'the written file') + ' does not contain "' + this.literal + '"');
    }
    if (!problems.length && !evidence) problems.push(explain.file);
    return { ok: !problems.length, problems };
  }
  /** An edit made before a restart is proven again by a file this run saved (verified) that contains its text. */
  async confirmRestoredEdits() {
    const flat = text => String(text).replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').trim();
    for (const [family, text] of [...this.pendingEdits]) {
      for (const receipt of [...this.artifacts.values()].filter(item => !item.restored && item.name.startsWith(family + '_'))) {
        const bytes = await readFile(receipt.path).catch(() => null);
        if (!bytes || digest(bytes) !== receipt.sha256 || !flat(bytes.toString('utf8')).includes(flat(text))) continue;
        this.pendingEdits = this.pendingEdits.filter(entry => entry[1] !== text || entry[0] !== family);
        this.edits.push([family, text]);
        if (this.documentProof.get(family + '-edit') !== false) this.documentProof.set(family + '-edit', true);
        break;
      }
    }
    if (this.documentProof.size && [...this.documentProof.values()].every(Boolean)) this.facts.add('document');
  }
  async assess(answer, verified, todos = []) {
    if (this.pendingEdits.length) await this.confirmRestoredEdits();
    const { imageCheck, planOnly, buildCheck } = this.options;
    answer = String(answer ?? '');
    const prose = answerProse(answer);
    const admitsFailure = negative.test(prose);
    const facts = new Set(this.facts);
    // A document or file made inside the VM leaves no proof here. Every file the request names must have been on the VM's
    // screen; work that also changed files or documents on this computer keeps the normal checks. The result counts as
    // answered, not verified.
    const inVm = this.vmActed && !this.changed && !/\b(?:margin|photoshoot|videoshoot)\b/i.test(this.task) &&
      this.vmFiles.every(file => this.vmSeen.has(file));
    const checks = this.required.filter(check => !inVm || !['document', 'file'].includes(check));
    if (this.documentProof.size && !checks.includes('document')) checks.push('document');
    if (this.documentProof.size) {
      const proofs=[...this.documentProof.keys()];
      const edit=/\b(edit|update|modify|replace|insert|rewrite|annotate|crop|resize)\b/i.test(this.task);
      const save=/\b(save|export)\b/i.test(this.task);
      const explicitApp=[['md',/\bmargin\s+markdown\b/i],['pdf',/\bmargin\s+pdf\b/i],['photo',/\b(?:margin\s+)?photoshoot\b/i],
        ['word',/\bmargin\s+word\b/i],['video',/\b(?:margin\s+)?videoshoot\b/i]].filter(([,re])=>re.test(this.task));
      const named=explicitApp.length ? explicitApp : [['md',/\b(?:markdown|md)\b/i],['pdf',/\bpdf\b/i],['photo',/\bphotoshoot\b/i],
        ['word',/\b(?:docx|word document)\b/i],['video',/\b(?:video|mp4|videoshoot)\b/i]].filter(([,re])=>re.test(this.task));
      const applicable=named.length===1 ? proofs.filter(key=>key.startsWith(named[0][0]+'-')) : proofs;
      if (!applicable.length || (save && !applicable.some(key=>key.endsWith('-save'))) ||
          (edit && !applicable.some(key=>key.endsWith('-edit')))) facts.delete('document');
    }
    const problems = [...this.invalid].map(path => path + ' has a syntax error');
    const explained = new Set();
    if (this.removed && facts.has('document')) {
      const pathsToCheck = new Set([...this.artifacts.values()].map(r => r.path).filter(Boolean));
      if (this.options.folder) {
        const { join } = await import('node:path');
        for (const out of this.targets.outputs) pathsToCheck.add(join(this.options.folder, out));
      }
      for (const filePath of pathsToCheck) {
        let savedText = '';
        if (/\.pdf$/i.test(filePath)) {
          try {
            const { default: mupdf } = await import('mupdf');
            const doc = mupdf.Document.openDocument(await readFile(filePath), 'application/pdf');
            try { for (let i = 0; i < Math.min(doc.countPages(), 300); i++) savedText += doc.loadPage(i).toStructuredText().asText() + '\n'; }
            finally { doc.destroy(); }
          } catch {}
        } else if (/\.(?:md|txt|html|rtf|tex|json|csv|xml|ya?ml)$/i.test(filePath)) {
          savedText = await readFile(filePath, 'utf8').catch(() => '');
        }
        if (savedText && savedText.includes(this.removed)) {
          facts.delete('document');
          explained.add('document');
          problems.push('"' + this.removed + '" is still present in ' + basename(filePath));
        }
      }
    }
    if (!planOnly && !inVm && !checks.length && claimPattern.test(answer) && !admitsFailure) checks.push('file');
    if (this.changed && (verified || facts.has('test'))) facts.add('code');
    if (checks.includes('file')) {
      const files = await this.fileEvidence(planOnly ? [] : claimedFiles(answer));
      if (files.ok && !this.invalid.size) facts.add('file');
      if (problems.length || files.problems.length) explained.add('file');
      problems.push(...files.problems);
    }
    if (imageCheck && checks.includes('image')) {
      const result = await imageCheck();
      if (result===true || result?.ok===true) facts.add('image');
      else if (result?.problem) { explained.add('image'); problems.push(result.problem); }
    }
    if (facts.has('buildCommand') && (!buildCheck || await buildCheck())) facts.add('build');
    if (checks.includes('web') && facts.has('web')) {
      const unopened = [...new Set((answer.match(urls) || []).map(hostOf).filter(host => host && !this.hosts.has(host)))];
      if (unopened.length) {
        facts.delete('web');
        explained.add('web');
        problems.push('cited sources were not opened: ' + unopened.join(', '));
      }
    }
    const missing = checks.filter(c=>!facts.has(c));
    for (const check of missing) if (!explained.has(check)) problems.push(explain[check]);
    const incomplete = todos.some(t=>t.status!=='completed');
    if (incomplete) problems.push('the checklist has unfinished steps');
    const reason = this.denied ? 'denied' : this.invalid.size ? 'syntax' : missing.length ? 'missing-'+missing[0] : incomplete ? 'checklist' : null;
    const actionable = this.changed || checks.length || this.failed.size || incomplete;
    const effectiveAdmitsFailure = admitsFailure && (missing.length > 0 || !checks.length || negative.test(prose.replace(benignNegative, ' ')));
    const outcome = reason || (actionable && effectiveAdmitsFailure) ? (this.changed ? 'partial' : 'blocked')
      : checks.length || (verified && this.changed) ? 'verified' : this.changed ? 'partial' : 'answered';
    return { outcome, reason, missing, problems, facts: [...facts], retry: missing.length>0 && !(this.documentProof.size && missing.includes('document')) && !this.denied && !admitsFailure };
  }
}
