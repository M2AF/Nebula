// Gemma's hands in Margin Photoshoot: everything the editor's buttons and tools do, as photo_* tools.
// Edits change the open design like a click would: one undo step each, unsaved until exported, so they run without
// a prompt (risk 'read', like Margin's md_ edits) and are left out in plan mode. Closing a design with unsaved edits
// asks the user. Exports are new files in the Files folder (or the chat folder) and never replace a file.
// Images are opened only from this chat's folder or the Files folder.
//
// `editor(op, args, timeoutMs)` reaches the Photoshoot frame in the window; `host` is the main-process PhotoshootHost.
import { readdir, realpath, stat } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { photoInputExtensions } from './photoshoot-host.mjs';
import { isProtected } from './pc-files.mjs';

const IMAGE = new RegExp('\\.(' + photoInputExtensions.join('|') + ')$', 'i');
const SKIP = new Set(['node_modules', '.git', 'dist', '.package-stage', '$RECYCLE.BIN']);
const inside = (root, path) => { const r = relative(root, path); return r === '' || (!!r && !r.startsWith('..' + sep) && r !== '..' && !isAbsolute(r)); };
const LONG = 300000;

const tab = { type: 'string', maxLength: 80, description: 'Design id (tab) from photo_state. Leave out for the design the user is looking at.' };
const layer = { type: 'string', maxLength: 120, description: 'Layer id (or exact name) from photo_state. Leave out for the selected layer.' };
const num = description => ({ type: 'number', description });
const color = description => ({ type: 'string', pattern: '^#[0-9a-fA-F]{6}$', description });
const props = {
  type: 'object', additionalProperties: true,
  description: 'Layer properties to set, in canvas pixels. Any layer: name, visible, locked, x, y, width, height, rotation (degrees), opacity (0-1), ' +
    'blend (normal, multiply, screen, overlay, darken, lighten, color-dodge, color-burn, hard-light, soft-light, difference, exclusion, hue, saturation, color, luminosity), flipX, flipY. ' +
    'Photo/drawing: adjust {brightness -100..100, exposure -100..100, contrast -100..100, saturation -100..100, hue -180..180, warmth -100..100, blur 0..50, vignette 0..100, grayscale 0..100} (only the keys given change), ' +
    'filter (original, vivid, warm, cool, bright, drama, fade, vintage, mono, noir, pop, dream), crop {left, top, right, bottom} as fractions 0-0.95 of the photo. ' +
    'Text: text, font (Inter, Georgia, Segoe UI, Impact, Courier New, Comic Sans MS, Brush Script MT, Trebuchet MS), size, color (#rrggbb), weight (100-900), italic, align (left, center, right), shadow, lineHeight. ' +
    'Shape: shape (rect, ellipse, triangle, line, star, polygon, arrow, pill), fill (#rrggbb or "none" for transparent), stroke (#rrggbb), strokeWidth, radius.'
};

export function photoshootAgentTools({ editor, host, folder = '', filesRoot = '', approve, planOnly = false, allowPcFiles = false }) {
  const roots = () => [folder, filesRoot].filter(Boolean).map(r => resolve(r));
  let queue = Promise.resolve();
  const serial = fn => { const next = queue.then(fn, fn); queue = next.catch(() => {}); return next; };
  const where = path => { for (const root of roots()) if (inside(root, path)) return relative(root, path) || basename(path); return basename(path); };
  const ask = async (title, detail) => {
    const allowed = await approve({ name: 'photo_change', args: {}, risk: 'write', title, detail, undoable: false, alwaysAsk: true });
    if (!allowed) throw Error('The user declined this. Do not retry it; ask the user how to proceed.');
  };
  async function allowedPath(path) {
    const bases = roots();
    if (!bases.length) throw Error('No folder is open in this chat. Ask the user to open the photo in Photoshoot or choose a folder.');
    const candidates = isAbsolute(path) ? [resolve(path)] : bases.map(root => resolve(root, path));
    for (const candidate of candidates) {
      let real; try { real = await realpath(candidate); } catch { continue; }
      if (!IMAGE.test(real)) throw Error('Choose an image (' + photoInputExtensions.join(', ') + ').');
      for (const root of bases) { let realRoot = root; try { realRoot = await realpath(root); } catch {} if (inside(realRoot, real)) return real; }
      if (allowPcFiles && isAbsolute(path) && approve) {
        if (isProtected(real)) throw Error('Refusing to open a protected secret file.');
        await ask('Open ' + basename(real) + ' in Margin Photoshoot?', 'Allow the assistant to open this PC image in Margin Photoshoot for viewing:\n' + real);
        return real;
      }
      throw Error('That image is outside this chat\'s folder and the Files folder. Ask the user to open it in Photoshoot.');
    }
    throw Error('Image not found: ' + path + '. Use photo_files to see available images.');
  }
  async function listImages() {
    const found = [];
    const walk = async (root, dir, depth) => {
      if (found.length >= 200 || depth > 4) return;
      let entries; try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        if (found.length >= 200) return;
        const path = join(dir, entry.name);
        if (entry.isDirectory()) { if (!SKIP.has(entry.name) && !entry.name.startsWith('.')) await walk(root, path, depth + 1); }
        else if (entry.isFile() && IMAGE.test(entry.name)) { const info = await stat(path).catch(() => null); found.push({ file: relative(root, path), sizeKB: info ? Math.round(info.size / 1024) : null }); }
      }
    };
    for (const root of roots()) await walk(root, root, 0);
    return found;
  }
  const call = (op, args, timeout) => editor(op, args, timeout);

  // [name, description, properties, run, required, edits]
  const definitions = [
    ['photo_state', 'See what is open in Margin Photoshoot: every design (tab id, name, size, unsaved state) and the current design\'s layers top-first with all their settings. catalog true adds the filter, preset, font, blend mode and format lists.', {
      tab, catalog: { type: 'boolean', description: 'Include the lists of filters, size presets, crop ratios, fonts, blend modes, shapes and export formats.' }
    }, async args => ({ data: await call('state', args) })],
    ['photo_view', 'Look at a design: returns a picture of the whole canvas (transparent areas shown white) so you can check your edits.', {
      tab, max_side: { type: 'integer', minimum: 256, maximum: 2048, description: 'Longest side of the picture in pixels (default 1024).' }
    }, async args => {
      const r = await call('render', { tab: args.tab, preview: true, maxSide: args.max_side || 1024, quality: 0.85 });
      return { data: { tab: r.tab, canvas: 'The picture shows the full canvas scaled to ' + r.width + ' × ' + r.height + '. Layer coordinates are in canvas pixels; use photo_state for them.', transparentAreas: r.transparent }, image: Buffer.from(r.bytes) };
    }],
    ['photo_files', 'List the images (PNG, JPEG, WebP, GIF, BMP, AVIF) in this chat\'s folder and the Files folder that photo_open can open.', {}, async () => ({ data: { files: await listImages() } })],
    ['photo_pick_color', 'Read the colour of the finished design at a canvas pixel (like the eyedropper).', {
      tab, x: num('Canvas x in pixels.'), y: num('Canvas y in pixels.')
    }, async args => ({ data: await call('pickColor', args) }), ['x', 'y']],
    ['photo_colors', 'List colours: the main colour families detected in a photo layer (smart colour) and the flat colours used by text, shapes and the background.', {
      tab, layer
    }, async args => ({ data: await call('colors', args) })],
    ['photo_open', 'Open an image from this chat\'s folder or the Files folder in Photoshoot: as a new design, or with as_layer true as a new layer on the current design.', {
      path: { type: 'string', minLength: 1, maxLength: 1000, description: 'Image path, relative to the chat folder or the Files folder.' },
      as_layer: { type: 'boolean', description: 'Add it as a layer on the open design instead of opening a new design.' }, tab
    }, async args => {
      const file = await host.readImage(await allowedPath(args.path));
      return { data: await call('open', { files: [file], asLayer: !!args.as_layer, tab: args.tab }, LONG) };
    }, ['path'], true],
    ['photo_new', 'Start a new blank design, from a size preset (ig-post, ig-portrait, story, yt-thumb, hd, x-post, fb-cover, a4) or a width and height.', {
      preset: { type: 'string', description: 'Size preset id.' }, width: { type: 'integer', minimum: 1, maximum: 32767 }, height: { type: 'integer', minimum: 1, maximum: 32767 },
      background: { type: 'string', description: 'Background colour #rrggbb, or "transparent" (default white).' }, name: { type: 'string', maxLength: 120 }
    }, async args => ({ data: await call('newDesign', args) }), [], true],
    ['photo_tab', 'Switch to, rename or close an open design. Closing one with unsaved edits needs discard true and asks the user.', {
      tab, action: { type: 'string', enum: ['switch', 'rename', 'close'] }, name: { type: 'string', maxLength: 120, description: 'New name (rename).' },
      discard: { type: 'boolean', description: 'Close even though it has unsaved edits (asks the user).' }
    }, async args => {
      if (args.action === 'close') {
        const info = await call('tab', { tab: args.tab, action: 'info' });
        if (info.dirty && !args.discard) throw Error(info.name + ' has unsaved edits. Export it with photo_export, or close with discard true.');
        if (info.dirty) await ask('Close ' + info.name + ' without exporting?', 'Its unsaved edits in Photoshoot are discarded.');
        return { data: await call('tab', { tab: info.tab, action: 'close' }) };
      }
      return { data: await call('tab', args) };
    }, ['action'], true],
    ['photo_add_text', 'Add a text layer, centred at x, y (default: canvas centre). Style it with props or later with photo_edit_layer.', {
      tab, text: { type: 'string', minLength: 1, maxLength: 5000 }, preset: { type: 'string', enum: ['heading', 'subheading', 'body'], description: 'Starting size and weight (default body).' },
      x: num('Centre x in canvas pixels.'), y: num('Centre y in canvas pixels.'), props
    }, async args => ({ data: await call('addText', args) }), ['text'], true],
    ['photo_add_shape', 'Add a shape layer (rect, ellipse, triangle, line). x, y is the top-left corner; leave them out to centre it.', {
      tab, shape: { type: 'string', enum: ['rect', 'ellipse', 'triangle', 'line'] }, x: num('Left in canvas pixels.'), y: num('Top in canvas pixels.'),
      width: num('Width in canvas pixels.'), height: num('Height in canvas pixels.'), props
    }, async args => ({ data: await call('addShape', args) }), ['shape'], true],
    ['photo_edit_layer', 'Change any setting of a layer: position, size, rotation, opacity, blend mode, visibility, lock, name, flips, adjustments, filter, layer crop, text and font, or shape colours. One undo step.', {
      tab, layer, props
    }, async args => ({ data: await call('editLayer', args) }), ['props'], true],
    ['photo_layer_action', 'Do something to a layer: select, deselect, duplicate, delete, forward, backward, front, back, to-index (value = index, 0 is the bottom), align (value: left, right, top, bottom, center, center-horizontal, center-vertical), fit, fill (scale to the canvas), rotate-left, rotate-right, flip-horizontal, flip-vertical, auto-enhance, reset (clear edits).', {
      tab, layer, action: { type: 'string', enum: ['select', 'deselect', 'duplicate', 'delete', 'forward', 'backward', 'front', 'back', 'to-index', 'align', 'fit', 'fill', 'rotate-left', 'rotate-right', 'flip-horizontal', 'flip-vertical', 'auto-enhance', 'reset'] },
      value: { type: ['string', 'number'], description: 'For align or to-index.' }
    }, async args => ({ data: await call('layerAction', args) }), ['action'], true],
    ['photo_canvas', 'Change the canvas. resize: new width/height or preset; mode center keeps photos that fill the canvas filling it, mode scale scales every layer. crop: a rectangle (x, y, width, height in canvas pixels) or a ratio (free, original, 1:1, 4:5, 3:2, 16:9, 9:16) centred. background: #rrggbb or "transparent".', {
      tab, action: { type: 'string', enum: ['resize', 'crop', 'background'] }, width: num('Pixels.'), height: num('Pixels.'), preset: { type: 'string' },
      mode: { type: 'string', enum: ['center', 'scale'] }, x: num('Crop left.'), y: num('Crop top.'), ratio: { type: 'string' }, background: { type: 'string' }
    }, async args => ({ data: await call('canvas', args) }), ['action'], true],
    ['photo_paint', 'Paint or erase with the brush. Each stroke is a list of [x, y] canvas points joined by a round brush. Without layer it paints on a new drawing layer; erase needs a photo or drawing layer. Each stroke is one undo step.', {
      tab, layer, strokes: { type: 'array', minItems: 1, maxItems: 200, items: { type: 'array', minItems: 1, maxItems: 2000, items: { type: 'array', minItems: 2, maxItems: 2, items: { type: 'number' } } } },
      size: num('Brush diameter in canvas pixels (1-400).'), color: color('Brush colour #rrggbb.'), opacity: num('0.05-1.'), erase: { type: 'boolean' }
    }, async args => ({ data: await call('paint', args) }), ['strokes'], true],
    ['photo_recolor', 'Smart colour. scope layer (default): on a photo, each change {from, to} recolours the detected colour family nearest to from, keeping shading (use photo_colors for the colours); reset true restores the photo colours; on text or a shape it sets the colour. scope design: replaces a flat colour everywhere in text, shapes and the background.', {
      tab, layer, changes: { type: 'array', maxItems: 12, items: { type: 'object', additionalProperties: false, properties: { from: color('Colour to change #rrggbb.'), to: color('New colour #rrggbb.') }, required: ['from', 'to'] } },
      reset: { type: 'boolean' }, scope: { type: 'string', enum: ['layer', 'design'] }
    }, async args => ({ data: await call('recolor', args, LONG) }), [], true],
    ['photo_remove_background', 'Remove the background of a photo layer on this computer, keeping the subject. Undo brings it back. The first use may download its model.', {
      tab, layer
    }, async args => ({ data: await call('removeBackground', args, LONG) }), [], true],
    ['photo_history', 'Undo or redo the last edits (yours or the user\'s) in a design.', {
      tab, action: { type: 'string', enum: ['undo', 'redo'] }, steps: { type: 'integer', minimum: 1, maximum: 80 }
    }, async args => ({ data: await call('history', args) }), ['action'], true],
    ['photo_export', 'Export a design as a new image file (never replaces a file) in the Files folder, or in this chat\'s folder with folder "chat". Formats: png, jpg, webp, tiff, bmp, pdf.', {
      tab, format: { type: 'string', enum: ['png', 'jpg', 'webp', 'tiff', 'bmp', 'pdf'] }, name: { type: 'string', maxLength: 120, description: 'File name without extension (default: the design name).' },
      quality: { type: 'number', minimum: 0.1, maximum: 1, description: 'JPEG/WebP quality (default 0.92).' }, scale: { type: 'number', minimum: 0.05, maximum: 4, description: 'Size multiplier (default 1).' },
      folder: { type: 'string', enum: ['files', 'chat'] }
    }, async args => {
      const format = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', tiff: 'image/tiff', bmp: 'image/bmp', pdf: 'application/pdf' }[args.format || 'png'];
      const target = args.folder === 'chat' ? folder : filesRoot;
      if (!target) throw Error(args.folder === 'chat' ? 'No folder is open in this chat. Export to the Files folder instead.' : 'The Files folder is not available.');
      const r = await call('render', { tab: args.tab, format, quality: args.quality ?? 0.92, scale: args.scale ?? 1 }, LONG);
      const saved = await host.saveCopy({ name: args.name || r.name.replace(/\.[^.]+$/, ''), format, bytes: r.bytes, folder: target });
      await call('exported', { tab: r.tab });
      return { savedPath:saved.path, data: { saved: where(saved.path), folder: args.folder === 'chat' ? 'chat folder' : 'Files', width: r.width, height: r.height, sizeKB: Math.round(saved.bytes / 1024) } };
    }, [], true],
    ['photo_ui', 'Change what the user sees in Photoshoot: the active tool (move, crop, brush, eraser, text, eyedropper, hand, zoom), a panel (edit, adjust, filters, text, elements, resize, layers), the zoom (number or "fit"), or the brush settings.', {
      tool: { type: 'string' }, panel: { type: 'string' }, show: { type: 'boolean', description: 'Show (default) or hide the panel.' }, zoom: { type: ['number', 'string'] },
      brush: { type: 'object', additionalProperties: false, properties: { size: { type: 'number' }, color: { type: 'string' }, opacity: { type: 'number' } } }
    }, async args => {
      let ui = await call('ui', { tool: args.tool, panel: args.panel, show: args.show, zoom: args.zoom });
      if (args.brush) ui = { ...ui, brush: await call('brush', args.brush) };
      return { data: ui };
    }, [], true]
  ];
  return definitions.filter(([, , , , , edits]) => !(planOnly && edits)).map(([name, description, properties, run, required = [], edits = false]) => ({
    risk: 'read',
    definition: { type: 'function', function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } } },
    run: args => serial(() => run(args ?? {}))
  }));
}
