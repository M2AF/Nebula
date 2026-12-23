// Transparency is a separate post-process; the existing image generator stays untouched.
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { imageIntent } from './image-tool.mjs';
import { runWorkspace } from './workspace-tools.mjs';

/** Explicit background intent, not a transparent material or an ordinary PNG request. */
export function transparencyRequested(text) {
  const words = String(text ?? '');
  if (/\b(?:do not|don't|never)\s+(?:remove|erase|change)\s+(?:the\s+)?background\b|\b(?:not|non[- ])transparent\s+(?:background|png|image)\b|\b(?:opaque|solid)\s+background\s+instead\b|\bno\s+background\s+removal\b/i.test(words)) return false;
  return /\btransparent\s+(?:background|backdrop|bg|png|image)\b|\b(?:background|backdrop|bg)\s+(?:(?:is|should be|must be|to be|to|be|fully|completely)\s+)*transparent\b|\b(?:no|without|remove|removing|erase|erasing)[-\s]+(?:a\s+|an\s+|the\s+|any\s+|its\s+)?(?:background|backdrop|bg)\b|\bbackground[- ](?:free|removal|removed)\b|\balpha\s+(?:channel|transparency|background)\b|\b(?:make|keep|save|export)\s+(?:it|this|that|the image|this image)\s+(?:fully\s+)?transparent\b|\bpng\s+with\s+transparency\b/i.test(words);
}

/** Deterministic skill selection only for an image action, never explanatory/code questions. */
export function transparencyTask(text, { imageMode = false } = {}) {
  if (!transparencyRequested(text)) return false;
  if (imageMode) return true;
  if (/^\s*(?:how|what|why|explain|which|tell me about)\b|\b(?:script|code|function|python|javascript|typescript|api|implement)\b|\b(?:create|build|write)\b.{0,25}\b(?:tool|skill)\b/i.test(text)) return false;
  return imageIntent(text) || /\b(?:remove|erase|cut out|make|give|keep|save|export|change|want|need|background[- ]removal)\b/i.test(text);
}

export const backgroundToolDefinition = { type: 'function', function: {
  name: 'image_remove_background',
  description: 'Remove an image background using local CPU segmentation and alpha matting, or inspect its actual alpha. ' +
    'Keeps the original and saves a new transparent PNG. Use for existing photos, cutouts and transparent-background requests. ' +
    'Sources: "latest" saved image, its exact saved PNG name, "attachment:1" (or another attached image number), or "workspace:relative/path.png". ' +
    'Default source: first attachment, otherwise latest saved image. Supports PNG/JPEG/WebP up to 128 MiB and 100 megapixels (workspace sources: PNG/JPEG). ' +
    'The first use installs a separate CPU runtime and downloads its segmentation model. The review preview shows light/dark backgrounds; the saved PNG has real alpha. ' +
    'For newly generated images, image_generate automatically performs this step when the user requests transparency; do not remove it again.',
  parameters: { type: 'object', properties: {
    source: { type: 'string', minLength: 1, maxLength: 500 },
    action: { type: 'string', enum: ['remove', 'inspect'], description: 'Default remove. Inspect checks alpha without changing the image.' },
    edge_mode: { type: 'string', enum: ['matting', 'mask'], description: 'Default matting: refine hair, soft edges and color fringes. Mask: retain the segmentation mask for crisp graphics.' }
  }, additionalProperties: false }
} };

/** Reads an image by the sources the image tools share: "attachment:N", "latest", a saved PNG name, "workspace:path". */
export function imageSourceReader({ folder, sources = () => [], attachments = () => [], workspace = () => '' }) {
  return async function sourceImage(source) {
    const attached = attachments();
    source ||= attached.length ? 'attachment:1' : 'latest';
    const match = /^attachment:([1-9]\d*)$/.exec(source);
    if (match) {
      const bytes = attached[Number(match[1]) - 1];
      if (!bytes) throw new Error('That attachment is unavailable. Attach the photo to this message.');
      return { bytes, label: source };
    }
    if (source.startsWith('workspace:')) {
      if (!workspace()) throw new Error('Choose the workspace containing that image, or attach it to this message.');
      const result = await runWorkspace(workspace(), 'workspace_view_image', { path: source.slice(10) });
      return { bytes: result.image, label: source };
    }
    const entries = sources();
    const entry = source === 'latest' ? entries.at(-1) : entries.find(entry => entry.name === source) || { name: source };
    if (!entry || !/^[\w.-]{1,120}\.png$/.test(entry.name)) throw new Error('No matching saved image. Use its exact saved PNG name, or attach a photo.');
    const file = join(folder, entry.name);
    if (dirname(await realpath(file)) !== await realpath(folder)) throw new Error('Image resolves outside this chat image folder.');
    if ((await stat(file)).size > 128 * 1024 * 1024) throw new Error('Use an image no larger than 128 MiB.');
    return { bytes: await readFile(file), entry, label: entry.name };
  };
}

export function backgroundTool({ runtime, folder, sources = () => [], attachments = () => [], workspace = () => '', onGenerated, signal }) {
  const sourceImage = imageSourceReader({ folder, sources, attachments, workspace });
  return {
    risk: 'read', definition: backgroundToolDefinition,
    prepare: () => runtime.prepare(signal),
    run: async ({ source, action = 'remove', edge_mode: edgeMode = 'matting' } = {}) => {
      const input = await sourceImage(source);
      if (input.bytes.length > 128 * 1024 * 1024) throw new Error('Use an image no larger than 128 MiB.');
      const started = Date.now();
      const result = await runtime.process(input.bytes, { action, edgeMode, signal });
      const data = { ...result.data, source: input.label, preview: 'Review only: light background on the left, dark on the right. Saved PNG has neither background.' };
      if (action === 'inspect') return { data, image: result.preview };
      if (!data.has_transparency || !data.has_visible_content || !result.image) throw new Error('The background worker did not return a verified, usable transparent image. Original preserved.');
      signal?.throwIfAborted();
      const name = 'transparent-' + randomUUID() + '.png';
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, name), result.image, { flag: 'wx' });
      const backgroundSeconds = Math.round((Date.now() - started) / 1000);
      const entry = { ...input.entry, file: join(folder, name), name,
        prompt: input.entry?.prompt || 'Background removed from ' + input.label,
        width: data.width, height: data.height,
        generator: (input.entry?.generator ? input.entry.generator + ' + ' : '') + data.method,
        transparency: data, backgroundSeconds,
        seconds: (input.entry?.seconds || 0) + backgroundSeconds };
      await onGenerated?.(entry);
      return { data: { ...data, saved: name, original: input.label, generator: entry.generator,
        seed: entry.seed, seconds: entry.seconds, background_seconds: entry.backgroundSeconds,
        note: result.data.note + ' Do not regenerate just to remove the background again; use inspect or report remaining edge defects.' }, image: result.preview };
    }
  };
}

/** The same generator and arguments for ordinary requests; transparencies get a verified sibling PNG. */
export function withTransparentOutput(generator, remover, request) {
  return { ...generator, run: async args => {
    if (!transparencyRequested(request())) return generator.run(args);
    await remover.prepare?.(); // Fail early, before spending a generation, if the separate runtime is unavailable.
    const made = await generator.run(args);
    try {
      const cutout = await remover.run({ source: made.data.saved });
      return { ...cutout, data: { ...made.data, ...cutout.data,
        note: cutout.data.note + ' Transparency was handled automatically for the user request.' } };
    } catch (error) {
      throw new Error('The image was generated and its original is saved as ' + made.data.saved + ', but transparency failed: ' + error.message +
        ' Retry image_remove_background with that source; do not regenerate the image or claim it has a transparent background.');
    }
  } };
}
