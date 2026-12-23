import test from 'node:test';
import assert from 'node:assert/strict';
import { matchEdit } from './workspace-tools.mjs';
import { repetitionStats } from './repetition-report.mjs';
test('one escaped quote layer matches only a unique exact span', () => {
  const text = 'export function label(n) { return "Result:" + n; }';
  const escaped = text.replaceAll('"', '\\"');
  assert.equal(matchEdit(text, escaped, 'replacement').old, text);
  assert.equal(matchEdit(text + '\n' + text, escaped, 'replacement').old, escaped);
  assert.equal(matchEdit('const s = "\\n";', 'const s = "\\n";', 'unchanged').old, 'const s = "\\n";');
});
test('repetition denominator includes every call and counts only prior failures', () => {
 assert.deepEqual(repetitionStats([{name:'edit',args:{path:'x'},ok:false,error:'old_text was not found'},
 {name:'edit',args:{path:'x'},ok:false,error:'old_text was not found'}, {name:'read',args:{path:'x'},ok:true}]),
 {calls:3,repeats:1,share:1/3,causes:{'old-text-missing':1}});
});
