// "Install it for me": downloads Ollama and ComfyUI from their official GitHub releases, and the image models
// from their official Hugging Face pages, into the app's own runtime folder. Nothing is installed system-wide,
// so removing the app's data folder removes them. Downloads resume after an interruption, and archives are
// unpacked with Windows' own tar (libarchive), which reads both .zip and .7z.
import { execFile } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { access, mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const exists = file => access(file).then(() => true, () => false);

/**
 * The image models the built-in workflows use, and where each file comes from. Z-Image Turbo draws pictures
 * from a text brief; FLUX.2 Klein 4B is used when the user attaches reference images.
 */
export const imageModels = Object.freeze([
  { id: 'z-image', label: 'Z-Image Turbo', purpose: 'draws pictures from a description', files: [
    { folder: 'diffusion_models', name: 'z_image_turbo_bf16.safetensors', size: 12.31e9, url: 'https://huggingface.co/Comfy-Org/Z-Image-Turbo/resolve/main/split_files/diffusion_models/z_image_turbo_bf16.safetensors' },
    { folder: 'text_encoders', name: 'qwen_3_4b.safetensors', size: 8.04e9, url: 'https://huggingface.co/Comfy-Org/Z-Image-Turbo/resolve/main/split_files/text_encoders/qwen_3_4b.safetensors' },
    { folder: 'vae', name: 'ae.safetensors', size: 0.34e9, url: 'https://huggingface.co/Comfy-Org/Z-Image-Turbo/resolve/main/split_files/vae/ae.safetensors' }
  ] },
  { id: 'klein', label: 'FLUX.2 Klein 4B', purpose: 'uses images you attach as real references', files: [
    { folder: 'diffusion_models', name: 'flux-2-klein-4b-fp8.safetensors', size: 4.07e9, url: 'https://huggingface.co/black-forest-labs/FLUX.2-klein-4b-fp8/resolve/main/flux-2-klein-4b-fp8.safetensors' },
    { folder: 'text_encoders', name: 'qwen_3_4b.safetensors', size: 8.04e9, url: 'https://huggingface.co/Comfy-Org/Flux-2-Klein-4B/resolve/main/split_files/text_encoders/qwen_3_4b.safetensors' },
    { folder: 'vae', name: 'flux2-vae.safetensors', size: 0.34e9, url: 'https://huggingface.co/Comfy-Org/Flux-2-Klein-4B/resolve/main/split_files/vae/flux2-vae.safetensors' }
  ] },
  // 3D: the files ComfyUI's "Pixal3D & TRELLIS.2: Image to Model" and "Pixal3D: Multi Views to 3D" templates load.
  { id: '3d-image', label: 'Pixal3D + TRELLIS.2 (3D)', purpose: 'turns one picture into a textured 3D model (.glb)', files: [
    { folder: 'diffusion_models', name: 'pixal3d_int8_convrot.safetensors', size: 5.58e9, url: 'https://huggingface.co/Comfy-Org/Pixal3D/resolve/main/diffusion_models/pixal3d_int8_convrot.safetensors' },
    { folder: 'diffusion_models', name: 'trellis_2_int8_convrot.safetensors', size: 5.25e9, url: 'https://huggingface.co/Comfy-Org/TRELLIS.2/resolve/main/diffusion_models/trellis_2_int8_convrot.safetensors' },
    { folder: 'vae', name: 'trellis_2_shape_vae_bf16.safetensors', size: 1.1e9, url: 'https://huggingface.co/Comfy-Org/Pixal3D/resolve/main/vae/trellis_2_shape_vae_bf16.safetensors' },
    { folder: 'vae', name: 'trellis_2_texture_vae_bf16.safetensors', size: 0.95e9, url: 'https://huggingface.co/Comfy-Org/Pixal3D/resolve/main/vae/trellis_2_texture_vae_bf16.safetensors' },
    { folder: 'clip_vision', name: 'dino_v3_L_naf_fp32.safetensors', size: 1.22e9, url: 'https://huggingface.co/Comfy-Org/Pixal3D/resolve/main/clip_vision/dino_v3_L_naf_fp32.safetensors' },
    { folder: 'background_removal', name: 'birefnet.safetensors', size: 0.44e9, url: 'https://huggingface.co/Comfy-Org/BiRefNet/resolve/main/background_removal/birefnet.safetensors' },
    { folder: 'geometry_estimation', name: 'moge_2_vitl_normal_fp16.safetensors', size: 0.66e9, url: 'https://huggingface.co/Comfy-Org/MoGe/resolve/main/geometry_estimation/moge_2_vitl_normal_fp16.safetensors' }
  ] },
  { id: '3d-multiview', label: 'Pixal3D multi-view (3D)', purpose: 'builds a 3D model from front, side and back pictures', files: [
    { folder: 'diffusion_models', name: 'pixal3d_multiview_int8_convrot.safetensors', size: 5.58e9, url: 'https://huggingface.co/Comfy-Org/Pixal3D/resolve/main/diffusion_models/pixal3d_multiview_int8_convrot.safetensors' },
    { folder: 'vae', name: 'trellis_2_shape_vae_bf16.safetensors', size: 1.1e9, url: 'https://huggingface.co/Comfy-Org/Pixal3D/resolve/main/vae/trellis_2_shape_vae_bf16.safetensors' },
    { folder: 'vae', name: 'trellis_2_texture_vae_bf16.safetensors', size: 0.95e9, url: 'https://huggingface.co/Comfy-Org/Pixal3D/resolve/main/vae/trellis_2_texture_vae_bf16.safetensors' },
    { folder: 'clip_vision', name: 'dino_v3_L_naf_fp32.safetensors', size: 1.22e9, url: 'https://huggingface.co/Comfy-Org/Pixal3D/resolve/main/clip_vision/dino_v3_L_naf_fp32.safetensors' },
    { folder: 'background_removal', name: 'birefnet.safetensors', size: 0.44e9, url: 'https://huggingface.co/Comfy-Org/BiRefNet/resolve/main/background_removal/birefnet.safetensors' },
    { folder: 'geometry_estimation', name: 'moge_2_vitl_normal_fp16.safetensors', size: 0.66e9, url: 'https://huggingface.co/Comfy-Org/MoGe/resolve/main/geometry_estimation/moge_2_vitl_normal_fp16.safetensors' }
  ] }
].map(model => Object.freeze({ ...model, files: Object.freeze(model.files.map(file => Object.freeze(file))) })));

/** The files of an image model that are not in modelsDir yet (a file shared by two models counts once). */
export async function missingImageFiles(modelsDir, model, { has = exists } = {}) {
  const missing = [];
  for (const file of model.files) if (!(await has(join(modelsDir, file.folder, file.name)))) missing.push(file);
  return missing;
}

/** The newest release asset of a GitHub repository whose name matches `pattern`: { name, url, size }. */
export async function latestAsset(repo, pattern, { fetchImpl = fetch } = {}) {
  const response = await fetchImpl('https://api.github.com/repos/' + repo + '/releases/latest', {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'gemma-harness' }, signal: AbortSignal.timeout(20000)
  });
  if (!response.ok) throw new Error('Could not reach GitHub to find the latest ' + repo + ' release (HTTP ' + response.status + ').');
  const release = await response.json();
  const asset = (release.assets ?? []).find(item => pattern.test(item.name));
  if (!asset) throw new Error('The latest ' + repo + ' release (' + release.tag_name + ') has no download matching ' + pattern + '.');
  return { name: asset.name, url: asset.browser_download_url, size: asset.size, version: release.tag_name };
}

/**
 * Download url to file, resuming a partial download (file + '.part') when the server supports it.
 * onProgress({ completed, total }) is called as bytes arrive.
 */
export async function download(url, file, { onProgress, signal, fetchImpl = fetch, size = 0 } = {}) {
  const part = file + '.part';
  let have = (await stat(part).catch(() => null))?.size ?? 0;
  const response = await fetchImpl(url, { headers: have ? { range: 'bytes=' + have + '-' } : {}, redirect: 'follow', signal });
  if (response.status === 416) { await rename(part, file); return file; }
  if (!response.ok || !response.body) throw new Error('Download failed (HTTP ' + response.status + '): ' + url);
  if (response.status !== 206) have = 0;
  const length = Number(response.headers.get('content-length')) || 0;
  const total = length ? have + length : size;
  let completed = have;
  let last = 0;
  const count = new Transform({
    transform(chunk, encoding, done) {
      completed += chunk.length;
      const now = Date.now();
      if (now - last > 250) { last = now; onProgress?.({ completed, total }); }
      done(null, chunk);
    }
  });
  await mkdir(join(file, '..'), { recursive: true });
  await pipeline(Readable.fromWeb(response.body), count, createWriteStream(part, { flags: have ? 'a' : 'w' }), { signal });
  if (total && completed !== total) throw new Error('The download stopped early (' + completed + ' of ' + total + ' bytes). Try again to resume it.');
  onProgress?.({ completed, total: total || completed });
  await rename(part, file);
  return file;
}

/** Unpack a .zip or .7z with Windows' built-in tar (bsdtar), never a different tar found on PATH. */
export function extract(archive, dir, { run = execFile, system = process.env.SystemRoot || 'C:\\Windows' } = {}) {
  const tar = join(system, 'System32', 'tar.exe');
  return mkdir(dir, { recursive: true }).then(() => new Promise((resolve, reject) => {
    run(tar, ['-xf', archive, '-C', dir], { windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) =>
      error ? reject(new Error('Could not unpack ' + archive + ': ' + (String(stderr).trim() || error.message))) : resolve());
  }));
}

/**
 * Install Ollama into runtimeDir/ollama: the Windows build, plus AMD's ROCm libraries on an AMD graphics card.
 * onProgress({ step: 'download' | 'unpack', name, completed, total }). Resolves with the path of ollama.exe.
 */
export async function installOllama({ runtimeDir, vendor = 'other', onProgress, signal, deps = {} }) {
  const { latest = latestAsset, fetchFile = download, unpack = extract, remove = rm } = deps;
  const wanted = [/^ollama-windows-amd64\.zip$/];
  if (vendor === 'amd') wanted.push(/^ollama-windows-amd64-rocm\.zip$/);
  const assets = [];
  for (const pattern of wanted) assets.push(await latest('ollama/ollama', pattern));
  const target = join(runtimeDir, 'ollama');
  const downloads = join(runtimeDir, 'downloads');
  await remove(target, { recursive: true, force: true });
  for (const asset of assets) {
    signal?.throwIfAborted();
    const archive = join(downloads, asset.name);
    await fetchFile(asset.url, archive, { signal, size: asset.size, onProgress: info => onProgress?.({ step: 'download', name: asset.name, ...info }) });
    onProgress?.({ step: 'unpack', name: asset.name, completed: 0, total: 0 });
    await unpack(archive, target);
    await remove(archive, { force: true });
  }
  return join(target, 'ollama.exe');
}

/**
 * Install ComfyUI's official portable build for the graphics card's maker into runtimeDir. Resolves with the
 * folder that holds python_embeded and ComfyUI.
 */
export async function installComfy({ runtimeDir, vendor = 'nvidia', onProgress, signal, deps = {} }) {
  const { latest = latestAsset, fetchFile = download, unpack = extract, remove = rm, has = exists } = deps;
  const flavour = vendor === 'amd' ? 'amd' : vendor === 'intel' ? 'intel' : 'nvidia';
  const asset = await latest('comfyanonymous/ComfyUI', new RegExp('^ComfyUI_windows_portable_' + flavour + '\\.7z$'));
  const archive = join(runtimeDir, 'downloads', asset.name);
  await fetchFile(asset.url, archive, { signal, size: asset.size, onProgress: info => onProgress?.({ step: 'download', name: asset.name, ...info }) });
  onProgress?.({ step: 'unpack', name: asset.name, completed: 0, total: 0 });
  const root = join(runtimeDir, 'ComfyUI_windows_portable');
  await remove(root, { recursive: true, force: true });
  await unpack(archive, runtimeDir);
  if (!(await has(join(root, 'ComfyUI', 'main.py')))) throw new Error('The ComfyUI download unpacked, but ComfyUI_windows_portable\\ComfyUI\\main.py is missing.');
  await remove(archive, { force: true });
  return root;
}

/** Download the missing files of an image model into modelsDir/<folder>/. */
export async function installImageModel({ modelsDir, model, onProgress, signal, deps = {} }) {
  const { fetchFile = download, has = exists } = deps;
  for (const file of await missingImageFiles(modelsDir, model, { has })) {
    signal?.throwIfAborted();
    await fetchFile(file.url, join(modelsDir, file.folder, file.name), { signal, size: file.size,
      onProgress: info => onProgress?.({ step: 'download', name: file.name, ...info }) });
  }
}

/** The models folder named as the default in a ComfyUI Desktop model-paths file, or null. */
export async function desktopModelsDir(modelPathsFile) {
  if (!modelPathsFile) return null;
  const text = await readFile(modelPathsFile, 'utf8').catch(() => '');
  const match = /^\s*base_path:\s*'?([^'\r\n]+)'?\s*$/m.exec(text);
  return match ? match[1].trim() : null;
}
