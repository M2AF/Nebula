// model3d_generate: turn a picture (attached, or one made earlier in the chat) into a textured 3D model (.glb) with
// ComfyUI's Pixal3D / TRELLIS.2 nodes. The workflows mirror ComfyUI's "Pixal3D & TRELLIS.2: Image to Model" and
// "Pixal3D: Multi Views to 3D" templates (Comfy-Org/workflow_templates), flattened to API format with their preview
// and switch nodes removed. When Blender Studio is connected with a project folder, a copy is placed there so the
// agent can bring it into the scene with blender_import.
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { ComfyClient } from './comfy.mjs';
import { imageModels } from './program-installs.mjs';

const ref = (id, slot = 0) => [String(id), slot];
export const detailFaces = Object.freeze({ low: 50000, medium: 200000, high: 700000 });
export const views = Object.freeze(['front', 'left', 'back', 'right']);
/**
 * Shape and bake settings. standard = the ComfyUI template. max raises the upsampled shape grid to the node's limit (2048),
 * remeshes finer and bakes the normal and occlusion maps larger: finer shape and surface detail, much more VRAM and time.
 * (The structure grid stays at 32: 64 switches TRELLIS.2 to a different, non-cascade pipeline. The cutout stays 1024 px
 * because DINOv3 reads the picture at 512 and 1024.)
 */
export const qualityPresets = Object.freeze({
  standard: Object.freeze({ upsample: 1536, remesh: 768, normalMap: 2048, occlusion: 1024 }),
  max: Object.freeze({ upsample: 2048, remesh: 1024, normalMap: 4096, occlusion: 2048 })
});
const preset = quality => qualityPresets[quality] ?? qualityPresets.standard;
const modelSet = id => imageModels.find(model => model.id === id);

/** The horizontal field of view MoGe-2 estimates for a cut-out picture, in degrees (nodes 55, 56, 242 as in the template). */
function measuredFov(workflow, crop) {
  Object.assign(workflow, {
    55: { class_type: 'LoadMoGeModel', inputs: { model_name: 'moge_2_vitl_normal_fp16.safetensors' } },
    56: { class_type: 'MoGeInference', inputs: { moge_model: ref(55), image: crop, resolution_level: 9, fov_x_degrees: 0, batch_size: 4,
      force_projection: true, apply_mask: true, refine_steps: 3 } },
    242: { class_type: 'MoGeGeometryToFOV', inputs: { moge_geometry: ref(56), axis: 'horizontal', unit: 'degrees' } }
  });
  return ref(242);
}

/** Background removal and a square crop around the object, as the templates do before conditioning. */
function cutout(workflow, id, image) {
  workflow[id] = { class_type: 'LoadImage', inputs: { image } };
  workflow[id + 1] = { class_type: 'RemoveBackground', inputs: { bg_removal_model: ref(193), image: ref(id) } };
  workflow[id + 2] = { class_type: 'ImageCropToMask', inputs: { images: ref(id), masks: ref(id + 1), width: 1024, height: 1024, pad_factor: 1.1, grow_mask: 0, background: '#000000' } };
  return ref(id + 2);
}

/** The shared TRELLIS.2 structure → shape → texture → bake → GLB chain, given conditioning and a diffusion model. */
function trellisChain(workflow, { positive, negative, model, seed, faces, textureSize, prefix, quality }) {
  const settings = preset(quality);
  Object.assign(workflow, {
    117: { class_type: 'VAELoader', inputs: { vae_name: 'trellis_2_shape_vae_bf16.safetensors' } },
    118: { class_type: 'VAELoader', inputs: { vae_name: 'trellis_2_texture_vae_bf16.safetensors' } },
    // CFG override and RescaleCFG match the original pipeline's defaults (note in the template).
    199: { class_type: 'CFGOverride', inputs: { model, cfg: 1, start_percent: 0.667, end_percent: 1 } },
    125: { class_type: 'RescaleCFG', inputs: { model: ref(199), multiplier: 0.7 } },
    108: { class_type: 'ModelSamplingSD3', inputs: { model: ref(125), shift: 5 } },
    87: { class_type: 'EmptyTrellis2LatentStructure', inputs: { batch_size: 1 } },
    3: { class_type: 'KSampler', inputs: { model: ref(108), seed: seed + 14, steps: 12, cfg: 7.5, sampler_name: 'euler', scheduler: 'normal',
      positive, negative, latent_image: ref(87), denoise: 1 } },
    119: { class_type: 'VaeDecodeStructureTrellis2', inputs: { samples: ref(3), vae: ref(117), resolution: '32' } },
    91: { class_type: 'Trellis2ShapeStage', inputs: { positive, negative, voxel: ref(119) } },
    279: { class_type: 'CFGOverride', inputs: { model, cfg: 1, start_percent: 0.769, end_percent: 1 } },
    126: { class_type: 'RescaleCFG', inputs: { model: ref(279), multiplier: 0.5 } },
    18: { class_type: 'KSampler', inputs: { model: ref(126), seed, steps: 20, cfg: 7.5, sampler_name: 'euler', scheduler: 'normal',
      positive: ref(91, 0), negative: ref(91, 1), latent_image: ref(91, 2), denoise: 1 } },
    94: { class_type: 'Trellis2UpsampleStage', inputs: { positive: ref(91, 0), negative: ref(91, 1), shape_latent: ref(18), vae: ref(117), target_resolution: settings.upsample } },
    23: { class_type: 'KSampler', inputs: { model: ref(126), seed, steps: 12, cfg: 7.5, sampler_name: 'euler', scheduler: 'simple',
      positive: ref(94, 0), negative: ref(94, 1), latent_image: ref(94, 2), denoise: 1 } },
    92: { class_type: 'VaeDecodeShapeTrellis', inputs: { samples: ref(23), vae: ref(117) } },
    98: { class_type: 'Trellis2TextureStage', inputs: { positive: ref(94, 0), negative: ref(94, 1), shape_latent: ref(23) } },
    12: { class_type: 'KSampler', inputs: { model, seed: seed + 1, steps: 12, cfg: 1, sampler_name: 'euler', scheduler: 'normal',
      positive: ref(98, 0), negative: ref(98, 1), latent_image: ref(98, 2), denoise: 1 } },
    93: { class_type: 'VaeDecodeTextureTrellis', inputs: { samples: ref(12), vae: ref(118), shape_subdivides: ref(92, 1) } },
    241: { class_type: 'RemeshMesh', inputs: { mesh: ref(92), resolution: settings.remesh, sign_mode: 'solid', 'sign_mode.fill': 20, 'sign_mode.qef': false,
      band: 1, project_back: 0, fix_poles: false, smooth_iters: 20, drop_small_components: 0.01, precluster_max_verts: 20000000 } },
    186: { class_type: 'DecimateMesh', inputs: { mesh: ref(241), target_face_count: faces, placement_mode: 'midpoint' } },
    238: { class_type: 'MeshSmoothNormals', inputs: { mesh: ref(186), crease_angle: 180 } },
    196: { class_type: 'UnwrapMesh', inputs: { mesh: ref(238), segmenter: 'pec', resolution: textureSize, padding: 1, weld_distance: 0.0002 } },
    147: { class_type: 'BakeTextureFromVoxel', inputs: { mesh: ref(196), voxel_colors: ref(93), texture_size: textureSize, reference_mesh: ref(92) } },
    224: { class_type: 'BakeNormalMapFromMesh', inputs: { low_poly: ref(196), high_poly: ref(241), resolution: settings.normalMap, cage_distance: 0.05, ignore_backfaces: true } },
    233: { class_type: 'BakeAmbientOcclusion', inputs: { low_poly: ref(196), high_poly: ref(241), resolution: settings.occlusion, samples: 64, max_distance: 0.71, strength: 1, bias: 0.01 } },
    210: { class_type: 'ApplyTextureToMesh', inputs: { mesh: ref(196), base_color: ref(147, 0), metallic: ref(147, 1), roughness: ref(147, 2),
      occlusion: ref(233), normal_map: ref(224) } },
    260: { class_type: 'MeshSmoothNormals', inputs: { mesh: ref(210), crease_angle: 180 } },
    400: { class_type: 'SaveGLB', inputs: { mesh: ref(260), filename_prefix: prefix } }
  });
  return workflow;
}

/**
 * One picture to a textured GLB. engine 'pixal3d' (default) estimates the camera with MoGe-2 for pixel-aligned shape;
 * 'trellis2' uses TRELLIS.2's own image conditioning. `image` is a name returned by ComfyClient.uploadImage.
 */
export function imageTo3dWorkflow({ image, engine = 'pixal3d', seed = 42, faces = detailFaces.high, textureSize = 4096, quality = 'standard', prefix = '3d/gemma-harness' }) {
  const workflow = {
    193: { class_type: 'LoadBackgroundRemovalModel', inputs: { bg_removal_name: 'birefnet.safetensors' } },
    15: { class_type: 'CLIPVisionLoader', inputs: { clip_name: 'dino_v3_L_naf_fp32.safetensors' } }
  };
  const crop = cutout(workflow, 120, image);
  workflow[302] = { class_type: 'PreviewImage', inputs: { images: crop } };
  let model;
  if (engine === 'trellis2') {
    workflow[40] = { class_type: 'UNETLoader', inputs: { unet_name: 'trellis_2_int8_convrot.safetensors', weight_dtype: 'default' } };
    workflow[299] = { class_type: 'Trellis2Conditioning', inputs: { clip_vision_model: ref(15), image: crop } };
    model = ref(40);
  } else {
    workflow[319] = { class_type: 'UNETLoader', inputs: { unet_name: 'pixal3d_int8_convrot.safetensors', weight_dtype: 'default' } };
    workflow[299] = { class_type: 'Pixal3DConditioning', inputs: { clip_vision_model: ref(15), image: crop, camera_angle_x: measuredFov(workflow, crop) } };
    model = ref(319);
  }
  return trellisChain(workflow, { positive: ref(299, 0), negative: ref(299, 1), model, seed, faces, textureSize, prefix, quality });
}

/**
 * Several views of one object (front required; left, back, right optional) to a textured GLB with Pixal3D multi-view.
 * camera 'photo' (default) measures the horizontal field of view from the front view with MoGe-2, as the node's notes
 * advise for photos and separately made pictures; 'render' uses 20°, for turntable renders and multi-view generators.
 */
export function multiViewTo3dWorkflow({ images, camera = 'photo', seed = 42, faces = detailFaces.high, textureSize = 4096, quality = 'standard', prefix = '3d/gemma-harness' }) {
  if (!images?.front) throw new Error('A multi-view model needs a front view.');
  const workflow = {
    193: { class_type: 'LoadBackgroundRemovalModel', inputs: { bg_removal_name: 'birefnet.safetensors' } },
    15: { class_type: 'CLIPVisionLoader', inputs: { clip_name: 'dino_v3_L_naf_fp32.safetensors' } },
    319: { class_type: 'UNETLoader', inputs: { unet_name: 'pixal3d_multiview_int8_convrot.safetensors', weight_dtype: 'default' } }
  };
  const conditioning = { clip_vision_model: ref(15) };
  views.forEach((view, index) => {
    if (!images[view]) return;
    conditioning[view] = cutout(workflow, 500 + index * 10, images[view]);
  });
  conditioning.fov = camera === 'render' ? 20 : measuredFov(workflow, conditioning.front);
  workflow[302] = { class_type: 'PreviewImage', inputs: { images: conditioning.front } };
  workflow[324] = { class_type: 'Pixal3DMultiViewConditioning', inputs: conditioning };
  return trellisChain(workflow, { positive: ref(324, 0), negative: ref(324, 1), model: ref(319), seed, faces, textureSize, prefix, quality });
}

/** Model files of a 3D set that ComfyUI cannot see. */
export async function missing3dFiles(comfy, setId, signal) {
  const files = modelSet(setId).files;
  const lists = new Map();
  for (const folder of new Set(files.map(file => file.folder))) lists.set(folder, await comfy.models(folder, signal));
  return files.filter(file => !lists.get(file.folder).includes(file.name));
}

export const model3dToolDefinition = { type: 'function', function: {
  name: 'model3d_generate',
  description: 'Make a textured 3D model (.glb) from a picture with local ComfyUI (Pixal3D / TRELLIS.2). The picture can be an image the user ' +
    'attached ("image 1", its file name, or the view it is labelled with: "front", "back", "left", "right") or one generated earlier in this chat ' +
    '(its saved file name). Attached images whose file names say front/back/left/right (e.g. seal-back.png) are used as those views ' +
    'automatically, and the user may also label them in words ("image 2 is the back"). To make a 3D model from a description, first call ' +
    'image_generate for ONE object, centred, whole, on a plain background, in a three-quarter view, then pass its saved name here. ' +
    'Pass several pictures of the same object as front, left, back, right views for a multi-view model. Takes several minutes. ' +
    'When Blender Studio is connected with a project folder, the result says where the copy is; then use blender_import with that path.',
  parameters: { type: 'object', properties: {
    image: { type: 'string', description: 'Front view: "image 1", an attached file name, "front" (the attachment labelled front), or a generated image\'s saved name. ' +
      'May be left out when one image is attached or one is labelled front.' },
    left: { type: 'string', description: 'Optional left view of the same object, written like image (switches to multi-view).' },
    back: { type: 'string', description: 'Optional back view of the same object, written like image (switches to multi-view).' },
    right: { type: 'string', description: 'Optional right view of the same object, written like image (switches to multi-view).' },
    engine: { type: 'string', enum: ['pixal3d', 'trellis2'], description: 'Single picture only. pixal3d (default) follows the picture closely; trellis2 can look better for objects seen at odd angles.' },
    detail: { type: 'string', enum: Object.keys(detailFaces), description: 'Mesh density: low 50k faces (games, quick edits), medium 200k, high 700k (default, like the template).' },
    quality: { type: 'string', enum: Object.keys(qualityPresets), description: 'standard (default) or max: finer shape and surface detail, roughly 2-3x slower and needs much more graphics memory. Use max when the user asks for the best quality.' },
    camera: { type: 'string', enum: ['photo', 'render'], description: 'Multi-view only. photo (default) measures the camera angle from the front picture; render for turntable renders or multi-view generator output made with one fixed camera.' },
    texture_size: { type: 'integer', enum: [1024, 2048, 4096], description: 'Texture resolution. Default 4096.' },
    seed: { type: 'integer', minimum: 0, description: 'Reuse a seed to repeat a result.' }
  }, additionalProperties: false }
} };

/** The view a file name is labelled with ("seal_front.png" -> front, "Back view.webp" -> back), or '' when none or ambiguous. */
export function viewLabel(name) {
  const words = basename(String(name ?? '')).replace(/\.[a-z0-9]+$/i, '').toLowerCase().split(/[^a-z]+/);
  const found = new Set(words.map(word => ({ front: 'front', back: 'back', rear: 'back', left: 'left', right: 'right' })[word]).filter(Boolean));
  return found.size === 1 ? [...found][0] : '';
}

/** The attachment index a picture argument names ("image 2", "back.png", ".nebula-uploads/x/back.png", "back"), or -1. */
export function attachmentIndex(value, names, count = names.length) {
  const text = String(value ?? '').trim();
  const number = /^(?:image|attachment|attached image|picture|photo)\s*#?(\d+)$/i.exec(text);
  if (number) return Number(number[1]) - 1 < count ? Number(number[1]) - 1 : -1;
  const view = /^(front|back|rear|left|right)(?:\s+(?:view|side|image|picture))?$/i.exec(text)?.[1].toLowerCase();
  if (view) {
    const matches = names.map((_, index) => index).filter(index => index < count && viewLabel(names[index]) === (view === 'rear' ? 'back' : view));
    return matches.length === 1 ? matches[0] : -1;
  }
  const wanted = basename(text.replaceAll('\\', '/')).toLowerCase();
  return names.findIndex((name, index) => index < count && name && (basename(name).toLowerCase() === wanted || basename(name).replace(/\.[a-z0-9]+$/i, '').toLowerCase() === wanted));
}

/**
 * Resolve one picture argument to { bytes, source }. Accepted: "image N" (the Nth attachment), an attachment's file name,
 * a view word ("front", "back view") meaning the attachment whose file name carries that label, or the saved name of
 * an image generated in this chat (looked up in `folder`). Nothing else is read, so no other file can be reached.
 */
/** True for an uploaded file ComfyUI can load as it is: PNG, JPEG or WebP, at most 40 MB. */
export function usableOriginal(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 12 || bytes.length > 40 * 1024 * 1024) return false;
  const png = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
  const webp = bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP';
  return png || jpeg || webp;
}

export async function resolvePicture(value, { attachments, attachmentNames = () => [], generated, folder }) {
  const text = String(value ?? '').trim();
  const files = attachments();
  const names = attachmentNames();
  const pick = index => ({ bytes: files[index], source: 'image ' + (index + 1) + (names[index] ? ' (' + basename(names[index]) + ')' : '') });
  const attached = /^(?:image|attachment|attached image|picture|photo)\s*#?(\d+)$/i.exec(text);
  if (attached) {
    const index = Number(attached[1]) - 1;
    if (!files[index]) throw new Error('There is no attached ' + text + '. The user attached ' + files.length + ' image(s).');
    return pick(index);
  }
  const view = /^(front|back|rear|left|right)(?:\s+(?:view|side|image|picture))?$/i.exec(text)?.[1].toLowerCase();
  if (view) {
    const wanted = view === 'rear' ? 'back' : view;
    const matches = files.map((_, index) => index).filter(index => viewLabel(names[index]) === wanted);
    if (matches.length === 1) return pick(matches[0]);
    throw new Error(matches.length ? 'More than one attached image is labelled ' + wanted + '. Name them by number ("image 2").'
      : 'No attached image\'s file name says ' + wanted + '. Name the image by number ("image 2") as the user labelled it.');
  }
  const byName = attachmentIndex(text, names, files.length);
  if (byName >= 0) return pick(byName);
  const name = basename(text.replaceAll('\\', '/'));
  if (!name || !generated().some(item => item.name === name)) {
    throw new Error('"' + text + '" is neither an attached image ("image 1", its file name or its label) nor an image generated in this chat. Generate one with image_generate first.');
  }
  return { bytes: await readFile(join(folder, name)), source: name };
}

/**
 * Which picture goes to each view. Explicit arguments win; views left empty are filled from attachments whose file
 * names carry that label; with no front given, a single attachment (or the one labelled front) is the front.
 * Returns { front, left, back, right } with argument strings, plus the views that were filled from labels.
 */
export function assignViews(args, names) {
  const chosen = { front: args.image, left: args.left, back: args.back, right: args.right };
  const labelled = [];
  const used = new Set(Object.values(chosen).filter(Boolean).map(value => attachmentIndex(value, names)).filter(index => index >= 0));
  for (const view of views) {
    if (chosen[view]) continue;
    const matches = names.map((_, index) => index).filter(index => viewLabel(names[index]) === view && !used.has(index));
    if (matches.length !== 1) continue;
    chosen[view] = 'image ' + (matches[0] + 1);
    used.add(matches[0]);
    labelled.push(view);
  }
  if (!chosen.front && names.length === 1) chosen.front = 'image 1';
  return { chosen, labelled };
}

/**
 * Build the agent tool. Same dependencies as imageTool (settings, freeGpu, ensureComfy, onFinished, onProgress, client,
 * signal), plus attachments() (Buffers attached to the message), generated() (images made in this chat), folder,
 * onGenerated(entry) to show the result, preview(buffer) for the agent's copy of the thumbnail, and blenderProject():
 * the connected Blender Studio project folder the agent may import from, or null.
 */
export function model3dTool({ settings, folder, freeGpu, onProgress, onGenerated, preview = buffer => buffer, client, signal, ensureComfy, onFinished,
  releaseComfy = (comfy, options) => comfy.free(options),
  attachments = () => [], attachmentNames = () => [], generated = () => [], blenderProject = () => null }) {
  return {
    risk: 'read',
    definition: model3dToolDefinition,
    run: async args => {
      const sources = { attachments, attachmentNames, generated, folder };
      const names = attachments().map((_, index) => attachmentNames()[index] ?? '');
      const { chosen, labelled } = assignViews(args, names);
      if (!chosen.front) throw new Error('Say which picture is the front view: pass image ("image 1", a file name, "front", or a generated image\'s name).');
      const multi = views.slice(1).some(view => chosen[view]);
      const setId = multi ? '3d-multiview' : '3d-image';
      const engine = multi ? 'pixal3d multi-view' : args.engine === 'trellis2' ? 'trellis2' : 'pixal3d';
      const pictures = {};
      const used = {};
      for (const view of views) {
        if (!chosen[view]) continue;
        const picture = await resolvePicture(chosen[view], sources);
        pictures[view] = picture.bytes;
        used[view] = picture.source;
      }
      const current = settings();
      const comfy = client ?? new ComfyClient(current.comfyUrl);
      const health = ensureComfy ? await ensureComfy(comfy) : await comfy.status(signal);
      if (!health.ok) throw new Error(health.error + ' Tell the user to start ComfyUI Desktop; do not retry until they have.');
      const missing = await missing3dFiles(comfy, setId, signal);
      if (missing.length) {
        await onFinished?.({ aborted: false });
        throw new Error('The 3D models are not installed in ComfyUI (missing ' + missing.map(file => file.name).join(', ') + '). Tell the user to open Settings → ' +
          'Programs & models and click Download next to "' + modelSet(setId).label + '" (about ' + (missing.reduce((sum, file) => sum + file.size, 0) / 1e9).toFixed(1) +
          ' GB), then ask again. Do not retry before that.');
      }
      const seed = Number.isSafeInteger(args.seed) && args.seed >= 0 ? args.seed : Math.floor(Math.random() * 2 ** 31);
      const faces = detailFaces[args.detail] ?? detailFaces.high;
      const textureSize = [1024, 2048, 4096].includes(args.texture_size) ? args.texture_size : 4096;
      const quality = qualityPresets[args.quality] ? args.quality : 'standard';
      const camera = args.camera === 'render' ? 'render' : 'photo';
      const stamp = Date.now();
      const uploaded = {};
      for (const [view, bytes] of Object.entries(pictures)) uploaded[view] = await comfy.uploadImage(bytes, '3d-' + view + '-' + stamp + '.png', { signal });
      const workflow = multi ? multiViewTo3dWorkflow({ images: uploaded, camera, seed, faces, textureSize, quality })
        : imageTo3dWorkflow({ image: uploaded.front, engine, seed, faces, textureSize, quality });
      let result;
      let handoff = null;
      try {
        handoff = current.freeGpuForImages ? await freeGpu?.() : null;
        onProgress?.({ stage: 'starting', prompt: '3D model (' + (multi ? 'multi-view' : engine) + (quality === 'max' ? ', max quality' : '') + ')' });
        try {
          result = await comfy.generate(workflow, { signal, onProgress, timeout: (quality === 'max' ? 90 : 45) * 60000, output: '3d' });
        } finally {
          if (current.freeGpuForImages) await releaseComfy(comfy, { waitForIdle: Boolean(signal?.aborted) });
        }
      } finally {
        await onFinished?.({ aborted: Boolean(signal?.aborted) });
      }
      await mkdir(folder, { recursive: true });
      const base = new Date(stamp).toISOString().replace(/[:.]/g, '-') + '-3d-' + seed;
      const model = base + '.glb';
      await writeFile(join(folder, model), result.model);
      const thumbnail = base + '.png';
      await writeFile(join(folder, thumbnail), result.image ?? pictures.front);
      const entry = { name: thumbnail, model, prompt: '3D model from ' + Object.keys(pictures).join(', ') + ' view' + (Object.keys(pictures).length > 1 ? 's' : ''),
        width: 1024, height: 1024, seed, seconds: result.seconds, generator: (multi ? 'Pixal3D multi-view' : engine === 'trellis2' ? 'TRELLIS.2' : 'Pixal3D') + ' 3D model' };
      await onGenerated?.(entry);
      let blender;
      const project = blenderProject();
      if (project) {
        const target = join(project, 'nebula-3d');
        await mkdir(target, { recursive: true });
        await copyFile(join(folder, model), join(target, model));
        blender = 'A copy is in the Blender project folder. To bring it into the scene, call blender_import with path "nebula-3d/' + model + '".';
      }
      return {
        data: { saved: model, thumbnail, generator: entry.generator, engine, views: used,
          labelled: labelled.length ? 'Taken from the file names: ' + labelled.join(', ') + '.' : undefined,
          quality, camera: multi ? camera : undefined, faces, textureSize, seed, seconds: result.seconds, bytes: result.model.length,
          gpu: handoff ? 'Gemma was unloaded during generation to free GPU memory.' : undefined,
          blender: blender ?? 'Blender Studio is not connected with a project folder, so the model was not placed there. The user can open the .glb from the chat.',
          note: 'The model is shown to the user in an interactive 3D viewer in the chat (drag to spin, turns by itself) with Open and Save buttons. ' +
            'The attached picture is the cut-out the model was built from, not a render of the model.' },
        image: await preview(result.image ?? pictures.front)
      };
    }
  };
}
