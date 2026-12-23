import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { comfyArgs, comfyFromFolder, findComfy } from './comfy-launcher.mjs';
import { desktopModelsDir, download, imageModels, installComfy, installImageModel, installOllama, missingImageFiles } from './program-installs.mjs';

async function tempFolder(t) {
  const folder = await mkdtemp(join(tmpdir(), 'gemma-installs-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  return folder;
}
const touch = async file => { await mkdir(join(file, '..'), { recursive: true }); await writeFile(file, ''); };

test('finds a portable, a manual and an app-installed ComfyUI', async t => {
  const root = await tempFolder(t);
  const portable = join(root, 'portable');
  await touch(join(portable, 'python_embeded', 'python.exe'));
  await touch(join(portable, 'ComfyUI', 'main.py'));
  const found = await comfyFromFolder(portable);
  assert.equal(found.kind, 'portable');
  assert.equal(found.modelsDir, join(portable, 'ComfyUI', 'models'));
  assert.deepEqual((await comfyFromFolder(join(portable, 'ComfyUI'))).cwd, portable, 'the inner ComfyUI folder works too');
  assert.ok(comfyArgs(found, 8190).includes('--windows-standalone-build'));
  const manual = join(root, 'manual');
  await touch(join(manual, 'main.py'));
  await touch(join(manual, 'venv', 'Scripts', 'python.exe'));
  assert.equal((await comfyFromFolder(manual)).kind, 'manual');
  assert.equal(await comfyFromFolder(join(root, 'nothing')), null);
  const runtimeDir = join(root, 'runtime');
  await touch(join(runtimeDir, 'ComfyUI_windows_portable', 'python_embeded', 'python.exe'));
  await touch(join(runtimeDir, 'ComfyUI_windows_portable', 'ComfyUI', 'main.py'));
  assert.equal((await findComfy({ chosen: manual, runtimeDir, appData: root })).kind, 'manual', 'the chosen folder wins');
  assert.equal((await findComfy({ runtimeDir, appData: root })).cwd, join(runtimeDir, 'ComfyUI_windows_portable'));
  assert.equal(await findComfy({ appData: join(root, 'none') }), null);
});

test('reads the models folder from a ComfyUI Desktop model-paths file', async t => {
  const root = await tempFolder(t);
  const file = join(root, 'paths.yaml');
  await writeFile(file, "# generated\ncomfy.desktop_0:\n  base_path: 'C:\\Users\\x\\ComfyUI-Shared\\models'\n  is_default: true\n");
  assert.equal(await desktopModelsDir(file), 'C:\\Users\\x\\ComfyUI-Shared\\models');
  assert.equal(await desktopModelsDir(join(root, 'missing.yaml')), null);
});

test('installs Ollama with the AMD libraries on an AMD card, and ComfyUI for the card maker', async t => {
  const root = await tempFolder(t);
  const calls = [];
  const deps = {
    latest: async (repo, pattern) => { calls.push(['latest', repo, String(pattern)]); return { name: String(pattern).match(/\^(.+?)\\\./)[1].replace(/\\/g, '') + '.pkg', url: 'https://x/' + repo, size: 10 }; },
    fetchFile: async (url, file, options) => { calls.push(['download', file]); options.onProgress({ completed: 10, total: 10 }); },
    unpack: async (archive, dir) => { calls.push(['unpack', dir]); await touch(join(dir, 'ComfyUI_windows_portable', 'ComfyUI', 'main.py')); },
    remove: async () => {}
  };
  const steps = [];
  const exe = await installOllama({ runtimeDir: root, vendor: 'amd', deps, onProgress: info => steps.push(info.step) });
  assert.equal(exe, join(root, 'ollama', 'ollama.exe'));
  assert.equal(calls.filter(call => call[0] === 'latest').length, 2, 'main build and ROCm');
  assert.ok(steps.includes('download') && steps.includes('unpack'));
  calls.length = 0;
  await installOllama({ runtimeDir: root, vendor: 'nvidia', deps });
  assert.equal(calls.filter(call => call[0] === 'latest').length, 1);
  calls.length = 0;
  const comfy = await installComfy({ runtimeDir: root, vendor: 'amd', deps: { ...deps, has: async () => true } });
  assert.equal(comfy, join(root, 'ComfyUI_windows_portable'));
  assert.match(calls[0][2], /portable_amd/);
  await assert.rejects(installComfy({ runtimeDir: root, vendor: 'intel', deps: { ...deps, has: async () => false } }), /main\.py is missing/);
});

test('image models download only the files that are missing, and a shared file once', async t => {
  const root = await tempFolder(t);
  const [zImage, klein] = imageModels;
  await touch(join(root, 'vae', 'ae.safetensors'));
  assert.deepEqual((await missingImageFiles(root, zImage)).map(file => file.name), ['z_image_turbo_bf16.safetensors', 'qwen_3_4b.safetensors']);
  const fetched = [];
  const deps = { fetchFile: async (url, file) => { fetched.push(file); await touch(file); } };
  await installImageModel({ modelsDir: root, model: zImage, deps });
  await installImageModel({ modelsDir: root, model: klein, deps });
  assert.deepEqual(fetched.map(file => file.slice(root.length + 1)).sort(), [
    join('diffusion_models', 'flux-2-klein-4b-fp8.safetensors'), join('diffusion_models', 'z_image_turbo_bf16.safetensors'),
    join('text_encoders', 'qwen_3_4b.safetensors'), join('vae', 'flux2-vae.safetensors')
  ].sort(), 'qwen_3_4b is shared by both models');
  for (const model of imageModels) for (const file of model.files) assert.match(file.url, /^https:\/\/huggingface\.co\/(Comfy-Org|black-forest-labs)\//);
});

test('downloads resume from a partial file', async t => {
  const root = await tempFolder(t);
  const file = join(root, 'big.bin');
  await writeFile(file + '.part', 'hello ');
  let asked = '';
  const fetchImpl = async (url, init) => {
    asked = init.headers.range;
    return new Response('world', { status: 206, headers: { 'content-length': '5' } });
  };
  const progress = [];
  await download('https://example.test/big.bin', file, { fetchImpl, onProgress: info => progress.push(info) });
  assert.equal(asked, 'bytes=6-');
  assert.equal(await readFile(file, 'utf8'), 'hello world');
  assert.deepEqual(progress.at(-1), { completed: 11, total: 11 });
  const short = async () => new Response('abc', { status: 200, headers: { 'content-length': '10' } });
  await assert.rejects(download('https://example.test/x', join(root, 'x.bin'), { fetchImpl: short }), /stopped early/);
});
