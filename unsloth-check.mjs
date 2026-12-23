// Isolated Electron regression: no real models, profile, keys or user files.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, writeFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';
import { normalizeSettings } from './ollama.mjs';
import { migrateWorkspace } from './workspace-state.mjs';
import { checkDir } from './check-output.mjs';

const profile = await mkdtemp(join(tmpdir(), 'nebula-unsloth-ui-'));
const evidence = checkDir('unsloth');
const key = 'fixture-unsloth-key';
const models = ['ollama/fixture-smart', 'ollama/fixture-fast', 'ollama/qwen3.5:9b'];
const requests = [], errors = [];
let instance;
let activePage;
let loadedModel = null;
let failAdaptiveLoad = false;
const server = createServer(async (request, response) => {
  let raw = ''; for await (const part of request) raw += part;
  const body = raw ? JSON.parse(raw) : null;
  requests.push({ path: request.url, body, auth: request.headers.authorization });
  response.setHeader('Content-Type', 'application/json');
  if (request.url.startsWith('/v1/') || request.url.startsWith('/api/inference/') || request.url.startsWith('/api/models/') || request.url.startsWith('/models/')) {
    if (request.headers.authorization !== 'Bearer ' + key) { response.statusCode = 401; response.end(JSON.stringify({ error: 'Unauthorized' })); return; }
    if (request.url === '/v1/models') { response.end(JSON.stringify({ data: models.map(id => ({ id, loaded: id === loadedModel, parameter_size: "4B", size: 2147483648 })) })); return; }
    if (request.url === '/api/models/local') { response.end(JSON.stringify({ models: models.map((model_id, index) => ({ model_id, id: 'ref:abc' + index })) })); return; }
    if (request.url === '/api/inference/load') {
      if (failAdaptiveLoad && body.model_path==='ref:abc1') {
        response.end(JSON.stringify({status:'failed',error:'fixture weights could not load'}));
        return;
      }
      loadedModel = models.find((_, index) => body.model_path === 'ref:abc' + index) || body.model_path;
      response.end(JSON.stringify({ status:'loaded',gpu_layers:body.gpu_layers ?? -1,offloaded_layers:body.gpu_layers===0?0:20 }));
      return;
    }
    if (request.url === '/api/inference/loaded-models') { response.end(JSON.stringify({ data: loadedModel ? [{ id: loadedModel, loaded: true }] : [] })); return; }
    if (request.url === '/models/unload') { loadedModel = null; response.end(JSON.stringify({ success: true })); return; }
    if (request.url === '/v1/embeddings') { response.end(JSON.stringify({ data: body.input.map((_, index) => ({ index, embedding: [1, 0, 0] })) })); return; }
    if (request.url === '/v1/chat/completions') {
      response.setHeader('Content-Type', 'text/event-stream');
      response.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: 'Unsloth fixture reply.' }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n'); return;
    }
    response.statusCode = 404; response.end('{}'); return;
  }
  response.end(JSON.stringify(request.url === '/api/tags' ? { models: ['gemma4:12b', 'gemma4:e4b-it-q4_K_M', 'embeddinggemma'].map(name => ({ name })) }
    : request.url === '/api/ps' ? { models: [] } : request.url === '/api/version' ? { version: '0.40.21' }
      : request.url === '/api/embed' ? { embeddings: [[1, 0, 0]] } : { done: true }));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const host = 'http://127.0.0.1:' + server.address().port;
const initial = migrateWorkspace();
initial.settings = normalizeSettings({ ollamaUrl: host, unslothUrl: host, ollamaAutoStart: false, pcAssistantEnabled: false,
  setupDone: true, artifactsFolder: join(profile, 'files'), cpuAdvisor: false });
await writeFile(join(profile, 'workspace-v2.json'), JSON.stringify(initial));
const state = async () => JSON.parse(await readFile(join(profile, 'workspace-v2.json'), 'utf8'));
async function open() {
  instance = await electron.launch({
    ...(process.env.NEBULA_UNSLOTH_CHECK_EXE ? { executablePath: process.env.NEBULA_UNSLOTH_CHECK_EXE, args: [] }
      : { args: [fileURLToPath(new URL('./desktop.mjs', import.meta.url))] }),
    env: { ...process.env, GEMMA_HARNESS_USER_DATA: profile, OLLAMA_HOST: host, NEBULA_APPS_ONLY: '1' }
  });
  const page = await instance.firstWindow();
  activePage = page;
  page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Backend', exact: true }).click();
  return page;
}
// Models live in the Dashboard now; Settings keeps Backend. Reopen Settings when the Models link closed it.
async function settingsPane(page, name) {
  if (!await page.locator('#settings-dialog').evaluate(dialog => dialog.open)) await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name, exact: true }).click();
}
async function apply(page) {
  await page.locator('#settings-status, #setup-models-note').evaluateAll(elements => { for (const element of elements) element.textContent = ''; });
  await page.getByRole('button', { name: 'Apply model settings', exact: true }).click();
  await page.locator(':is(#settings-status, #setup-models-note):visible', { hasText: 'Applied' }).waitFor();
}
try {
  let page = await open();
  assert.equal(await page.locator('#open-assistant').count(),1);
  const assistantBox=await page.locator('#open-assistant').boundingBox(), newChatBox=await page.locator('#new-chat').boundingBox();
  assert.ok(assistantBox.y+assistantBox.height<=newChatBox.y, 'assistant appears above New chat');
  assert.equal(await page.locator('#open-assistant').evaluate(el=>el.parentElement.className),'sidebar-heading');
  assert.equal(await page.locator('#app-drawer #open-assistant').count(),0);
  await page.getByLabel('Run chat with').selectOption('unsloth');
  await page.locator('#unsloth-settings > summary').click();
  await page.getByLabel('API key', {exact:true}).fill('wrong');
  await page.getByRole('button',{name:'Check connection',exact:true}).click();
  await page.locator('#unsloth-status',{hasText:'API key refused'}).waitFor();
  await page.getByLabel('API key', {exact:true}).fill(key);
  await page.getByRole('button',{name:'Check connection',exact:true}).click();
  await page.locator('#unsloth-status',{hasText:/Connected.*3 models/}).waitFor();
  await page.screenshot({path:join(evidence,'backend.png')});
  await page.getByRole('button',{name:'Models',exact:true}).click();
  assert.equal(await page.locator('#setting-backend').isVisible(),false);
  await page.locator('#setup-model-rows tr[data-installed="true"]').first().waitFor();
  assert.equal(await page.locator('#setup-cpu-model-rows tr[data-installed="true"]').count(),1);
  await page.getByLabel('Smart: '+models[0],{exact:true}).check();
  await page.getByLabel('Fast: '+models[1],{exact:true}).check();
  await page.getByLabel('Quality: '+models[2],{exact:true}).check();
  await page.getByLabel('CPU assistant: '+models[2],{exact:true}).check();
  assert.equal(await page.locator('#setting-cpu-model').inputValue(),models[2]);
  assert.equal(await page.locator('#setting-unsloth-assistant').inputValue(),models[2]);
  await apply(page);
  assert.equal((await state()).settings.unslothModel,models[0]);
  assert.equal((await state()).settings.unslothAssistantModel,models[2]);
  assert.equal((await readFile(join(profile,'workspace-v2.json'),'utf8')).includes(key),false);
  await page.locator('#dash-models').evaluate(el=>el.scrollIntoView());
  await page.screenshot({path:join(evidence,'settings-wide.png')});
  await instance.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(930,900));
  await page.screenshot({path:join(evidence,'settings-narrow.png')});
  await settingsPane(page,'Backend');
  assert.equal(await page.locator('#settings-dialog #setup-model-rows').count(),0);
  assert.equal(await page.locator('#settings-dialog #setup-images').count(),0);
  await page.getByLabel('Run chat with').selectOption('ollama');
  await page.getByRole('button',{name:'Models',exact:true}).click();
  await page.locator('#model-options-status',{hasText:'3 models available'}).waitFor();
  assert.equal(await page.locator('#setting-model option[value="gemma4:e4b-it-q4_K_M"]').count(),1);
  await settingsPane(page,'Backend');
  await page.getByLabel('Run chat with').selectOption('unsloth');
  await page.getByRole('button',{name:'Models',exact:true}).click();await apply(page);
  await instance.close();instance=null;
  page=await open();assert.equal(await page.getByLabel('Run chat with').inputValue(),'unsloth');
  await page.locator('#unsloth-settings > summary').click();
  assert.match(await page.getByLabel('API key',{exact:true}).getAttribute('placeholder'),/Saved securely/);
  await page.evaluate(()=>document.querySelector('#settings-dialog').close());
  await page.locator('#prompt').fill('Reply briefly.');await page.getByRole('button',{name:'Send',exact:true}).click();
  await page.getByText('Unsloth fixture reply.',{exact:true}).first().waitFor({timeout:45000});
  assert.ok(requests.some(r=>r.path==='/v1/chat/completions'&&r.body.model===models[0]));
  failAdaptiveLoad=true;
  const fallback=await page.evaluate(()=>window.workspace.ask('hello',false,false,[],{adaptive:true}));
  assert.equal(fallback.telemetry.outcome,'answered');
  assert.equal(fallback.telemetry.profile,'smart');
  assert.deepEqual(fallback.telemetry.fallbackFrom,{model:models[1],profile:'fast'});
  assert.equal((await state()).settings.unslothFastModel,models[1]);
  assert.deepEqual(errors,[]);
  console.log('PASS: Backend/Models separation, shared Gemma/Qwen tables, role synchronization, both dropdowns, secure restart, sidebar assistant and chat.');
} catch (error) {
  console.error('Fixture requests:', requests.map(entry => ({ path: entry.path, model: entry.body?.model })));
  console.error('Renderer errors:', errors);
  console.error('Page:', await activePage?.locator('body').innerText().then(text => text.slice(-7000), () => 'unavailable'));
  await activePage?.screenshot({ path: join(evidence, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await instance?.close();
  await new Promise(resolve => server.close(resolve));
  await rm(profile, { recursive: true, force: true });
}
