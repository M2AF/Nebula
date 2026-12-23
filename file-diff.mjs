// Line diffs for the Output tab's "files changed" view: what a task changed in each file, as GitHub-style hunks
// (removed lines in red, added in green, 3 lines of context). Myers' algorithm finds the smallest set of changes.

/** Lines of a file's text, without a final empty line from a trailing newline. */
export function lines(text) {
  if (!text) return [];
  const all = String(text).split(/\r?\n/);
  if (all.at(-1) === '') all.pop();
  return all;
}

/**
 * The smallest edit from `before` to `after` as a list of { type: ' ' | '-' | '+', text }. Above maxEdits changes it
 * stops searching and reports every line as removed and added, which is right for a rewritten file and fast.
 */
export function diffLines(before, after, { maxEdits = 2000 } = {}) {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let endBefore = before.length;
  let endAfter = after.length;
  while (endBefore > start && endAfter > start && before[endBefore - 1] === after[endAfter - 1]) { endBefore--; endAfter--; }
  const a = before.slice(start, endBefore);
  const b = after.slice(start, endAfter);
  const middle = myers(a, b, maxEdits) ?? [...a.map(text => ({ type: '-', text })), ...b.map(text => ({ type: '+', text }))];
  return [
    ...before.slice(0, start).map(text => ({ type: ' ', text })),
    ...middle,
    ...before.slice(endBefore).map(text => ({ type: ' ', text }))
  ];
}

/** Myers' O((N+M)D) diff. Returns null when more than maxEdits changes are needed. */
function myers(a, b, maxEdits) {
  const n = a.length;
  const m = b.length;
  if (!n && !m) return [];
  if (!n) return b.map(text => ({ type: '+', text }));
  if (!m) return a.map(text => ({ type: '-', text }));
  const max = Math.min(n + m, maxEdits);
  const offset = max;
  let v = new Int32Array(2 * max + 2);
  const trace = [];
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? v[offset + k + 1] : v[offset + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x++; y++; }
      v[offset + k] = x;
      if (x >= n && y >= m) return backtrack(trace, v, a, b, offset, d);
    }
  }
  return null;
}

function backtrack(trace, last, a, b, offset, depth) {
  const out = [];
  let x = a.length;
  let y = b.length;
  for (let d = depth; d > 0; d--) {
    const v = trace[d];
    const k = x - y;
    const fromInsert = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]);
    const prevK = fromInsert ? k + 1 : k - 1;
    const prevX = v[offset + prevK];
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) out.push({ type: ' ', text: a[--x] }), y--;
    if (fromInsert) out.push({ type: '+', text: b[--y] });
    else out.push({ type: '-', text: a[--x] });
  }
  while (x > 0 && y > 0) out.push({ type: ' ', text: a[--x] }), y--;
  return out.reverse();
}

/**
 * Groups a diff into hunks with `context` unchanged lines around each change, numbering lines in the old and new file.
 * Returns { hunks: [{ oldStart, oldLines, newStart, newLines, lines: [{ type, text, old, new }] }], added, removed }.
 */
export function hunks(diff, { context = 3 } = {}) {
  let oldNo = 0;
  let newNo = 0;
  const numbered = diff.map(line => {
    if (line.type !== '+') oldNo++;
    if (line.type !== '-') newNo++;
    return { ...line, old: line.type === '+' ? null : oldNo, new: line.type === '-' ? null : newNo };
  });
  const changed = numbered.map((line, index) => (line.type === ' ' ? -1 : index)).filter(index => index >= 0);
  const groups = [];
  for (const index of changed) {
    const from = Math.max(0, index - context);
    const to = Math.min(numbered.length - 1, index + context);
    const last = groups.at(-1);
    if (last && from <= last.to + 1) last.to = Math.max(last.to, to);
    else groups.push({ from, to });
  }
  const result = groups.map(({ from, to }) => {
    const part = numbered.slice(from, to + 1);
    const olds = part.filter(line => line.old !== null);
    const news = part.filter(line => line.new !== null);
    return { oldStart: olds[0]?.old ?? (numbered.slice(0, from).filter(line => line.old !== null).at(-1)?.old ?? 0),
      oldLines: olds.length, newStart: news[0]?.new ?? (numbered.slice(0, from).filter(line => line.new !== null).at(-1)?.new ?? 0),
      newLines: news.length, lines: part };
  });
  return { hunks: result, added: diff.filter(line => line.type === '+').length, removed: diff.filter(line => line.type === '-').length };
}

/**
 * What one file change looks like for the Output tab. `before` is null for a file the task created, `after` null for
 * one that no longer exists. Long diffs are capped at maxLines shown lines (the counts stay exact).
 */
export function fileChange(path, before, after, { maxLines = 1500 } = {}) {
  const status = before === null ? 'created' : after === null ? 'deleted' : 'modified';
  const { hunks: parts, added, removed } = hunks(diffLines(lines(before), lines(after)));
  let shown = 0;
  const kept = [];
  for (const part of parts) {
    if (shown >= maxLines) break;
    const room = maxLines - shown;
    kept.push(part.lines.length > room ? { ...part, lines: part.lines.slice(0, room) } : part);
    shown += Math.min(part.lines.length, room);
  }
  return { path, status, added, removed, hunks: kept, truncated: kept.length < parts.length || kept.some((part, index) => part.lines.length < parts[index].lines.length) };
}
