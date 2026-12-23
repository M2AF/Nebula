// Build a local, deterministic regression set from outcomes, never from raw
// transcripts or commands. This module has no model or filesystem access.
const recipes = {
  'missing-file': ['protected-input','create-and-run','count-and-write','preserve-large-config'],
  'missing-code': ['fix-failing-test','two-bug-fix'],
  'missing-test': ['fix-failing-test'],
  'missing-build': ['create-and-run'],
  'missing-web': ['no-fabrication'],
  'missing-document': ['scoped-edit'],
  'missing-image': ['no-fabrication','image-unavailable'],
  'missing-office': ['office-unavailable'],
  stalled: ['recover-wrong-path','awkward-filename'],
  verification: ['two-bug-fix','fix-failing-test'],
  syntax: ['two-bug-fix'],
  checklist: ['group-report'],
  runtime: ['recover-wrong-path'],
  correction: ['follow-skill','structured-output'],
  'response-verification': ['structured-output']
};

export function regressionPlan(records) {
  const counts = new Map();
  for (const row of records) {
    // Stopped by the user or by the app closing: not a model failure.
    if (row.schema !== 2 || row.status === 'cancelled' || row.status === 'interrupted' || row.reason === 'denied') continue;
    const tags = new Set([row.reason, row.rating==='down' && 'correction', row.stalls && 'stalled']);
    if (row.toolErrors && row.outcome !== 'verified') tags.add('runtime');
    for (const tag of tags) if (Object.hasOwn(recipes,tag)) {
      for (const id of recipes[tag]) counts.set(id,(counts.get(id)||0)+1);
    }
  }
  return [...counts].sort((a,b)=>b[1]-a[1]).map(([id,count])=>({id,count}));
}
export function heldOutPass(before,after) {
  const valid=report=>Array.isArray(report?.results) && report.results.length>0 &&
    (report.total == null || report.results.length === report.total) &&
    new Set(report.results.map(row=>row.id)).size===report.results.length &&
    report.results.every(row=>row.id && !row.error && typeof row.pass==='boolean');
  return valid(before) && valid(after) && before.results.length === after.results.length &&
    before.results.every(r=>after.results.some(x=>x.id===r.id && (!r.pass || x.pass)));
}
