import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runAgent } from './agent.mjs';
import { RunEvidence, outputTargets, requirements } from './run-evidence.mjs';
import { TranscriptStore } from './learning.mjs';

const call = (name, args) => ({ function: { name, arguments: args } });
const write = (path, content) => ({ tool_calls: [call('workspace_write', { path, content })] });
const say = content => ({ content });

async function tempFolder(t, files = {}) {
  const folder = await mkdtemp(join(tmpdir(), 'nebula-evidence-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) await writeFile(join(folder, name), text);
  return folder;
}

// Runs the agent on scripted model replies. A reply may be a function of the folder, to change files between turns.
async function scripted(t, { task, files, replies, hooks = {}, ...options }) {
  const folder = await tempFolder(t, files);
  const sent = [];
  const queue = [...replies];
  let finished;
  const answer = await runAgent({ task, folder, writable: true, approve: async () => true, record: () => {}, ...options,
    hooks: { ...hooks, onFinish: info => { finished = info; } },
    infer: async messages => {
      if (/Extract one reusable lesson/.test(messages[0].content)) return say('When a workspace path is missing, list the folder first and read the file it shows.');
      sent.push(messages.at(-1).content);
      const next = queue.shift() ?? say('Done.');
      return typeof next === 'function' ? next(folder) : next;
    } });
  return { answer, assessment: finished.assessment, sent, folder, unused: queue.length };
}

test('a resumed verification requires approval and a denial leaves the output partial', async t => {
  const prior = new RunEvidence('Create saved.txt containing READY');
  prior.written('saved.txt', 'READY');
  const records = [];
  const requested = [];
  const run = await scripted(t, {
    task: 'Create saved.txt containing READY',
    files: { 'saved.txt': 'READY' },
    replies: [say('Done.')],
    verifyCommand: 'node -e "console.log(42)"',
    resumeCheckpoint: { pendingTools: ['verify_gate'], evidence: prior.snapshot() },
    approve: async request => { requested.push(request); return false; },
    record: event => records.push(event)
  });
  assert.equal(requested.length, 1);
  assert.equal(requested[0].alwaysAsk, true);
  assert.equal(records.find(event => event.name === 'verify_gate')?.result.denied, true);
  assert.equal(run.assessment.outcome, 'partial');
  assert.equal(run.assessment.reason, 'denied');
});

test('a file the request protects ("do not modify config.json") is not an output, delete or rename', () => {
  assert.deepEqual(outputTargets('Create out.txt containing done. Do not modify config.json.').outputs, ['out.txt']);
  assert.deepEqual(outputTargets("Fix app.js; don't touch or edit test.js").outputs, ['app.js']);
  assert.deepEqual(outputTargets('Write the report to summary.md but never write to secrets.env').outputs, ['summary.md']);
  assert.deepEqual(outputTargets('Delete a.txt but do not delete b.txt').deletes, ['a.txt']);
  assert.deepEqual(outputTargets("Don't rename a.txt to b.txt").renames, []);
  assert.deepEqual(outputTargets('Do not stop until you create out.txt').outputs, ['out.txt']);
});

test('output targets separate requested outputs from inputs, quoted text, URLs and library names', () => {
  const outputs = task => outputTargets(task).outputs;
  assert.deepEqual(outputs('Read data.csv and write summary.md'), ['summary.md']);
  assert.deepEqual(outputs('Create summary.md from data.csv'), ['summary.md']);
  assert.deepEqual(outputs('Create a.txt, b.txt and c.txt'), ['a.txt', 'b.txt', 'c.txt']);
  assert.deepEqual(outputs('Create hello.txt for my node.js project, e.g. a greeting'), ['hello.txt']);
  assert.deepEqual(outputs('Make my Next.js app print hello'), []);
  assert.deepEqual(outputs('Create links.md with a link to https://example.com/page.html and example.com'), ['links.md']);
  assert.deepEqual(outputs('Add a line saying "see notes.md" to log.txt'), ['log.txt']);
  assert.deepEqual(outputs('Write a script to parse data.csv'), []);
  assert.deepEqual(outputs('Save the results to out/results.json'), ['out/results.json']);
  assert.deepEqual(outputs('Save it to C:\\Users\\me\\Desktop\\x.txt'), []);
  assert.deepEqual(outputs('Copy a.txt to b.txt'), ['b.txt']);
  assert.deepEqual(outputs('Create a file called "notes.txt" containing "hello"'), ['notes.txt']);
  assert.deepEqual(outputs('Edit index.html to use styles.css'), ['index.html']);
  assert.deepEqual(outputTargets('Rename draft.txt to final.txt'), { outputs: [], deletes: [], renames: [{ from: 'draft.txt', to: 'final.txt' }] });
  assert.deepEqual(outputTargets('Delete old.log and temp.txt').deletes, ['old.log', 'temp.txt']);
});

test('requirements skip questions and quoted instructions, and cover delete and rename', () => {
  assert.deepEqual(requirements('Is there a file called notes.txt?'), []);
  assert.deepEqual(requirements('Does app.js have a syntax error?'), []);
  assert.deepEqual(requirements('Summarize "create backup.zip and edit config.json"'), []);
  assert.deepEqual(requirements('Create notes.txt containing hello'), ['file']);
  assert.deepEqual(requirements('Can you create notes.txt?'), ['file']);
  assert.deepEqual(requirements('Delete old.log'), ['file']);
  assert.deepEqual(requirements('Rename draft.txt to final.txt'), ['file']);
  assert.deepEqual(requirements('Build the app'), ['build']);
  assert.deepEqual(requirements('Create notes.txt', { planOnly: true }), []);
  assert.deepEqual(new RunEvidence('Fix the build').required, [], 'no workspace, so no workspace proof is demanded');
  assert.deepEqual(new RunEvidence('Research the web for sources').required, ['web']);
});

test('without a workspace, a claimed file write is still not accepted', async () => {
  let turns = 0;
  const answer = await runAgent({ task: 'Fix the build', record: () => {}, infer: async () => { turns++; return say('I updated build.js.'); } });
  assert.equal(turns, 3);
  assert.match(answer, /^I could not verify the requested work: no file change was observed\./);
});

test('a fabricated success with no tool call is retried twice, then reported as not done', async t => {
  const { answer, assessment, sent } = await scripted(t, { task: 'Create notes.txt containing hello',
    replies: [say('I created notes.txt.'), say('I created notes.txt.'), say('I created notes.txt.')] });
  assert.equal(sent.length, 3);
  assert.match(sent[1], /notes\.txt does not exist/);
  assert.equal(assessment.outcome, 'blocked');
  assert.equal(assessment.reason, 'missing-file');
  assert.doesNotMatch(answer, /^I created/);
  assert.match(answer, /notes\.txt does not exist[\s\S]*not confirmed complete/);
});

test('writing a different file than the one requested is partial, and the claim is kept with what is missing', async t => {
  const { answer, assessment } = await scripted(t, { task: 'Create notes.txt containing hello',
    replies: [write('other.txt', 'hello'), say('Created notes.txt.'), say('Created notes.txt.'), say('Created notes.txt.')] });
  assert.equal(assessment.outcome, 'partial');
  assert.deepEqual(assessment.missing, ['file']);
  assert.match(answer, /^Created notes\.txt\.\n\nNot verified: notes\.txt does not exist\.$/);
});

test('wrong contents are rejected, and a repair after the proof request is verified', async t => {
  const wrong = await scripted(t, { task: 'Create notes.txt containing hello',
    replies: [write('notes.txt', 'goodbye'), say('Created notes.txt.'), say('Created notes.txt.'), say('Created notes.txt.')] });
  assert.equal(wrong.assessment.outcome, 'partial');
  assert.match(wrong.answer, /notes\.txt does not contain "hello"/);

  const repaired = await scripted(t, { task: 'Create notes.txt containing hello',
    replies: [write('notes.txt', 'goodbye'), say('Created notes.txt.'), write('notes.txt', 'hello'), say('Created notes.txt with hello.')] });
  assert.match(repaired.sent[2], /does not contain "hello"/);
  assert.equal(repaired.assessment.outcome, 'verified');
  assert.equal(repaired.assessment.reason, null);
  assert.equal(repaired.answer, 'Created notes.txt with hello.');
});

test('an output changed by something else after it was written is not verified', async t => {
  const { assessment, answer } = await scripted(t, { task: 'Create notes.txt containing hello', replies: [
    write('notes.txt', 'hello'),
    async folder => { await writeFile(join(folder, 'notes.txt'), 'hello, edited elsewhere'); return say('Created notes.txt.'); },
    say('Created notes.txt.'), say('Created notes.txt.')] });
  assert.equal(assessment.outcome, 'partial');
  assert.match(answer, /notes\.txt changed after it was written/);
});

test('a command that reformats a written file after the write is accepted as the current content', async t => {
  const { assessment, answer } = await scripted(t, { task: 'Create notes.txt containing hello', shell: true, replies: [
    write('notes.txt', 'hello'),
    { tool_calls: [call('shell_run', { command: 'node -e "require(\'fs\').appendFileSync(\'notes.txt\', \'\\n\')"' })] },
    say('Created and formatted notes.txt.')] });
  assert.equal(assessment.outcome, 'verified');
  assert.equal(answer, 'Created and formatted notes.txt.');
});

test('a file created by a shell command counts as evidence when it is new', async t => {
  const { assessment, folder } = await scripted(t, { task: 'Create hello.txt with a shell command', shell: true, replies: [
    { tool_calls: [call('shell_run', { command: 'node -e "require(\'fs\').writeFileSync(\'hello.txt\', \'hi\')"' })] },
    say('Created hello.txt.')] });
  assert.equal(await readFile(join(folder, 'hello.txt'), 'utf8'), 'hi');
  assert.equal(assessment.outcome, 'verified');
});

test('a deleted output is not verified', async t => {
  const { assessment, answer } = await scripted(t, { task: 'Create notes.txt containing hello', replies: [
    write('notes.txt', 'hello'), { tool_calls: [call('workspace_delete', { path: 'notes.txt' })] },
    say('Created notes.txt.'), say('Created notes.txt.'), say('Created notes.txt.')] });
  assert.equal(assessment.outcome, 'partial');
  assert.match(answer, /notes\.txt does not exist/);
});

test('delete and rename requests are checked against the files on disk', async t => {
  const deleted = await scripted(t, { task: 'Delete old.log', files: { 'old.log': 'x' },
    replies: [{ tool_calls: [call('workspace_delete', { path: 'old.log' })] }, say('Deleted old.log.')] });
  assert.equal(deleted.assessment.outcome, 'verified');

  const renamed = await scripted(t, { task: 'Rename draft.txt to final.txt', files: { 'draft.txt': 'x' },
    replies: [{ tool_calls: [call('workspace_rename', { from: 'draft.txt', to: 'final.txt' })] }, say('Renamed it.')] });
  assert.equal(renamed.assessment.outcome, 'verified');

  const claimed = await scripted(t, { task: 'Rename draft.txt to final.txt', files: { 'draft.txt': 'x' },
    replies: [say('Renamed it.'), say('Renamed it.'), say('Renamed it.')] });
  assert.equal(claimed.assessment.outcome, 'blocked');
  assert.match(claimed.answer, /draft\.txt was not renamed to final\.txt/);
});

test('an input file named in the request does not have to be written', async t => {
  const { assessment, answer } = await scripted(t, { task: 'Read data.csv and write summary.md', files: { 'data.csv': 'a,b\n1,2' }, replies: [
    { tool_calls: [call('workspace_read', { path: 'data.csv', line: 1 })] }, write('summary.md', '# Summary\nTwo columns.'), say('Wrote summary.md.')] });
  assert.equal(assessment.outcome, 'verified');
  assert.equal(answer, 'Wrote summary.md.');
});

test('a denied write is blocked without a retry; an honest answer stays and a false claim is replaced', async t => {
  const honest = await scripted(t, { task: 'Create notes.txt containing hello', approve: async () => false,
    replies: [write('notes.txt', 'hello'), say('I could not create notes.txt because the write was denied.')] });
  assert.equal(honest.sent.length, 2);
  assert.equal(honest.assessment.outcome, 'blocked');
  assert.equal(honest.assessment.reason, 'denied');
  assert.equal(honest.answer, 'I could not create notes.txt because the write was denied.');

  const claimed = await scripted(t, { task: 'Create notes.txt containing hello', approve: async () => false,
    replies: [write('notes.txt', 'hello'), say('Created notes.txt.')] });
  assert.equal(claimed.sent.length, 2);
  assert.equal(claimed.assessment.reason, 'denied');
  assert.match(claimed.answer, /^I could not verify the requested work: notes\.txt does not exist\./);
});

test('file names containing denial words do not count as an admission of failure', async t => {
  for (const name of ['denied.txt','blocked.txt']) {
    const run = await scripted(t, {
      task: 'Create ' + name + ' containing hello',
      approve: async () => false,
      replies: [write(name, 'hello'), say('I have created ' + name + ' successfully.')]
    });
    assert.equal(run.assessment.outcome,'blocked');
    assert.equal(run.assessment.reason,'denied');
    assert.match(run.answer,/^I could not verify the requested work/);
  }
});

test('a syntax error blocks verification until the file is repaired', async t => {
  const broken = await scripted(t, { task: 'Create app.js that exports a greeting', replies: [
    write('app.js', 'module.exports = () => {'), say('Created app.js.'), say('Created app.js.'), say('Created app.js.')] });
  assert.equal(broken.assessment.reason, 'syntax');
  assert.equal(broken.assessment.outcome, 'partial');
  assert.match(broken.sent[2], /app\.js has a syntax error/);

  const repaired = await scripted(t, { task: 'Create app.js that exports a greeting', replies: [
    write('app.js', 'module.exports = () => {'), say('Created app.js.'), write('./app.js', "module.exports = () => 'hi';"), say('Created app.js.')] });
  assert.equal(repaired.assessment.outcome, 'verified');
});

test('a partial multi-file result names the file that is still missing', async t => {
  const { assessment, answer } = await scripted(t, { task: 'Create a.txt and b.txt', replies: [
    write('a.txt', 'A'), say('Created both files.'), say('Created both files.'), say('Created both files.')] });
  assert.equal(assessment.outcome, 'partial');
  assert.match(answer, /^Created both files\.\n\nNot verified: b\.txt does not exist\.$/);
});

test('a final answer forced by the tool budget is still checked, and the budget notice is kept', async t => {
  const reads = ['a.txt', 'b.txt', 'a.txt', 'b.txt'].map(path => ({ tool_calls: [call('workspace_read', { path, line: 1 })] }));
  const claimed = await scripted(t, { task: 'Create notes.txt containing hello', files: { 'a.txt': 'A', 'b.txt': 'B' },
    settings: { maxSteps: 4 }, replies: [...reads, say('I created notes.txt.')] });
  assert.equal(claimed.assessment.outcome, 'blocked');
  assert.match(claimed.answer, /^I could not verify the requested work: notes\.txt does not exist\./);

  const silent = await scripted(t, { task: 'Create notes.txt containing hello', files: { 'a.txt': 'A', 'b.txt': 'B' },
    settings: { maxSteps: 4 }, replies: [...reads, say('')] });
  assert.match(silent.answer, /^I used the whole tool budget \(4 steps\)[\s\S]*Not verified: notes\.txt does not exist\.$/);
});

test('a code fix keeps its answer when no check ran, and only a test run after the last edit verifies it', async t => {
  const testFile = { 'README.md': 'helo', 'a.test.mjs': "import test from 'node:test'; test('ok', () => {});" };
  const edit = { tool_calls: [call('workspace_edit', { path: 'README.md', old_text: 'helo', new_text: 'hello' })] };
  const runTests = { tool_calls: [call('shell_run', { command: 'node --test a.test.mjs' })] };

  const unchecked = await scripted(t, { task: 'Fix the typo in README.md', files: testFile, replies: [edit, say('Fixed the typo.')] });
  assert.equal(unchecked.assessment.outcome, 'partial');
  assert.match(unchecked.answer, /^Fixed the typo\.\n\nNot verified: no test or verification passed after the last change\.$/);

  const before = await scripted(t, { task: 'Fix the typo in README.md', files: testFile, shell: true, replies: [runTests, edit, say('Fixed the typo.')] });
  assert.equal(before.assessment.outcome, 'partial');

  const after = await scripted(t, { task: 'Fix the typo in README.md', files: testFile, shell: true, replies: [edit, runTests, say('Fixed the typo.')] });
  assert.equal(after.assessment.outcome, 'verified');
  assert.equal(after.answer, 'Fixed the typo.');
});

test('a build must run after the last change, and needs no artifact name in the request', async t => {
  const folder = await tempFolder(t);
  const evidence = new RunEvidence('Build the app', { folder });
  await evidence.prepare();
  evidence.observe('shell_run', { command: 'npm run build' }, { ok: true, exitCode: 0 });
  assert.equal((await evidence.assess('Built the app.', false)).outcome, 'verified');
  evidence.observe('workspace_edit', { path: 'src.js' }, { ok: true });
  const stale = await evidence.assess('Built the app.', false);
  assert.deepEqual(stale.missing, ['build']);
  assert.match(stale.problems.join(), /no successful build/);
});

test('a research answer that cites a page it never opened is not verified', async t => {
  const evidence = new RunEvidence('Research the latest Node.js release');
  evidence.observe('browser_observe', {}, { ok: true, url: 'https://nodejs.org/en/blog' });
  assert.equal((await evidence.assess('See https://nodejs.org/en/blog/release.', false)).outcome, 'verified');
  const cited = await evidence.assess('See https://nodejs.org/en/blog and https://made-up.example/post.', false);
  assert.deepEqual(cited.missing, ['web']);
  assert.match(cited.problems.join(), /made-up\.example/);
});

test('a lesson is learned only when the final evidence verifies the run', async t => {
  const lessons = [];
  const recover = [{ tool_calls: [call('workspace_read', { path: 'missing.txt', line: 1 })] }, { tool_calls: [call('workspace_read', { path: 'a.txt', line: 1 })] }];
  const unverified = await scripted(t, { task: 'Create notes.txt containing hello', files: { 'a.txt': 'A' },
    completionCheck: async () => ({ pass: true }), hooks: { onLesson: text => lessons.push(text) },
    replies: [...recover, say('Created notes.txt.'), say('Created notes.txt.'), say('Created notes.txt.')] });
  assert.equal(unverified.assessment.outcome, 'blocked');
  assert.deepEqual(lessons, []);

  const verified = await scripted(t, { task: 'Create notes.txt containing hello', files: { 'a.txt': 'A' },
    completionCheck: async () => ({ pass: true }), hooks: { onLesson: text => lessons.push(text) },
    replies: [...recover, write('notes.txt', 'hello'), say('Created notes.txt.')] });
  assert.equal(verified.assessment.outcome, 'verified');
  assert.equal(lessons.length, 1);
});

test('unrated runs that were not verified are left out of training data', async t => {
  const folder = await tempFolder(t);
  const store = new TranscriptStore(folder);
  const messages = [{ role: 'user', content: 'task' }];
  await store.save({ chatId: 'c', task: 'a', answer: 'verified', messages, outcome: 'verified' });
  await store.save({ chatId: 'c', task: 'b', answer: 'partial', messages, outcome: 'partial' });
  await store.save({ chatId: 'c', task: 'c', answer: 'legacy', messages });
  const file = join(folder, 'out.jsonl');
  assert.equal((await store.exportJsonl(file)).runs, 2);
  assert.doesNotMatch(await readFile(file, 'utf8'), /"partial"/);
});

test('explicit Margin app names take priority over target export extension (cross-format save)', async () => {
  const ok = new RunEvidence('In Margin Word, insert the summary and save it as summary.pdf.');
  ok.observe('word_command', { command: 'text.insert' }, { ok: true, documentVerified: true });
  ok.observe('word_save', { format: 'pdf' }, { ok: true, documentVerified: true });
  assert.equal((await ok.assess('Inserted and saved summary.pdf.', false, [])).outcome, 'verified');

  const wrongEditor = new RunEvidence('In Margin Word, insert the summary and save it as summary.pdf.');
  wrongEditor.observe('pdf_edit_text', {}, { ok: true, documentVerified: true });
  wrongEditor.observe('pdf_save', {}, { ok: true, documentVerified: true });
  assert.notEqual((await wrongEditor.assess('Inserted and saved summary.pdf.', false, [])).outcome, 'verified');

  const mdToPdf = new RunEvidence('In Margin Markdown, update the title and export it as guide.pdf.');
  mdToPdf.observe('md_replace', {}, { ok: true, documentVerified: true });
  mdToPdf.observe('md_save', {}, { ok: true, documentVerified: true });
  assert.equal((await mdToPdf.assess('Updated and exported guide.pdf.', false, [])).outcome, 'verified');
});

test('safe testCommand variants (node.exe --test, node *.test.mjs, python3 -m pytest) verify code fixes, while plain scripts do not', async t => {
  const folder = await tempFolder(t, { 'math.mjs': 'export const add = (a, b) => a - b;\n' });
  for (const [cmd, expectVerified] of [
    ['node.exe --test math.test.mjs', true],
    ['node math.test.mjs', true],
    ['node ./math.test.mjs', true],
    ['python3 -m pytest', true],
    ['py -m pytest', true],
    ['node app.mjs', false]
  ]) {
    const ev = new RunEvidence('Fix math.mjs', { folder });
    ev.observe('workspace_edit', { path: 'math.mjs' }, { ok: true });
    ev.observe('shell_run', { command: cmd }, { ok: true, exitCode: 0, stdout: 'ok' });
    const assessed = await ev.assess('Fixed math.mjs.', false, []);
    assert.equal(assessed.outcome === 'verified', expectVerified, cmd + ' -> ' + assessed.outcome);
  }
});

test('fix-typo / replace request fails verification if the old string is still in the saved document', async t => {
  const { createHash } = await import('node:crypto');
  const folder = await tempFolder(t);
  const badPath = join(folder, 'lease.md');
  const badText = 'Lease term starts Novmber 2026.\nLease term starts November 2026.\n';
  await writeFile(badPath, badText, 'utf8');
  const sha = createHash('sha256').update(badText).digest('hex');

  const evBad = new RunEvidence('In Margin Markdown, fix the typo "Novmber" to "November" and save lease.md.', { folder });
  evBad.observe('md_replace', {}, { ok: true, documentVerified: true });
  evBad.observe('md_save', {}, { ok: true, documentVerified: true, receipt: { path: badPath, sha256: sha } });
  const resBad = await evBad.assess('Fixed Novmber to November and saved lease.md.', false, []);
  assert.notEqual(resBad.outcome, 'verified', 'must reject when old typo remains in saved file');
  assert.ok(resBad.problems.some(p => p.includes('Novmber')));

  const goodText = 'Lease term starts November 2026.\nRent is 1850.\n';
  await writeFile(badPath, goodText, 'utf8');
  const goodSha = createHash('sha256').update(goodText).digest('hex');
  const evGood = new RunEvidence('In Margin Markdown, fix the typo "Novmber" to "November" and save lease.md.', { folder });
  evGood.observe('md_replace', {}, { ok: true, documentVerified: true });
  evGood.observe('md_save', {}, { ok: true, documentVerified: true, receipt: { path: badPath, sha256: goodSha } });
  const resGood = await evGood.assess('Fixed typo and saved lease.md.', false, []);
  assert.equal(resGood.outcome, 'verified');
});

test('editor edit without save or after an earlier save never verifies when the task asks to save', async () => {
  const noSave = new RunEvidence('In Margin PDF, fix the typo "Novmber" to "November" and save docs/lease.pdf.');
  noSave.observe('pdf_edit_text', {}, { ok: true, documentVerified: true });
  assert.notEqual((await noSave.assess('Fixed typo.', false, [])).outcome, 'verified');

  const editAfterSave = new RunEvidence('In Margin PDF, fix the typo "Novmber" to "November" and save docs/lease.pdf.');
  editAfterSave.observe('pdf_save', {}, { ok: true, documentVerified: true });
  editAfterSave.observe('pdf_edit_text', {}, { ok: true, documentVerified: true });
  assert.notEqual((await editAfterSave.assess('Fixed typo and saved.', false, [])).outcome, 'verified');

  const saveAfterEdit = new RunEvidence('In Margin PDF, fix the typo "Novmber" to "November" and save docs/lease.pdf.');
  saveAfterEdit.observe('pdf_edit_text', {}, { ok: true, documentVerified: true });
  saveAfterEdit.observe('pdf_save', {}, { ok: true, documentVerified: true });
  assert.equal((await saveAfterEdit.assess('Fixed typo and saved.', false, [])).outcome, 'verified');
});

test('proven coding fix stays verified when answer mentions 0 failed or the prior bug, while genuine failure or missing test stays partial', async t => {
  const folder = await tempFolder(t, { 'math.mjs': 'export const add = (a, b) => a + b;\n' });
  const makeProven = () => {
    const ev = new RunEvidence('Fix the bug in math.mjs and run tests.', { folder });
    ev.observe('workspace_edit', { path: 'math.mjs' }, { ok: true });
    ev.observe('shell_run', { command: 'node --test math.test.mjs' }, { ok: true, exitCode: 0, stdout: 'pass 2, fail 0' });
    return ev;
  };
  for (const okAnswer of [
    'Fixed add() in math.mjs. Tests: 2 passed, 0 failed.',
    'Updated math.mjs because add() previously failed when summing. All tests pass now.',
    'Added missing export because isEven did not exist previously. No tests failed.'
  ]) {
    const res = await makeProven().assess(okAnswer, false, []);
    assert.equal(res.outcome, 'verified', okAnswer + ' -> ' + JSON.stringify(res));
  }

  // Negative: genuine failure admission must stay partial even with passing test
  const badAdm = await makeProven().assess('I could not complete the fix; still blocked on the second file.', false, []);
  assert.equal(badAdm.outcome, 'partial');

  // Negative: no passing test must stay partial even with benign answer
  const untested = new RunEvidence('Fix the bug in math.mjs and run tests.', { folder });
  untested.observe('workspace_edit', { path: 'math.mjs' }, { ok: true });
  assert.equal((await untested.assess('Fixed math.mjs; 0 failed.', false, [])).outcome, 'partial');

  // Negative: failing test must stay partial
  const failedTest = new RunEvidence('Fix the bug in math.mjs and run tests.', { folder });
  failedTest.observe('workspace_edit', { path: 'math.mjs' }, { ok: true });
  failedTest.observe('shell_run', { command: 'node --test math.test.mjs' }, { ok: false, exitCode: 1 });
  assert.equal((await failedTest.assess('Fixed math.mjs.', false, [])).outcome, 'partial');
});

test('wrapped testCommand variants verify code fixes while bypasses (|| true, ; echo, redirect, echo) stay partial', async t => {
  const folder = await tempFolder(t, { 'math.mjs': 'export const add = (a, b) => a + b;\n' });
  for (const [cmd, expectVerified] of [
    ['cd sub && node --test math.test.mjs', true],
    ['Set-Location sub; npm.cmd test', true],
    ['NODE_ENV=test node --test', true],
    ['& node --test math.test.mjs', true],
    ['npm t', true],
    ['node --test math.test.mjs 2>&1', true],
    ['node --test || true', false],
    ['node --test; echo ok', false],
    ['echo node --test', false],
    ['cd sub && node app.mjs', false],
    ['node --test > out.txt', false]
  ]) {
    const ev = new RunEvidence('Fix math.mjs', { folder });
    ev.observe('workspace_edit', { path: 'math.mjs' }, { ok: true });
    ev.observe('shell_run', { command: cmd }, { ok: true, exitCode: 0, stdout: 'ok' });
    const assessed = await ev.assess('Fixed math.mjs.', false, []);
    assert.equal(assessed.outcome === 'verified', expectVerified, cmd + ' -> ' + assessed.outcome);
  }
});

test('work done on the Ubuntu VM screen is answered, not blocked, and only for files seen there', async () => {
  const task = 'In the Ubuntu VM, create a document in Mousepad and save it as ~/vm-note.txt.';
  const screen = title => ({ ok: true, result: 'Done: click button "Save"\nScreen 4 of VM nebula-vm.\nActive window: "' + title + '"' });
  const run = async (title, name = 'mcp_noca_lite_click') => {
    const evidence = new RunEvidence(task);
    if (title) evidence.observe(name, { element: 3 }, screen(title));
    return evidence.assess('I saved the document as ~/vm-note.txt.', false);
  };
  assert.equal((await run('~/vm-note.txt - Mousepad')).outcome, 'answered');
  assert.equal((await run('Untitled 1 - Mousepad')).outcome, 'blocked');
  assert.equal((await run('')).outcome, 'blocked');
  assert.equal((await run('~/vm-note.txt - Mousepad', 'mcp_other_click')).outcome, 'blocked');
});
