// The Output tab's "files changed" diffs: smallest line changes, GitHub-style hunks, and file status.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffLines, fileChange, hunks, lines } from './file-diff.mjs';

const flat = diff => diff.map(line => line.type + line.text).join('|');

test('finds the smallest change between two versions', () => {
  assert.equal(flat(diffLines(['a', 'b', 'c'], ['a', 'x', 'c'])), ' a|-b|+x| c');
  assert.equal(flat(diffLines(['a', 'b', 'c', 'd'], ['a', 'c', 'd', 'e'])), ' a|-b| c| d|+e');
  assert.equal(flat(diffLines([], ['new'])), '+new');
  assert.equal(flat(diffLines(['old'], [])), '-old');
  assert.equal(flat(diffLines(['same'], ['same'])), ' same');
  // Inserting in the middle of a long run keeps everything else unchanged.
  const before = Array.from({ length: 50 }, (_, index) => 'line ' + index);
  const after = [...before.slice(0, 25), 'inserted', ...before.slice(25)];
  const diff = diffLines(before, after);
  assert.equal(diff.filter(line => line.type === '+').length, 1);
  assert.equal(diff.filter(line => line.type === '-').length, 0);
});

test('a trailing newline and Windows line endings do not count as changes', () => {
  assert.deepEqual(lines('a\r\nb\r\n'), ['a', 'b']);
  assert.equal(fileChange('f', 'a\nb\n', 'a\r\nb\r\n').added, 0);
});

test('groups changes into hunks with three lines of context and numbers both sides', () => {
  const before = Array.from({ length: 40 }, (_, index) => 'line ' + (index + 1));
  const after = before.slice();
  after[5] = 'changed';
  after.splice(30, 1);
  const { hunks: parts, added, removed } = hunks(diffLines(before, after));
  assert.equal(added, 1);
  assert.equal(removed, 2);
  assert.deepEqual(parts.map(part => [part.oldStart, part.oldLines, part.newStart, part.newLines]), [[3, 7, 3, 7], [28, 7, 28, 6]]);
  const changedLine = parts[0].lines.find(line => line.type === '+');
  assert.deepEqual([changedLine.old, changedLine.new, changedLine.text], [null, 6, 'changed']);
  const removedLine = parts[0].lines.find(line => line.type === '-');
  assert.deepEqual([removedLine.old, removedLine.new, removedLine.text], [6, null, 'line 6']);
});

test('a new file is all added, a deleted one all removed, and huge diffs are capped but counted exactly', () => {
  const created = fileChange('src/new.js', null, 'one\ntwo\n');
  assert.equal(created.status, 'created');
  assert.deepEqual([created.added, created.removed], [2, 0]);
  const deleted = fileChange('old.js', 'gone\n', null);
  assert.equal(deleted.status, 'deleted');
  assert.equal(deleted.removed, 1);
  const before = Array.from({ length: 3000 }, (_, index) => 'b' + index).join('\n');
  const after = Array.from({ length: 3000 }, (_, index) => 'c' + index).join('\n');
  const started = Date.now();
  const rewrite = fileChange('big.txt', before, after, { maxLines: 200 });
  assert.ok(Date.now() - started < 3000, 'a rewritten file is quick');
  assert.deepEqual([rewrite.added, rewrite.removed, rewrite.truncated], [3000, 3000, true]);
  assert.equal(rewrite.hunks.reduce((sum, part) => sum + part.lines.length, 0), 200);
});
