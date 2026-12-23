// Layer tools for the local agent: split a photo into transparent object layers plus a clean background, edit one
// layer, and put layers back together. Objects are found by name with Grounding DINO + SAM 2.1 in a separate CPU
// runtime (image-layers.py); hidden areas and the background are painted by FLUX.2 Klein in ComfyUI. Originals are
// never changed: every result is a new file in the chat's image folder.
import { randomUUID } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join, resolve, sep } from 'node:path';
import { backgroundProcess } from './background-runtime.mjs';
import { ComfyClient, kleinModels, kleinReferenceWorkflow } from './comfy.mjs';
import { imageSourceReader } from './image-transparency.mjs';

const exists = path => access(path).then(() => true, () => false);
const runtimeVersion = 'layers-1';
// Verified together: CPU torch keeps the GPU for Gemma and ComfyUI.
const torchPackages = ['torch==2.15.0', 'torchvision==0.29.2'];
const packages = ['transformers==5.27.0', 'huggingface_hub==2.6.0', 'tokenizers==0.23.3', 'safetensors==0.8.0', 'pillow==13.0.0', 'numpy==2.5.5'];
const MAX_OBJECTS = 8;

/** The separate Python runtime for masks and pixel work. One job at a time. */
export class LayerRuntime {
  constructor({ folder, python = async () => 'python', run = backgroundProcess, onStatus = () => {} }) {
    Object.assign(this, { folder, findPython: python, run, onStatus });
    this.preparing = null;
    this.queue = Promise.resolve();
  }

  prepare(signal, onStatus = this.onStatus) {
    this.preparing ??= this.install(signal, onStatus).catch(error => { this.preparing = null; throw error; });
    return this.preparing;
  }

  async install(signal, onStatus) {
    await mkdir(this.folder, { recursive: true });
    const venv = join(this.folder, 'venv');
    const python = join(venv, ...(process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python']));
    const ready = join(this.folder, 'ready-' + runtimeVersion);
    if (!(await exists(python))) {
      onStatus('Preparing the separate image-layer runtime…');
      await this.run(await this.findPython(), ['-m', 'venv', venv], { signal });
    }
    if (!(await exists(ready))) {
      onStatus('Installing object finding for image layers (CPU, first use only, about 1 GB)…');
      const pip = ['-m', 'pip', 'install', '--disable-pip-version-check', '--only-binary=:all:'];
      await this.run(python, [...pip, ...torchPackages, '--index-url', 'https://download.pytorch.org/whl/cpu'], { signal, timeout: 1200000 });
      await this.run(python, [...pip, ...packages], { signal, timeout: 900000 });
      await this.run(python, ['-c', 'import torch, torchvision, transformers, PIL, numpy; from transformers import Sam2Model, GroundingDinoForObjectDetection'], { signal, timeout: 300000 });
      await writeFile(ready, runtimeVersion);
    }
    // Python cannot run files inside an Electron asar; copy the bundled worker out.
    const script = join(this.folder, 'image-layers.py');
    await writeFile(script, await readFile(new URL('./image-layers.py', import.meta.url)));
    return { python, script };
  }

  /** Runs one worker action. `files` are written into a private job folder first; paths in `job` may use them. */
  job(job, { signal, onStatus = this.onStatus } = {}) {
    const next = this.queue.then(() => this.runJob(job, { signal, onStatus }));
    this.queue = next.catch(() => {});
    return next;
  }

  async runJob(job, { signal, onStatus }) {
    const { python, script } = await this.prepare(signal, onStatus);
    signal?.throwIfAborted();
    const work = await mkdtemp(join(this.folder, 'job-'));
    try {
      const file = join(work, 'job.json');
      await writeFile(file, JSON.stringify(job));
      let text;
      try {
        text = await this.run(python, [script, file], { signal, timeout: 1800000, env: {
          HF_HOME: join(this.folder, 'models'), HF_HUB_DISABLE_TELEMETRY: '1', HF_HUB_DISABLE_PROGRESS_BARS: '1',
          TRANSFORMERS_VERBOSITY: 'error', TOKENIZERS_PARALLELISM: 'false' } });
      } catch (error) {
        let failure; try { failure = JSON.parse(error.stdout || ''); } catch {}
        throw new Error(failure?.error || error.message);
      }
      let data;
      try { data = JSON.parse(text.split('\n').filter(Boolean).at(-1)); } catch { throw new Error('The image-layer worker returned an invalid result.'); }
      if (!data.ok) throw new Error(data.error || 'The image-layer worker failed.');
      return data;
    } finally { await rm(work, { recursive: true, force: true }); }
  }
}

/** ComfyUI jobs for one tool call: Gemma steps aside once, Klein stays loaded between passes, then GPU is freed. */
async function withKlein({ settings, freeGpu, ensureComfy, onFinished, onProgress, client, signal,
  releaseComfy = (comfy, options) => comfy.free(options) }, work) {
  const current = settings();
  const comfy = client ?? new ComfyClient(current.comfyUrl);
  try {
    const health = ensureComfy ? await ensureComfy(comfy) : await comfy.status(signal);
    if (!health.ok) throw new Error(health.error + ' Tell the user to start ComfyUI Desktop; do not retry until they have.');
    if (!await comfy.hasModels(kleinModels, signal)) throw new Error('This needs FLUX.2 Klein 4B in ComfyUI (' + Object.values(kleinModels).join(', ') + '). Ask the user to install it.');
    if (current.freeGpuForImages) await freeGpu?.();
    const paint = async ({ reference, prompt, width, height, seed }) => {
      const name = await comfy.uploadImage(reference, 'layers-' + Date.now() + '-' + randomUUID().slice(0, 8) + '.png', { signal });
      const workflow = kleinReferenceWorkflow({ prompt, width, height, seed, steps: 4, images: [name], prefix: 'gemma-layers' });
      onProgress?.({ stage: 'starting', prompt });
      return (await comfy.generate(workflow, { signal, onProgress })).image;
    };
    try { return await work(paint); } finally { if (current.freeGpuForImages) await releaseComfy(comfy, { waitForIdle: Boolean(signal?.aborted) }); }
  } finally { await onFinished?.({ aborted: Boolean(signal?.aborted) }); }
}

const listNames = names => names.length === 1 ? 'the ' + names[0] : names.slice(0, -1).map(n => 'the ' + n).join(', ') + ' and the ' + names.at(-1);
export const removalPrompt = names => 'Edit image 1: remove ' + listNames(names) + ' completely, including ' + (names.length === 1 ? 'its' : 'their') +
  ' shadows and reflections. Seamlessly fill the blurred/erased areas where ' + (names.length === 1 ? 'it was' : 'they were') + ' with natural background detail matching the surrounding scene, textures and lighting. Do not add any characters, people, animals or objects into those areas. Keep everything else in image 1 exactly the same: same camera, framing, composition, lighting and colors.';

const safeName = /^[\w][\w.-]{0,119}$/;
const setName = /^layers-[a-f0-9]{8}$/;
const checkHex = color => { if (!/^#[0-9a-fA-F]{6}$/.test(String(color))) throw new Error('Colours must be #RRGGBB hex codes, like #046A38.'); return color; };

export const layerToolDefinitions = {
  split: { type: 'function', function: {
    name: 'image_layers_split',
    description: 'Split a photo into separate transparent layers, one per named object, plus a background with those objects removed. ' +
      'Objects are found by name (Grounding DINO + SAM 2.1, local CPU); each layer keeps its exact original pixels and position. ' +
      'The background is repainted by FLUX.2 Klein so the objects and their shadows are gone. Parts of an object hidden behind ' +
      'another listed object are completed so it can be moved. Saves a layer set (PNG layers + manifest.json) in the chat image ' +
      'folder and opens it in Photoshoot as one layered design when installed. Then use image_layers_edit, photo_* tools or ' +
      'image_layers_composite. Slow: about 1-2 minutes per repainting pass; the first use installs a runtime and downloads about 2 GB.',
    parameters: { type: 'object', properties: {
      source: { type: 'string', minLength: 1, maxLength: 500, description: '"attachment:1" (or another attached image), "latest" saved image, its exact saved PNG name, or "workspace:relative/path.png". Default: first attachment, else latest.' },
      objects: { type: 'array', minItems: 1, maxItems: MAX_OBJECTS, description: 'Objects to separate, each its own layer.', items: { type: 'object', properties: {
        name: { type: 'string', minLength: 1, maxLength: 80, description: 'Short noun phrase for the object as it looks, e.g. "green sofa", "cat", "text banner".' },
        box: { type: 'array', minItems: 4, maxItems: 4, items: { type: 'number' }, description: 'Optional [left, top, right, bottom] in image pixels when the name alone is ambiguous.' }
      }, required: ['name'], additionalProperties: false } },
      background: { type: 'string', enum: ['blend', 'generated', 'none'], description: 'blend (default): keeps original pixels outside the removed objects 100% intact and blends Klein\'s color-matched fill over the removed objects and their shadows. generated: Klein repaints the whole frame. none: no background layer.' },
      complete_hidden: { type: 'boolean', description: 'Complete objects partly hidden behind another listed object (default true; one extra repaint each, up to 3).' },
      open_in_photoshoot: { type: 'boolean', description: 'Open the set in Photoshoot as a layered design (default true).' }
    }, required: ['objects'], additionalProperties: false }
  } },
  edit: { type: 'function', function: {
    name: 'image_layers_edit',
    description: 'Change one layer of a layer set and save it as a new version (the layer\'s shape and transparency are kept exactly). ' +
      'recolor: exact hex colour, keeping the object\'s shading (no AI, instant); it colours the whole layer, so split out a part ("sofa cushions") to colour only that part. restyle: FLUX.2 Klein redraws the object from a description ' +
      '(material, texture, pattern, details), then the original shape is applied. The manifest points to the new version; older versions stay.',
    parameters: { type: 'object', properties: {
      set: { type: 'string', pattern: '^layers-[a-f0-9]{8}$', description: 'Layer set name from image_layers_split.' },
      layer: { type: 'string', minLength: 1, maxLength: 120, description: 'Layer label or file name from the manifest.' },
      mode: { type: 'string', enum: ['recolor', 'restyle'] },
      color: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$', description: 'recolor: the colour, #RRGGBB.' },
      strength: { type: 'number', minimum: 0.1, maximum: 1, description: 'recolor: 1 (default) is the full colour.' },
      prompt: { type: 'string', minLength: 3, maxLength: 1500, description: 'restyle: the change, e.g. "deep emerald green velvet with gold piping". Hex codes may be included.' }
    }, required: ['set', 'layer', 'mode'], additionalProperties: false }
  } },
  composite: { type: 'function', function: {
    name: 'image_layers_composite',
    description: 'Flatten a layer set into one image, optionally moving, scaling, hiding or reordering layers first. With harmonize, ' +
      'FLUX.2 Klein then relights the result so moved or edited objects match the scene (contact shadows, light direction); both the ' +
      'plain and the harmonized image are saved and shown. Layout changes are saved in the manifest.',
    parameters: { type: 'object', properties: {
      set: { type: 'string', pattern: '^layers-[a-f0-9]{8}$' },
      changes: { type: 'array', maxItems: 16, description: 'Optional per-layer changes. Positions are the layer\'s top-left in canvas pixels.', items: { type: 'object', properties: {
        layer: { type: 'string', minLength: 1, maxLength: 120, description: 'Layer label or file, or "background".' },
        x: { type: 'number' }, y: { type: 'number' }, scale: { type: 'number', minimum: 0.05, maximum: 10 },
        opacity: { type: 'number', minimum: 0, maximum: 1 }, z: { type: 'integer', minimum: 0, maximum: 100, description: 'Stacking: higher is in front.' },
        visible: { type: 'boolean' }
      }, required: ['layer'], additionalProperties: false } },
      harmonize: { type: 'string', maxLength: 1500, description: 'Optional lighting direction, e.g. "warm late-afternoon sun from the left, soft contact shadows on the oak floor".' }
    }, required: ['set'], additionalProperties: false }
  } }
};

/**
 * The three layer tools. Dependencies: runtime (LayerRuntime), folder (chat image folder), comfy deps
 * ({settings, freeGpu, ensureComfy, onFinished, onProgress, client}), sources/attachments/workspace (image sources),
 * onGenerated(entry) to show a flat image in the chat, photoshoot (optional {open(set)}), preview(buffer).
 */
export function layerTools({ runtime, folder, comfy, sources, attachments, workspace, onGenerated, photoshoot, onStatus = () => {}, signal }) {
  const sourceImage = imageSourceReader({ folder, sources, attachments, workspace });
  const job = (data, status) => { if (status) onStatus(status); return runtime.job(data, { signal, onStatus }); };
  const setDir = name => { if (!setName.test(String(name))) throw new Error('Use the layer set name from image_layers_split, like layers-1a2b3c4d.'); return join(folder, name); };
  const readManifest = async name => {
    const dir = setDir(name);
    try { return JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')); } catch { throw new Error('No layer set ' + name + ' in this chat. Split an image first.'); }
  };
  const saveManifest = (name, manifest) => writeFile(join(setDir(name), 'manifest.json'), JSON.stringify(manifest, null, 2));
  const findLayer = (manifest, key) => {
    const wanted = String(key).toLowerCase();
    const layer = manifest.layers.find(l => l.label.toLowerCase() === wanted || l.file.toLowerCase() === wanted || basename(l.file, '.png').toLowerCase() === wanted);
    if (!layer) throw new Error('No layer "' + key + '". Layers: ' + manifest.layers.map(l => l.label).join(', ') + '.');
    return layer;
  };
  const versionName = (dir, file, suffix) => { const stem = basename(file, '.png').replace(/-v\d+$/, ''); return stem + '-' + suffix + '.png'; };
  const publish = async (bytesFile, prompt, width, height, generator, seconds) => {
    const name = basename(bytesFile);
    await onGenerated?.({ file: bytesFile, name, prompt, width, height, generator, seconds });
  };
  const overview = async (paths, output) => { await job({ action: 'sheet', images: paths, output }); return readFile(output); };
  const seed = () => Math.floor(Math.random() * 2 ** 31);

  const split = { risk: 'read', definition: layerToolDefinitions.split, prepare: () => runtime.prepare(signal),
    run: async ({ source, objects, background = 'blend', complete_hidden: completeHidden = true, open_in_photoshoot: openIt = true } = {}) => {
      if (!Array.isArray(objects) || !objects.length || objects.length > MAX_OBJECTS) throw new Error('List 1 to ' + MAX_OBJECTS + ' objects.');
      const input = await sourceImage(source);
      const started = Date.now();
      const name = 'layers-' + randomUUID().slice(0, 8);
      const dir = join(folder, name);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'original.png'), input.bytes);
      const found = await job({ action: 'decompose', image: join(dir, 'original.png'), out_dir: dir,
        targets: objects.map(o => ({ label: String(o.name).trim(), ...(o.box ? { box: o.box } : {}) })) },
      'Finding ' + objects.map(o => o.name).join(', ') + ' (CPU; the first use downloads about 2 GB)…');
      if (!found.layers.length) {
        await rm(dir, { recursive: true, force: true });
        throw new Error('None of the objects were found: ' + found.missing.map(m => m.label + ' (' + m.reason + ')').join('; ') + ' Use other words, or give boxes.');
      }
      const layers = found.layers.map(({ mask, ...layer }) => ({ ...layer, mask, original_file: layer.file, versions: [layer.file] }));
      const reference = await readFile(join(dir, 'reference.png'));
      const erasedReference = await readFile(join(dir, 'reference-erased.png')).catch(() => reference);
      const passes = [];
      const hidden = completeHidden ? layers.filter(l => l.hidden_by.length).slice(0, 3) : [];
      if (background !== 'none' || hidden.length) {
        await withKlein({ ...comfy, signal }, async paint => {
          if (background !== 'none') {
            onStatus('Repainting the background without ' + layers.map(l => l.label).join(', ') + ' (FLUX.2 Klein)…');
            const filled = join(dir, 'filled-all.png');
            await writeFile(filled, await paint({ reference: erasedReference, prompt: removalPrompt(layers.map(l => l.label)), width: found.generator_width, height: found.generator_height, seed: seed() }));
            const plate = await job({ action: 'plate', image: join(dir, 'original.png'), hole: join(dir, 'hole.png'), filled, output: join(dir, 'background.png'), mode: background });
            passes.push({ pass: 'background', alignment: plate.alignment, scene_drift: plate.scene_drift });
          }
          for (const layer of hidden) {
            onStatus('Completing the hidden part of the ' + layer.label + ' (FLUX.2 Klein)…');
            const front = layers.filter(l => layer.hidden_by.includes(l.label));
            const filled = join(dir, 'filled-' + basename(layer.file, '.png') + '.png');
            await writeFile(filled, await paint({ reference, prompt: removalPrompt(front.map(l => l.label)), width: found.generator_width, height: found.generator_height, seed: seed() }));
            await job({ action: 'front', masks: front.map(l => join(dir, l.mask)), output: join(dir, 'front.png') });
            const file = basename(layer.file, '.png') + '-complete.png';
            const done = await job({ action: 'complete', image: join(dir, 'original.png'), mask: join(dir, layer.mask), front: join(dir, 'front.png'), filled, box: layer.box, output: join(dir, file) });
            Object.assign(layer, { file, x: done.x, y: done.y, width: done.width, height: done.height, completed: true });
            layer.versions.push(file);
            passes.push({ pass: 'complete ' + layer.label, alignment: done.alignment, added: done.added_fraction });
          }
        });
      }
      const manifest = { set: name, source: input.label, width: found.width, height: found.height, created: new Date().toISOString(),
        background: background === 'none' ? null : { file: 'background.png', mode: background, x: 0, y: 0, z: 0 },
        layers: layers.map(l => ({ ...l, opacity: 1, scale: 1, visible: true })), missing: found.missing, models: found.models };
      await saveManifest(name, manifest);
      let photoshootNote;
      if (openIt && photoshoot) {
        try { await photoshoot.open(dir, manifest); photoshootNote = 'Opened in Photoshoot as one layered design (layer names match the labels).'; }
        catch (error) { photoshootNote = 'Not opened in Photoshoot: ' + error.message; }
      }
      const seconds = Math.round((Date.now() - started) / 1000);
      const ordered = [...manifest.layers].sort((a, b) => a.z - b.z);
      return { data: { set: name, folder: dir, width: found.width, height: found.height, seconds,
        background: manifest.background ? 'background.png (' + background + ')' : 'none',
        layers: ordered.map(l => ({ label: l.label, file: l.file, x: l.x, y: l.y, width: l.width, height: l.height, z: l.z,
          hidden_by: l.hidden_by.length ? l.hidden_by : undefined, completed: l.completed || undefined, detector_score: l.detector_score, mask_score: l.mask_score })),
        missing: found.missing.length ? found.missing : undefined, passes, photoshoot: photoshootNote,
        note: 'The picture shows the background then each layer back to front, on a checkerboard where transparent. Check every cutout: if one is wrong, split again with a clearer name or a box. z is the stacking order (higher is in front).' },
      image: await (async () => {
        const sheetFile = join(folder, name + '-overview.png');
        const bytes = await overview([...(manifest.background ? ['background.png'] : []), ...ordered.map(l => l.file)].map(f => join(dir, f)), sheetFile);
        await publish(sheetFile, 'Layers of ' + input.label + ': ' + ordered.map(l => l.label).join(', '), found.width, found.height, 'Grounding DINO + SAM 2.1 layers' + (passes.length ? ' + FLUX.2 Klein' : ''), seconds);
        return bytes;
      })() };
    } };

  const edit = { risk: 'read', definition: layerToolDefinitions.edit,
    run: async ({ set, layer: key, mode, color, strength = 1, prompt } = {}) => {
      const manifest = await readManifest(set);
      const dir = setDir(set);
      const layer = findLayer(manifest, key);
      const version = layer.versions.length + 1;
      const file = versionName(dir, layer.original_file, 'v' + version);
      const output = join(dir, file);
      if (mode === 'recolor') {
        const result = await job({ action: 'recolor', layer: join(dir, layer.file), color: checkHex(color), strength, output }, 'Recolouring the ' + layer.label + '…');
        layer.history = [...(layer.history || []), { version, mode, color, strength }];
        Object.assign(layer, { file }); layer.versions.push(file);
        await saveManifest(set, manifest);
        return { data: { set, layer: layer.label, file, version, pixels_exact_color: result.pixels_exact_color,
          note: 'Shading kept; pixels as bright as the object\'s typical tone are exactly ' + color + '. Composite or open in Photoshoot to see it in the scene.' },
        image: await overview([join(dir, file)], join(dir, 'edit-preview.jpg')) };
      }
      if (mode !== 'restyle') throw new Error('mode must be recolor or restyle.');
      if (!prompt || prompt.trim().length < 3) throw new Error('Describe the change in prompt.');
      const prep = await job({ action: 'edit-prep', layer: join(dir, layer.file), output: join(dir, 'edit-reference.png') });
      const edited = join(dir, 'edit-generated.png');
      await withKlein({ ...comfy, signal }, async paint => {
        onStatus('Restyling the ' + layer.label + ' (FLUX.2 Klein)…');
        await writeFile(edited, await paint({ reference: await readFile(join(dir, 'edit-reference.png')), width: prep.generator_width, height: prep.generator_height, seed: seed(),
          prompt: 'Edit image 1: change the ' + layer.label + ': ' + prompt.trim() + '. Keep its exact shape, outline, size, pose and camera angle, and keep the plain grey background.' }));
      });
      await job({ action: 'edit-merge', layer: join(dir, layer.file), edited, crop: prep.crop, output });
      layer.history = [...(layer.history || []), { version, mode, prompt: prompt.trim() }];
      Object.assign(layer, { file }); layer.versions.push(file);
      await saveManifest(set, manifest);
      return { data: { set, layer: layer.label, file, version,
        note: 'The redrawn object was cut to the original shape. Check the picture: if detail spills past the old outline or the change is weak, restyle again with clearer words.' },
      image: await overview([join(dir, file)], join(dir, 'edit-preview.jpg')) };
    } };

  const composite = { risk: 'read', definition: layerToolDefinitions.composite,
    run: async ({ set, changes = [], harmonize } = {}) => {
      const manifest = await readManifest(set);
      const dir = setDir(set);
      for (const change of changes) {
        const target = String(change.layer).toLowerCase() === 'background' ? manifest.background : findLayer(manifest, change.layer);
        if (!target) throw new Error('This set has no background layer.');
        for (const key of ['x', 'y', 'scale', 'opacity', 'z', 'visible']) if (change[key] !== undefined) target[key] = change[key];
      }
      await saveManifest(set, manifest);
      const stack = [...(manifest.background && manifest.background.visible !== false ? [manifest.background] : []), ...manifest.layers.filter(l => l.visible !== false)]
        .map(l => ({ file: join(dir, l.file), x: l.x, y: l.y, z: l.z ?? 0, scale: l.scale ?? 1, opacity: l.opacity ?? 1 }));
      if (!stack.length) throw new Error('Every layer is hidden.');
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const flat = join(folder, set + '-' + stamp + '.png');
      const started = Date.now();
      const made = await job({ action: 'composite', layers: stack, width: manifest.width, height: manifest.height, output: flat,
        reference: harmonize ? join(dir, 'harmonize-reference.png') : undefined }, 'Flattening the layers…');
      await publish(flat, 'Layers of ' + set + ' combined', made.width, made.height, 'Layer composite', Math.round((Date.now() - started) / 1000));
      const shown = [flat];
      let harmonized;
      if (harmonize && harmonize.trim()) {
        const generated = join(dir, 'harmonize-generated.png');
        await withKlein({ ...comfy, signal }, async paint => {
          onStatus('Harmonizing light and shadows (FLUX.2 Klein)…');
          await writeFile(generated, await paint({ reference: await readFile(join(dir, 'harmonize-reference.png')), width: made.generator_width, height: made.generator_height, seed: seed(),
            prompt: 'Edit image 1: make it one natural photograph. ' + harmonize.trim() + ' Give every object consistent lighting and natural contact shadows where it touches surfaces. Keep every object, its position, size, shape, colors and the composition exactly the same.' }));
        });
        harmonized = join(folder, set + '-' + stamp + '-harmonized.png');
        await job({ action: 'fit', image: generated, width: made.width, height: made.height, output: harmonized });
        await publish(harmonized, 'Layers of ' + set + ' combined and harmonized: ' + harmonize.trim(), made.width, made.height, 'Layer composite + FLUX.2 Klein harmonize', Math.round((Date.now() - started) / 1000));
        shown.push(harmonized);
      }
      return { data: { set, saved: basename(flat), harmonized: harmonized ? basename(harmonized) : undefined, width: made.width, height: made.height,
        transparent: made.has_transparency || undefined,
        note: 'The images are shown to the user. Harmonize repaints the whole picture, so small details may differ from the layers; the plain composite is exact.' },
      image: await overview(shown, join(dir, 'composite-preview.jpg')) };
    } };

  return [split, edit, composite];
}

/**
 * Opens a layer set in Photoshoot as one design: the background (or a transparent canvas), then each layer back to
 * front at its exact position and size. agent(op, args, timeout) reaches the editor; readImage(path) -> {name, type, bytes}.
 */
export async function openLayerSet({ agent, readImage }, dir, manifest) {
  const files = layerSetFiles(dir, manifest), long = 300000;
  // An installed Photoshoot older than its agent support never answers: find out in seconds, not minutes.
  try { await agent('state', {}, 20000); }
  catch { throw new Error('Photoshoot did not answer. The installed Margin Photoshoot add-on may be older than this Nebula; update it in Settings → Add-ons. The layer files are saved and usable.'); }
  if (files.background) {
    await agent('open', { files: [await readImage(files.background)] }, long);
    await agent('editLayer', { props: { name: 'background' } });
  } else await agent('newDesign', { width: manifest.width, height: manifest.height, background: 'transparent', name: manifest.set });
  await agent('tab', { action: 'rename', name: manifest.set });
  for (const layer of files.layers) {
    await agent('open', { files: [await readImage(layer.path)], asLayer: true }, long);
    await agent('editLayer', { props: { name: layer.label, x: layer.x, y: layer.y, width: layer.width, height: layer.height } });
  }
}

/** Paths inside a layer set folder, for opening in Photoshoot (the caller reads them). */
export function layerSetFiles(dir, manifest) {
  const inside = file => { const path = resolve(dir, file); if (!path.startsWith(resolve(dir) + sep)) throw new Error('Layer file outside its set.'); return path; };
  return {
    background: manifest.background ? inside(manifest.background.file) : null,
    layers: [...manifest.layers].filter(l => l.visible !== false).sort((a, b) => a.z - b.z).map(l => ({ label: l.label, path: inside(l.file), x: l.x, y: l.y, width: l.width, height: l.height }))
  };
}

export const cutoutToolDefinition = { type: 'function', function: {
  name: 'image_generate_cutout',
  description: 'Generate an isolated object, sticker, product or character with a real transparent background (RGBA PNG): Z-Image Turbo ' +
    'renders it on a plain background, then local BiRefNet cuts it out. Describe only the object, its look, lighting and angle; ' +
    'say "isolated on a plain light grey background" style framing is added for you. Use image_layers_composite or Photoshoot to place it.',
  parameters: { type: 'object', properties: {
    prompt: { type: 'string', minLength: 12, maxLength: 4000, description: 'The object, e.g. "a vintage ceramic teapot with blue floral motifs, soft studio light".' },
    aspect: { type: 'string', enum: ['square', 'portrait', 'landscape', 'wide', 'tall'] },
    seed: { type: 'integer', minimum: 0 }
  }, required: ['prompt'], additionalProperties: false }
} };

/** image_generate_cutout: the normal generator with framing for a clean cutout, then background removal. */
export function cutoutTool({ generator, remover, withoutPublishing }) {
  return { risk: 'read', definition: cutoutToolDefinition,
    run: async ({ prompt, aspect, seed } = {}) => {
      await remover.prepare?.();
      const framed = String(prompt).trim().replace(/[.\s]+$/, '') + '. The whole object fully in frame and centred, isolated on a plain light grey studio background, no other objects, no text, no frame, soft even light.';
      const made = await withoutPublishing(() => generator.run({ prompt: framed, aspect, ...(Number.isInteger(seed) ? { seed } : {}), use_references: false }));
      try {
        const cutout = await remover.run({ source: made.data.saved, edge_mode: 'matting' });
        return { ...cutout, data: { ...cutout.data, note: cutout.data.note + ' This is the finished transparent asset; the opaque render is kept as ' + made.data.saved + '.' } };
      } catch (error) {
        throw new Error('The object was generated (' + made.data.saved + ') but cutting it out failed: ' + error.message + ' Retry image_remove_background with that source.');
      }
    } };
}
