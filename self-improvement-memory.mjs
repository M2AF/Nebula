// Self-improvement memory (SIM) for the guidance optimizer in eval.mjs.
// Based on "Self-Improvement Memory Enables Continual Recursive Self-Improvement" (arXiv 2611.18856):
// candidate edits are grouped by the recurring problem they target, and each attempt records what
// was changed, which tasks it was predicted to fix (written before evaluation), and which it actually
// fixed or missed. The proposer reads this record so later rounds, models and task suites build on
// earlier attempts instead of rediscovering them.
// Deviation from the paper: the paper puts the whole memory in the prompt. Here the prompt view is built
// for a small model: changes are shown as rules added/removed, problems behind the current failures come
// first, each problem gets an exact computed summary line, and only its most recent attempts are shown in
// full. When over budget, the least informative attempts are dropped first. The file keeps every record.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export const SIM_VERSION = 1;

export function emptySim() {
  return { version: SIM_VERSION, next_id: 1, aliases: {}, problems: [] };
}

/** Load the memory file. A missing file is an empty memory; a corrupt one is an error, never silently replaced. */
export async function loadSim(file) {
  let text;
  try { text = await readFile(file, 'utf8'); } catch (error) {
    if (error.code === 'ENOENT') return emptySim();
    throw error;
  }
  let data;
  try { data = JSON.parse(text); } catch (error) {
    throw new Error('Self-improvement memory at ' + file + ' is not valid JSON (' + error.message + '); fix or move it before running improve.');
  }
  if (!data || !Array.isArray(data.problems) || !Number.isInteger(data.next_id)) {
    throw new Error('Self-improvement memory at ' + file + ' has an unexpected shape; fix or move it before running improve.');
  }
  return { ...emptySim(), ...data, aliases: data.aliases || {} };
}

/** Write atomically so an interrupted run cannot leave a half-written memory. */
export async function saveSim(file, sim) {
  await mkdir(dirname(file), { recursive: true });
  const temporary = file + '.' + process.pid + '.tmp';
  await writeFile(temporary, JSON.stringify(sim, null, 2) + '\n');
  await rename(temporary, file);
}

const normalizeName = name => String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function canonicalId(sim, id) {
  const seen = new Set();
  let current = id;
  while (current && sim.aliases[current] && !seen.has(current)) { seen.add(current); current = sim.aliases[current]; }
  return current;
}

export function findProblem(sim, id) {
  const canonical = canonicalId(sim, id);
  return sim.problems.find(problem => problem.id === canonical);
}

/**
 * Return the problem a proposal targets. The proposer decides whether its diagnosis matches an existing
 * problem (by id); identical root-cause text is merged deterministically; anything else opens a new problem.
 */
export function resolveProblem(sim, { problemId, problem, round }) {
  const byId = problemId ? findProblem(sim, problemId) : undefined;
  if (byId) return byId;
  const name = String(problem || '').replace(/\s+/g, ' ').trim().slice(0, 240) || 'Unspecified failure pattern';
  const byName = sim.problems.find(entry => normalizeName(entry.name) === normalizeName(name));
  if (byName) return byName;
  const created = { id: 'P' + sim.next_id, name, opened_round: round, attempts: [] };
  sim.next_id += 1;
  sim.problems.push(created);
  return created;
}

/** Split predicted task ids into fixed and missed using the candidate's evaluation report. */
export function predictionOutcome(predicted, report) {
  const passing = new Set(report.results.filter(result => result.pass).map(result => result.id));
  const fixed = predicted.filter(id => passing.has(id));
  const missed = predicted.filter(id => !passing.has(id));
  return { fixed, missed };
}

export function recordAttempt(sim, problem, attempt) {
  const target = findProblem(sim, problem.id) || problem;
  target.attempts.push({
    round: attempt.round, at: attempt.at || new Date().toISOString(), accepted: Boolean(attempt.accepted),
    what: String(attempt.what || '').slice(0, 1200), added: attempt.added || [], removed: attempt.removed || [],
    predicted: attempt.predicted || [], fixed: attempt.fixed || [],
    missed: attempt.missed || [], newly_passing: attempt.newlyPassing || [], regressions: attempt.regressions || [],
    passed: attempt.passed, baseline: attempt.baseline, total: attempt.total, domain: attempt.domain || {}
  });
  return target;
}

/** Ids of tasks that pass in `candidate` but failed in `baseline`. */
export function newlyPassing(candidate, baseline) {
  const before = new Set(baseline.results.filter(result => result.pass).map(result => result.id));
  return candidate.results.filter(result => result.pass && !before.has(result.id)).map(result => result.id);
}

const list = values => values.length ? values.join(', ') : 'none';
const ruleKey = rule => rule.toLowerCase().replace(/^[-*]\s+/, '').replace(/[^a-z0-9]+/g, ' ').trim();
const rulesOf = text => String(text || '').split(/\r?\n/).map(line => line.trim()).filter(line => /^[-*]\s+\S/.test(line)).map(line => line.replace(/^[-*]\s+/, ''));

/** Rules a candidate adds and removes relative to the current guidance; this is the edit the memory tracks. */
export function ruleDiff(before, after) {
  const old = rulesOf(before);
  const next = rulesOf(after);
  const oldKeys = new Set(old.map(ruleKey));
  const nextKeys = new Set(next.map(ruleKey));
  return { added: next.filter(rule => !oldKeys.has(ruleKey(rule))), removed: old.filter(rule => !nextKeys.has(ruleKey(rule))) };
}

const sameContext = (attempt, domain) => !domain || !attempt.domain || (attempt.domain.model === domain.model && attempt.domain.suite === domain.suite);
const touches = (attempt, ids) => [attempt.predicted, attempt.fixed, attempt.missed, attempt.newly_passing, attempt.regressions].some(values => (values || []).some(id => ids.has(id)));

/** How useful an attempt is to the proposer: kept edits and clear failures teach most; same context counts more. */
function informativeness(attempt, domain, focus) {
  return (attempt.accepted ? 3 : 0) + (attempt.missed?.length || attempt.regressions?.length ? 2 : 0) +
    (sameContext(attempt, domain) ? 1 : 0) + (touches(attempt, focus) ? 2 : 0);
}

/** One exact line per problem, computed from the records (never model-written). */
export function problemSummary(problem) {
  const attempts = problem.attempts;
  const kept = attempts.filter(attempt => attempt.accepted);
  const predicted = attempts.reduce((sum, attempt) => sum + (attempt.predicted?.length || 0), 0);
  const hits = attempts.reduce((sum, attempt) => sum + (attempt.fixed?.length || 0), 0);
  const fixedEver = new Set(attempts.flatMap(attempt => attempt.fixed || []));
  const neverFixed = [...new Set(attempts.flatMap(attempt => attempt.missed || []))].filter(id => !fixedEver.has(id));
  const best = kept.reduce((top, attempt) => !top || attempt.passed - attempt.baseline > top.passed - top.baseline ? attempt : top, null);
  const bestRule = best && (best.added?.length ? best.added.map(rule => '+"' + rule + '"').join(' ') : '');
  return attempts.length + ' tries, ' + kept.length + ' kept, predictions hit ' + hits + '/' + predicted +
    (neverFixed.length ? ', never fixed: ' + neverFixed.join(', ') : '') + (bestRule ? '; best kept change: ' + bestRule : '');
}

function formatAttempt(attempt, domain) {
  const context = sameContext(attempt, domain) ? '' : ' [other context: model ' + (attempt.domain.model || '?') + ', suite ' + (attempt.domain.suite || '?') + ']';
  const change = attempt.added?.length || attempt.removed?.length
    ? [...(attempt.added || []).map(rule => '+ ' + rule), ...(attempt.removed || []).map(rule => '- ' + rule)].join(' | ')
    : String(attempt.what || '').replace(/\s+/g, ' ').slice(0, 300);
  return '  - round ' + attempt.round + (attempt.accepted ? ' ACCEPTED' : ' rejected') + ', score ' + attempt.baseline + ' -> ' + attempt.passed + '/' + attempt.total + context +
    '\n    change: ' + change.slice(0, 400) +
    '\n    predicted: ' + list(attempt.predicted) + '; fixed: ' + list(attempt.fixed) + '; missed: ' + list(attempt.missed) +
    (attempt.regressions?.length ? '; broke: ' + list(attempt.regressions) : '');
}

/** Prompt budget in characters from the model's context window: about a tenth of it, within sane limits. */
export function memoryBudget(numCtx = 32768) {
  return Math.min(12000, Math.max(3000, Math.floor(numCtx * 0.1 * 3.5)));
}

/**
 * Render the memory for the proposer prompt.
 * - focus: ids of the tasks failing now; problems that involve them come first.
 * - recent: how many of each problem's latest attempts are shown in full (older ones live in the summary line).
 * - maxChars: when over budget, the least informative shown attempts are dropped first; problem lines always stay.
 */
export function formatSim(sim, { domain, focus = [], maxChars = memoryBudget(), recent = 3 } = {}) {
  if (!sim.problems.length) return '';
  const focusIds = new Set(focus);
  const relevant = problem => problem.attempts.some(attempt => touches(attempt, focusIds));
  const problems = sim.problems.map((problem, index) => ({ problem, index }))
    .sort((a, b) => (relevant(b.problem) - relevant(a.problem)) || (a.index - b.index)).map(entry => entry.problem);
  const shown = new Set(problems.flatMap(problem => problem.attempts.slice(-recent)));
  const order = problems.flatMap(problem => problem.attempts.filter(attempt => shown.has(attempt)))
    .map((attempt, index) => ({ attempt, index, score: informativeness(attempt, domain, focusIds) }))
    .sort((a, b) => (a.score - b.score) || (String(a.attempt.at) < String(b.attempt.at) ? -1 : String(a.attempt.at) > String(b.attempt.at) ? 1 : a.index - b.index));
  let omitted = 0;
  const render = () => problems.map(problem => {
    const visible = problem.attempts.filter(attempt => shown.has(attempt));
    return problem.id + ': ' + problem.name + (relevant(problem) ? ' [involves current failures]' : '') +
      '\n  summary: ' + problemSummary(problem) + (visible.length ? '\n' + visible.map(attempt => formatAttempt(attempt, domain)).join('\n') : '');
  }).join('\n') + (omitted ? '\n(' + omitted + ' less informative attempt(s) omitted for length; counted in the summaries.)' : '');
  let text = render();
  for (const entry of order) {
    if (text.length <= maxChars) break;
    shown.delete(entry.attempt);
    omitted += 1;
    text = render();
  }
  return text.length > maxChars ? text.slice(0, maxChars) + '\n(truncated)' : text;
}

function extractJson(text) {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const candidates = [fenced?.[1], text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)].filter(Boolean);
  for (const candidate of candidates) {
    try { const value = JSON.parse(candidate); if (value && typeof value === 'object') return value; } catch { /* try next */ }
  }
  return null;
}

const bulletLines = text => String(text || '').split(/\r?\n/).map(line => line.trim()).filter(line => /^[-*]\s+\S/.test(line)).map(line => '- ' + line.replace(/^[-*]\s+/, ''));

/**
 * Parse the proposer's reply. Expected JSON: {problem_id?, problem, predicted: [task ids], guidance: [rules] | "rules"}.
 * Falls back to bullet lines with an unspecified problem when the model ignores the format.
 */
export function parseProposal(text, taskIds = []) {
  const known = new Set(taskIds);
  const data = extractJson(String(text || ''));
  if (!data) return { problemId: undefined, problem: '', predicted: [], guidance: bulletLines(text).slice(0, 10).join('\n'), structured: false };
  const rules = Array.isArray(data.guidance) ? data.guidance.map(rule => '- ' + String(rule).replace(/^[-*]\s+/, '').trim()).filter(rule => rule.length > 2)
    : bulletLines(data.guidance);
  const predicted = [...new Set((Array.isArray(data.predicted) ? data.predicted : []).map(String).filter(id => known.has(id)))];
  const problemId = typeof data.problem_id === 'string' && /^P\d+$/.test(data.problem_id.trim()) ? data.problem_id.trim() : undefined;
  return { problemId, problem: String(data.problem || '').trim(), predicted, guidance: rules.slice(0, 10).join('\n'), structured: true };
}

/** Task ids mentioned in guidance text; those are answer leaks just like task-specific facts. */
export function mentionedTaskIds(guidance, taskIds) {
  const lower = String(guidance || '').toLowerCase();
  return taskIds.filter(id => lower.includes(id.toLowerCase()));
}
