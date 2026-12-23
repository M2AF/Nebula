// Real packaged PDF recovery. Only the disposable copy of app.asar trusts the
// generated signing key. The canonical executable and installed add-ons are untouched.
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:http';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, basename, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import * as asar from '@electron/asar';
import { _electron as electron } from 'playwright';
import mupdf from 'mupdf';
import { agentWalletPublicKey } from './addons.mjs';
import { buildAppPackage } from './nebula-app-release.mjs';
import { installAppPackage } from './nebula-apps.mjs';
import { migrateWorkspace } from './workspace-state.mjs';
import { normalizeSettings } from './ollama.mjs';
import { RunJournal } from './run-journal.mjs';

const packaged = process.env.NEBULA_PC_EXECUTABLE;
assert.ok(packaged, 'Set NEBULA_PC_EXECUTABLE to the packaged Nebula exe.');
const root = await mkdtemp(join(tmpdir(), 'nebula-pdf-intent-'));
const profile = join(root, 'profile'), folder = join(root, 'workspace');
const output = join(profile, 'output'), files = join(output, 'Files');
const journal = new RunJournal(join(profile, 'agent-journal'));
let app, page, scenario = 'complete', resumed = false, pdfId;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const prompt = () => 'In Margin PDF, open ' + scenario + '.pdf and export a copy as ' + scenario + '-edited.pdf.';
const call = (tools, name, args) => ({ tool_calls: [{ function: tools?.some(tool => tool.function.name === name)
  ? { name, arguments: args } : { name: 'tool_search', arguments: { query: name } } }] });

const server = createServer(async (request, response) => {
  let raw = '';
  for await (const part of request) raw += part;
  const body = JSON.parse(raw || '{}');
  const json = value => response.end(JSON.stringify(value) + '\n');
  if (request.url === '/api/tags') return json({ models: [{ name: 'gemma4:12b' }, { name: 'embeddinggemma' }] });
  if (request.url === '/api/ps') return json({ models: [] });
  if (request.url === '/api/version') return json({ version: '0.40.21' });
  if (request.url === '/api/embed') return json({ embeddings: [[1, 0, 0]] });
  if (request.url !== '/api/chat') return json({ done: true });
  const from = body.messages.findLastIndex(message => message.role === 'user' && String(message.content).includes(prompt()));
  const turn = body.messages.slice(from + 1);
  const used = turn.flatMap(message => message.tool_calls ?? []).map(action => action.function.name);
  const observed = turn.filter(message => message.role === 'tool').map(message => {
    try { return JSON.parse(message.content); } catch { return {}; }
  });
  pdfId = observed.find(result => result.opened?.id)?.opened.id ?? pdfId;
  const next = !resumed && !pdfId ? call(body.tools, 'pdf_open', { path: scenario + '.pdf' })
    : !used.includes('pdf_export') ? call(body.tools, 'pdf_export', { id: pdfId, format: 'pdf' })
    : { content: 'Exported ' + scenario + '-edited.pdf.' };
  return json({ done: true, message: { role: 'assistant', ...next }, prompt_eval_count: 300, eval_count: 10 });
});

const jobs = () => page.evaluate(() => window.workspace.agentJobs('list'));
async function within(check, detail) {
  const until = Date.now() + 45000;
  while (Date.now() < until) {
    const result = await check();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw Error('Timed out waiting for ' + detail);
}

try {
  await mkdir(folder, { recursive: true });
  await mkdir(files, { recursive: true });
  const testApp = join(root, 'app');
  await cp(dirname(resolve(packaged)), testApp, { recursive: true });
  const archive = join(testApp, 'resources', 'app.asar'), unpacked = join(root, 'core');
  asar.extractAll(archive, unpacked);
  const keys = generateKeyPairSync('ed25519');
  const publicKey = Buffer.from(keys.publicKey.export({ format: 'jwk' }).x, 'base64url').toString('base64');
  const anchor = join(unpacked, 'addons.mjs'), source = await readFile(anchor, 'utf8');
  assert.equal(source.split(agentWalletPublicKey).length, 2, 'replace the public anchor only in the test archive');
  await writeFile(anchor, source.replace(agentWalletPublicKey, publicKey));
  await asar.createPackage(unpacked, archive);
  const addon = await buildAppPackage('margin-pdf', '99.0.0', keys.privateKey);
  await installAppPackage({ root: join(profile, 'addons'), text: addon.text, publicKey });

  const pdf = new mupdf.PDFDocument();
  pdf.insertPage(-1, pdf.addPage([0, 0, 200, 200], 0, {}, '0 0 100 100 re S'));
  const bytes = Buffer.from(pdf.saveToBuffer().asUint8Array());
  pdf.destroy();
  for (const name of ['complete', 'torn']) await writeFile(join(folder, name + '.pdf'), bytes);

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const host = 'http://127.0.0.1:' + server.address().port;
  const state = migrateWorkspace();
  state.chats[0].folder = folder;
  state.settings = normalizeSettings({ ollamaUrl: host, comfyUrl: host, setupDone: true, ollamaAutoStart: false,
    comfyAutoStart: false, unslothAutoStart: false, preloadModel: false, pcAssistantEnabled: false, cpuAdvisor: false, numCtx: 8192 });
  await writeFile(join(profile, 'workspace-v2.json'), JSON.stringify(state));
  async function launch() {
    app = await electron.launch({ executablePath: join(testApp, basename(packaged)), args: ['--disable-gpu'],
      env: { ...process.env, GEMMA_HARNESS_USER_DATA: profile, GEMMA_HARNESS_OUTPUT_ROOT: output, OLLAMA_HOST: host, GEMMA_PHONE_HOST: '127.0.0.1', GEMMA_PHONE_PORT: '49719' } });
    page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.workspace));
  }

  await launch();
  for (const name of ['complete', 'torn']) {
    scenario = name;
    resumed = false;
    pdfId = null;
    const torn = name === 'torn', target = join(files, name + '-edited.pdf');
    await app.evaluate((_electron, { target, torn }) => {
      const fs = process.getBuiltinModule('node:fs/promises'), open = fs.open;
      fs.open = async (path, flags, ...args) => {
        const handle = await open(path, flags, ...args);
        if (path !== target || flags !== 'wx') return handle;
        const write = handle.writeFile.bind(handle);
        handle.writeFile = async (bytes, ...options) => {
          await write(torn ? Buffer.from(bytes).subarray(0, 16) : bytes, ...options);
          await handle.sync();
          await new Promise(() => {});
        };
        return handle;
      };
      process.getBuiltinModule('node:module').syncBuiltinESMExports();
    }, { target, torn });
    await page.evaluate(async task => {
      await window.workspace.agentJobs('clearFinished');
      await window.workspace.agentJobs('enqueue', { task });
      void window.workspace.agentJobs('start');
    }, prompt());
    const landed = await within(async () => {
      const contents = await readFile(target).catch(() => null);
      return contents?.length > 0 && contents;
    }, 'the real PDF bytes');
    const row = (await journal.listInterrupted())[0];
    assert.equal(row.intent.tool, 'pdf_export');
    const [intent] = row.intent.targets;
    assert.equal(intent.path, target);
    assert.equal(intent.before.exists, false);
    assert.equal(row.evidence?.artifactReceipts?.length ?? 0, 0);
    if (torn) assert.equal(landed.length, 16);
    else assert.equal(intent.expected.sha256, hash(landed));

    const exited = app.waitForEvent('close', { timeout: 30000 });
    const closing = app.evaluate(({ app }) => app.exit(0)).catch(() => {});
    await exited;
    await closing;
    app = null;
    await launch();
    await within(async () => (await jobs()).interrupted.find(item => item.id === row.runId), 'the interrupted export');
    resumed = true;
    const resume = () => page.evaluate(id => window.workspace.agentJobs('resume', { id, reviewed: true }), row.runId);
    if (torn) {
      await assert.rejects(resume(), /Recovery blocked.*torn-edited.pdf/);
      assert.equal((await journal.load(row.runId)).intent.tool, 'pdf_export');
      assert.equal((await jobs()).items[0].status, 'interrupted');
    } else {
      await resume();
      await within(async () => (await jobs()).items[0]?.status === 'verified', 'the verified queue result');
      assert.equal(await journal.load(row.runId), null);
      const decoded = mupdf.Document.openDocument(landed, 'application/pdf');
      assert.equal(decoded.countPages(), 1);
      decoded.destroy();
    }
    assert.equal(hash(await readFile(target)), hash(landed));
    assert.deepEqual((await readdir(files)).filter(file => file.startsWith(name)), [basename(target)]);
    console.log(torn ? 'PASS torn PDF is blocked and keeps its intent' : 'PASS complete PDF reconciles without a duplicate or a receipt');
  }
} finally {
  await app?.close().catch(() => {});
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  await rm(root, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
}
