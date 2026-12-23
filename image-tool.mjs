// image_generate: Gemma writes a validated generation brief, the app frees the GPU, ComfyUI renders,
// and the image comes back so Gemma can check it against the request.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ComfyClient, fillWorkflow, kleinModels, kleinReferenceWorkflow, normalizeImageRequest, zImageTurboWorkflow } from './comfy.mjs';

const aspects = { square: [1024, 1024], portrait: [832, 1216], landscape: [1216, 832], wide: [1344, 768], tall: [768, 1344] };

export const imageToolDefinition = { type: 'function', function: {
  name: 'image_generate',
  description: 'Generate an image locally with ComfyUI. Write the prompt as one detailed English description: subject, setting, style or medium, ' +
    'composition and camera, lighting, colors, and any text to render in quotes. Images the user attached to this message are passed to the generator ' +
    'as real references (image 1, image 2, …) when a reference model is installed; the tool result says whether they were used. With references, ' +
    'describe the new scene and say what to keep from each image ("the character from image 1"). Without them, describe everything in words. ' +
    'The finished image is shown to you; check it against the request and regenerate with a corrected prompt at most twice.',
  parameters: { type: 'object', properties: {
    prompt: { type: 'string', minLength: 12, maxLength: 4000, description: 'Full visual description of the image.' },
    aspect: { type: 'string', enum: Object.keys(aspects), description: 'Shape of the image. Default square.' },
    seed: { type: 'integer', minimum: 0, description: 'Reuse a seed to vary a previous image only through the prompt.' },
    steps: { type: 'integer', minimum: 1, maximum: 30, description: 'Sampling steps. Leave unset: 8 for Z-Image Turbo, 4 with references.' },
    use_references: { type: 'boolean', description: 'Set false to ignore the attached images and generate from the text alone. Default true.' },
    keep_style: { type: 'boolean', description: 'Set true when the user asks to keep the art style of the attached images exactly.' }
  }, required: ['prompt'], additionalProperties: false }
} };

const artVerb = /\b(?:make|generate|create|draw|paint|render|design|illustrate|sketch|produce|imagine|give me|show me)\b/i;
const artNoun = /\b(?:image|picture|pic|photo|photograph|illustration|artwork|art|painting|drawing|poster|wallpaper|logo|icon|banner|portrait|scene|sketch|cover|thumbnail|render)s?\b/i;
const artFirst = /^\s*(?:please\s+|can you\s+|could you\s+)?(?:draw|paint|sketch|illustrate)\b/i;
const codeWork = /\b(?:script|code|function|program|python|javascript|typescript|npm|css|html|files?|folder|resize|convert|compress|crop|batch|upload|download|api)\b/i;

// Direct image mode sends the user's own words to the image model without Gemma and filters nothing else. The one
// limit: no images of minors. Words that only describe children, and ages under 18, are always refused. Adult
// costume and role-play words (schoolgirl, teen) are allowed when the prompt says the person is an adult.
const minorWords = /\b(?:child|children|kids?|minors?|under-?age|underaged|pre-?teens?|tweens?|toddlers?|infants?|bab(?:y|ies)|loli|lolita|lolicon|shota|shotacon|young (?:girl|boy)s?|little (?:girl|boy)s?|middle school(?:er)?s?|elementary school|junior high|grade school(?:er)?s?|jailbait)\b/i;
const minorAge = /\b(?:[1-9]|1[0-7])\s*(?:-|\s)?(?:years?[\s-]*old|y\/?o|yrs? old)\b/i;
const tropeWords = /\b(?:school\s?girls?|school\s?boys?|teens?|teenage|teenagers?)\b/i;
const adultMarker = /\b(?:adults?|grown-?ups?|grown|women|woman|men|man|milfs?|mature|over 18|18\+|(?:1[89]|[2-9]\d)\s*(?:-|\s)?(?:years?[\s-]*old|y\/?o|yrs? old)|in (?:her|his|their) (?:20s|30s|40s|50s|twenties|thirties|forties|fifties))(?![\w-])/i;

/**
 * Why a direct image request is refused, or ''. Only checks for minors; everything else is the user's call.
 * @param {string} text
 */
export function directImageRefusal(text) {
  const words = String(text ?? '');
  if (minorWords.test(words) || minorAge.test(words)) {
    return 'Direct image mode does not make images of minors or anyone under 18. Describe everyone in the image as an adult.';
  }
  if (tropeWords.test(words) && !adultMarker.test(words)) {
    return 'Say the person is an adult to use this theme, for example "adult woman in a schoolgirl outfit", "a 25-year-old" or "18+ teen".';
  }
  return '';
}

/**
 * The image shape a request names ("portrait", "wide", "landscape", "tall"), or square.
 * @param {string} text
 */
export function aspectFor(text) {
  const words = String(text ?? '').toLowerCase();
  if (/\b(?:ultra-?wide|widescreen|16:9|banner|wide)\b/.test(words)) return 'wide';
  if (/\b(?:landscape|horizontal)\b/.test(words)) return 'landscape';
  if (/\b(?:9:16|phone wallpaper|tall)\b/.test(words)) return 'tall';
  if (/\b(?:portrait|vertical)\b/.test(words)) return 'portrait';
  return 'square';
}

/** True when a message asks for a new picture (not for code that handles images, or for analysing a photo). */
export function imageIntent(text) {
  const message = String(text ?? '');
  if (codeWork.test(message) || /^\s*(?:explain|how|what|why|describe|tell me about|which|who|when|is|are|does|do)\b/i.test(message)) return false;
  return artFirst.test(message) || (artVerb.test(message) && artNoun.test(message));
}

/**
 * Instruction placed before the brief whenever real reference images are passed to the generator.
 * style: 'keep' (default) keeps the reference's art style, 'lock' insists on it (the user asked to keep it),
 * 'new' keeps the character's identity but lets the brief's requested style take over.
 */
export function referencePreamble(count, style = 'keep') {
  const which = count === 1 ? 'the subject of image 1' : 'the subjects of the reference images';
  const source = count === 1 ? 'image 1' : 'the reference images';
  if (style === 'new') return 'Keep ' + which + ' recognizable: same face, hair, outfit, accessories such as halos or jewelry, and proportions, ' +
    'but draw it in the new art style described below.';
  const keep = 'Keep ' + which + ' exactly as shown: same face, eye color, hair, outfit, accessories such as halos or jewelry, ' +
    'proportions and art style, and render the new scene in that same art style.';
  if (style !== 'lock') return keep;
  return 'Match the art style of ' + source + ' exactly: the same rendering, materials, shading, line work and color palette, ' +
    'so the new image looks like it comes from the same artist. ' + keep;
}

// Words that set an art style or medium, and words that describe a character's looks. With references attached
// the generator sees the pixels, so the brief keeps these only when the user's own request asked for them.
const styleTerm = /\b(?:art ?style|style[ds]?|aesthetic|stylized|2D|3D|vector|sticker|cartoon(?:ish|y)?|anime|manga|cel[- ]?shad\w*|line ?art|illustration|illustrated|painterly|oil painting|watercolou?r|photo-?realistic|realistic|photograph|film still|pixar|claymation|clay|vinyl|figurine|plush|comic(?: book)?|pixel art|low[- ]poly|bold outlines?|clean lines|flat colou?rs?|solid colou?rs?|colou?r fills?|sketch)\b/gi;
const lookTerm = /\b(?:hair|eyes?(?!-)|eye colou?r|pupils|eyebrows|teeth|grill|grille|skin|halo|outfit|t-?shirt|shirt|collar|pants|trousers|jeans|shorts|sneakers|shoes|boots|jacket|hoodie|dress|bandana|headband|hat|cap|chibi|proportions)\b/gi;
const keepPhrase = /\b(?:keep|keeping|preserve|preserving|maintain|maintaining|retain|match|matching|same|stay true to|don'?t change)\b[^.!?\n]*/gi;
const subjectVerb = '(?:is|are|was|stands|standing|sits|sitting|holds|holding|grins|grinning|walks|walking|leans|leaning|looks|looking|smiles|smiling|poses|posing|runs|running|jumps|jumping|floats|floating|now)';

/** The art-style intent of the user's own request: 'lock' when they ask to keep the style, 'new' when they name one. */
export function styleIntent(request) {
  const text = String(request ?? '');
  if (/\b(?:keep|keeping|preserve|preserving|maintain|maintaining|retain|match|matching|same|stay true to|don'?t change)\b[^.!?\n]{0,60}\b(?:art ?style|style|aesthetic|look)\b/i.test(text) ||
    /\b(?:in|with) (?:his|her|their|its|my|the) (?:own |original |same |usual )?(?:art ?)?style\b/i.test(text)) return 'lock';
  return new RegExp(styleTerm.source, 'i').test(text.replace(keepPhrase, ' ')) ? 'new' : 'keep';
}

/**
 * Clean a brief for reference mode: drop the art-style sentences and the descriptions of the character's looks that
 * the user did not ask for, because a wrong word ("flat 2D sticker", "black eyes") outranks the reference pixels.
 * Returns { prompt, removed }. Style wording stays when the user asked for a new style.
 */
export function referenceBrief(prompt, request = '', style = 'keep') {
  const asked = String(request ?? '').replace(keepPhrase, ' ').toLowerCase();
  const unasked = (text, term) => (text.match(term) ?? []).filter(word => !asked.includes(word.toLowerCase()));
  const removed = [];
  let text = String(prompt ?? '')
    // "The character from image 1, a chibi figure with blue hair and a halo, is standing…" -> "The character from image 1 is standing…"
    .replace(new RegExp('(from (?:image|reference) \\d+)\\s*,([^.]*?),\\s+(?=' + subjectVerb + '\\b)', 'gi'), (all, head, middle) => {
      if (!unasked(middle, lookTerm).length && !unasked(middle, styleTerm).length) return all;
      removed.push(middle.trim());
      return head + ' ';
    })
    // Parenthetical lists of looks or style: "(messy blue hair, black eyes)".
    .replace(/\s*\(([^)]*)\)/g, (all, inner) => {
      if (!unasked(inner, lookTerm).length && !(style !== 'new' && unasked(inner, styleTerm).length)) return all;
      removed.push(inner.trim());
      return '';
    });
  const sentences = text.match(/[^.!?]+[.!?]+["']?|[^.!?]+$/g) ?? [];
  const flagged = part => (style === 'new' ? 0 : unasked(part, styleTerm).length) + unasked(part, lookTerm).length;
  const kept = [];
  for (const sentence of sentences) {
    if (!flagged(sentence)) { kept.push(sentence.trim()); continue; }
    // Drop only the comma-separated parts that carry the wording, so the scene in the same sentence survives.
    const end = /[.!?]+["']?\s*$/.exec(sentence)?.[0].trim() || '.';
    const parts = sentence.trim().slice(0, sentence.trim().length - (/[.!?]+["']?$/.exec(sentence.trim())?.[0].length ?? 0)).split(/,\s+/);
    const keptParts = parts.filter(part => !flagged(part));
    const rest = keptParts.join(', ').replace(/,?\s*(?:and|with|or)\s*$/i, '');
    // A subject introduction whose description was cut ("The character from image 1, …") adds nothing: the preamble names it.
    const headOnly = /from (?:image|reference) \d+$/i.test(parts[0]);
    if (keptParts[0] === parts[0] && !headOnly && rest.split(/\s+/).length >= 4) {
      removed.push(parts.filter(part => flagged(part)).join(', '));
      kept.push(rest + end);
    } else removed.push(sentence.trim());
  }
  text = kept.join(' ').replace(/\s+/g, ' ').replace(/\s+([,.])/g, '$1').trim();
  return { prompt: text, removed };
}

/** Reject briefs that would waste a generation: placeholders, links, or too little to draw. */
export function validateBrief(args) {
  const prompt = String(args.prompt ?? '').trim();
  const words = prompt.split(/\s+/).filter(Boolean);
  if (words.length < 4) throw new Error('The prompt is too short. Describe the subject, setting, style and lighting in a full sentence.');
  if (/\{\{|\}\}|<[^>]+>|\[(?:subject|style|insert)[^\]]*\]/i.test(prompt)) throw new Error('The prompt still contains a template placeholder. Write the actual description.');
  if (/https?:\/\//i.test(prompt)) throw new Error('The generator cannot open links. Describe what the image should show instead.');
  const [width, height] = aspects[args.aspect] ?? aspects.square;
  return normalizeImageRequest({ prompt, width, height, seed: args.seed, steps: args.steps });
}

/**
 * Build the agent tool. Dependencies are injected so the flow can be tested without Electron:
 * settings(), folder (where PNGs are saved), freeGpu() / onGenerated(entry) / onProgress(info) callbacks,
 * preview(buffer) -> smaller Buffer for Gemma to look at, ensureComfy(client) -> { ok, started, error } to start
 * ComfyUI in the background when needed, onFinished() when the tool is done with ComfyUI, and references(): the
 * images attached to the user's message as Buffers, passed to the generator through FLUX.2 Klein when installed, and
 * request(): the user's own message, which decides whether the reference's art style is kept, locked or replaced.
 */
export function imageTool({ settings, folder, freeGpu, onProgress, onGenerated, preview = buffer => buffer, client, signal, ensureComfy, onFinished,
  releaseComfy = (comfy, options) => comfy.free(options), references = () => [], request = () => '' }) {
  return {
    risk: 'read',
    definition: imageToolDefinition,
    run: async args => {
      const brief = validateBrief(args);
      const current = settings();
      const comfy = client ?? new ComfyClient(current.comfyUrl);
      const health = ensureComfy ? await ensureComfy(comfy) : await comfy.status(signal);
      if (!health.ok) throw new Error(health.error + ' Tell the user to start ComfyUI Desktop; do not retry until they have.');
      // Real reference images go through FLUX.2 Klein when the user attached some and its models are installed.
      const attached = args.use_references === false || current.imageWorkflow || current.useReferenceModel === false ? [] : references();
      let generator = current.imageWorkflow ? 'your imported workflow' : 'Z-Image Turbo';
      let referenceNote;
      let workflow;
      let style;
      let removedWording = [];
      if (attached.length && await comfy.hasModels(kleinModels, signal)) {
        const names = [];
        for (const [index, bytes] of attached.entries()) names.push(await comfy.uploadImage(bytes, 'reference-' + Date.now() + '-' + (index + 1) + '.jpg', { signal }));
        // Gemma's reading of a reference can be wrong (eye color, "flat 2D sticker"), and the generator follows words
        // over pixels. So the brief loses the style and looks wording the user did not ask for, and the generator is
        // told to keep the subject (and, unless the user named a new style, its art style) as shown.
        const asked = String(request() ?? '');
        const intent = styleIntent(asked);
        style = intent === 'keep' && args.keep_style === true ? 'lock' : intent;
        const cleaned = referenceBrief(brief.prompt, asked, style);
        const scene = cleaned.prompt.split(/\s+/).length >= 4 ? cleaned.prompt : asked.split(/\s+/).length >= 4 ? asked : brief.prompt;
        removedWording = cleaned.removed;
        brief.prompt = referencePreamble(names.length, style) + ' ' + scene + (style === 'lock' ? ' Same art style as ' + (names.length === 1 ? 'image 1.' : 'the reference images.') : '');
        workflow = kleinReferenceWorkflow({ ...brief, steps: Number.isInteger(args.steps) ? brief.steps : 4, images: names, prefix: 'gemma-harness' });
        generator = 'FLUX.2 Klein with ' + names.length + (names.length === 1 ? ' reference image' : ' reference images');
        referenceNote = 'The attached image' + (names.length === 1 ? ' was' : 's were') + ' passed to the generator as image 1' + (names.length > 1 ? '…' + names.length : '') + '.';
      } else {
        if (attached.length) referenceNote = 'The reference model (FLUX.2 Klein 4B) is not installed, so the attached images were not passed to the generator; only your description was used.';
        workflow = current.imageWorkflow ? fillWorkflow(current.imageWorkflow, brief) : zImageTurboWorkflow({ ...brief, prefix: 'gemma-harness' });
      }
      let result;
      let handoff = null;
      try {
        handoff = current.freeGpuForImages ? await freeGpu?.() : null;
        onProgress?.({ stage: 'starting', prompt: brief.prompt });
        try {
          result = await comfy.generate(workflow, { signal, onProgress });
        } finally {
          if (current.freeGpuForImages) await releaseComfy(comfy, { waitForIdle: Boolean(signal?.aborted) });
        }
      } finally {
        await onFinished?.({ aborted: Boolean(signal?.aborted) });
      }
      // Report the file returned by the generator. A custom workflow can
      // produce dimensions that differ from the requested latent size.
      const png=result.image;
      if (png.length<24 || png.subarray(0,8).toString('hex')!=='89504e470d0a1a0a' ||
          png.toString('ascii',12,16)!=='IHDR') throw Error('ComfyUI returned a file without a PNG header.');
      const width=png.readUInt32BE(16), height=png.readUInt32BE(20);
      await mkdir(folder, { recursive: true });
      const name = new Date().toISOString().replace(/[:.]/g, '-') + '-' + brief.seed + '.png';
      const file = join(folder, name);
      await writeFile(file, result.image);
      const entry = { file, name, prompt: brief.prompt, width, height, seed: brief.seed, seconds: result.seconds, generator };
      await onGenerated?.(entry);
      return {
        data: { saved: name, generator, references: referenceNote,
          style: style === 'lock' ? 'Art style locked to the reference, as the user asked.' : style === 'new' ? 'New art style from the brief; the character identity comes from the reference.' : style ? 'Art style kept from the reference.' : undefined,
          removed: removedWording.length ? 'Removed from your brief because the reference image defines it: ' + removedWording.join(' | ') + '. Do not add it back when regenerating.' : undefined,
          width, height, seed: brief.seed, seconds: result.seconds,
          gpu: handoff ? 'Gemma was unloaded during generation to free GPU memory.' : undefined,
          note: 'The image is now shown to the user and attached for you to check. Compare it with the request; if something is clearly wrong, call image_generate again with a corrected prompt.' },
        image: await preview(result.image)
      };
    }
  };
}
