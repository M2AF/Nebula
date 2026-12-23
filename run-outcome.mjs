// What every entry point (desktop chat and queue, the phone through the desktop, the CLI, learning and routing)
// counts as a run that achieved its request. Each keeps its own approval rules and its own way of reporting.

/** Outcomes of a run whose evidence held up: work proved by its checks, or an answer that needed none. */
export const SUCCESS_OUTCOMES = Object.freeze(['verified', 'answered']);

/**
 * True when an outcome, or an assessment ({ outcome, missing }), is a success: verified or answered, and no
 * required proof is missing. Partial, blocked, failed, cancelled and interrupted runs are not.
 */
export function succeeded(value) {
  const assessment = typeof value === 'string' ? { outcome: value } : value;
  if (!assessment || typeof assessment !== 'object') return false;
  if (Array.isArray(assessment.missing) && assessment.missing.length) return false;
  return SUCCESS_OUTCOMES.includes(assessment.outcome);
}
