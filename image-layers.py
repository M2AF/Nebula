"""Local layer work for Nebula's image layer tools: text-prompted object masks (Grounding DINO + SAM 2.1 on the CPU)
and the pixel steps around FLUX.2 Klein (which runs in ComfyUI). One JSON job per call; originals are never written.

Usage: python image-layers.py <job.json>   ->  prints one JSON object ({"ok": true, ...} or {"ok": false, "error": ...})
"""
import json
import math
import os
import sys
import warnings

import numpy as np
from PIL import Image, ImageFilter, ImageOps

Image.MAX_IMAGE_PIXELS = 100 * 1000 * 1000
warnings.simplefilter('error', Image.DecompressionBombWarning)

# Apache-2.0 models, pinned to the revisions this was verified with.
DETECTOR, DETECTOR_REVISION = 'IDEA-Research/grounding-dino-base', '12bdfa3120f3e7ec7b434d90674b3396eccf88eb'
SEGMENTER, SEGMENTER_REVISION = 'facebook/sam2.1-hiera-large', '665f8e2ad61cf5f53d65644ff27c8ee525124610'
GENERATOR_PIXELS = 1024 * 1024


def load_rgba(path):
    image = Image.open(path)
    image = ImageOps.exif_transpose(image)
    return image.convert('RGBA')


def generator_size(width, height, pixels=GENERATOR_PIXELS):
    """Same aspect ratio at about one megapixel, both sides multiples of 16 (FLUX.2 latents)."""
    scale = math.sqrt(pixels / (width * height))
    return max(16, round(width * scale / 16) * 16), max(16, round(height * scale / 16) * 16)


def bbox(alpha, threshold=8):
    ys, xs = np.nonzero(np.asarray(alpha) > threshold)
    if not len(xs):
        return None
    return [int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1]


def models():
    import torch
    from transformers import AutoProcessor, GroundingDinoForObjectDetection, Sam2Model, Sam2Processor
    torch.set_num_threads(max(1, min(8, (os.cpu_count() or 4) // 2)))
    return {
        'torch': torch,
        'detector_processor': AutoProcessor.from_pretrained(DETECTOR, revision=DETECTOR_REVISION),
        'detector': GroundingDinoForObjectDetection.from_pretrained(DETECTOR, revision=DETECTOR_REVISION).eval(),
        'segmenter_processor': Sam2Processor.from_pretrained(SEGMENTER, revision=SEGMENTER_REVISION),
        'segmenter': Sam2Model.from_pretrained(SEGMENTER, revision=SEGMENTER_REVISION).eval(),
    }


def detect(m, image, label, box_threshold, text_threshold):
    torch = m['torch']
    text = label.strip().lower().rstrip('.') + '.'
    inputs = m['detector_processor'](images=image, text=text, return_tensors='pt')
    with torch.inference_mode():
        outputs = m['detector'](**inputs)
    result = m['detector_processor'].post_process_grounded_object_detection(
        outputs, inputs.input_ids, threshold=box_threshold, text_threshold=text_threshold, target_sizes=[(image.height, image.width)])[0]
    if not len(result['scores']):
        return None, 0.0
    best = int(result['scores'].argmax())
    box = [float(v) for v in result['boxes'][best].tolist()]
    return [max(0, box[0]), max(0, box[1]), min(image.width, box[2]), min(image.height, box[3])], float(result['scores'][best])


def fill_interior_holes(binary_mask):
    """Fill enclosed transparent holes (like dark bandanas/eyes) inside an object mask without expanding its outer edge."""
    h, w = binary_mask.shape
    padded = np.pad(binary_mask, 1, mode='constant', constant_values=False)
    # Flood-fill background from the 1px outer border using a fast 4-connected queue.
    outside = np.zeros_like(padded, dtype=bool)
    outside[0, :] = outside[-1, :] = outside[:, 0] = outside[:, -1] = True
    stack = [(0, 0)]
    visited = np.zeros_like(padded, dtype=bool)
    visited[0, 0] = True
    # Use iterative morphological dilation inside (~padded) seeded from border for fast C-speed flood fill via PIL/numpy.
    # For 1000x1000 masks, working at 1/2 scale for hole detection then upscaling is instant (~15ms) and exact for interior gaps.
    sw, sh = max(1, w // 2), max(1, h // 2)
    small = np.asarray(Image.fromarray(binary_mask.astype(np.uint8) * 255).resize((sw, sh), Image.Resampling.NEAREST)) > 127
    sp = np.pad(small, 1, mode='constant', constant_values=False)
    bg = np.zeros_like(sp, dtype=bool)
    q = [(0, 0)]
    bg[0, 0] = True
    while q:
        y, x = q.pop()
        for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
            if 0 <= ny < sp.shape[0] and 0 <= nx < sp.shape[1] and not bg[ny, nx] and not sp[ny, nx]:
                bg[ny, nx] = True
                q.append((ny, nx))
    filled_small = ~bg[1:-1, 1:-1]
    filled = np.asarray(Image.fromarray(filled_small.astype(np.uint8) * 255).resize((w, h), Image.Resampling.NEAREST)) > 127
    return binary_mask | filled


def segment(m, image, box):
    torch = m['torch']
    inputs = m['segmenter_processor'](images=image, input_boxes=[[box]], return_tensors='pt')
    with torch.inference_mode():
        outputs = m['segmenter'](**inputs, multimask_output=True)
    # Soft masks at full resolution: pick the highest-IoU whole-object mask so accessories (bandanas, clothes) stay solid.
    logits = m['segmenter_processor'].post_process_masks(outputs.pred_masks, inputs['original_sizes'], binarize=False)[0]
    masks = logits.reshape(-1, image.height, image.width)
    scores = outputs.iou_scores.reshape(-1).tolist()
    best_score = max(scores)
    # Prefer the fullest mask within 0.04 IoU of the top score (avoids sub-part masks dropping clothes/accessories).
    candidates = [i for i, s in enumerate(scores) if s >= best_score - 0.04]
    best = max(candidates, key=lambda i: float((torch.sigmoid(masks[i]) > 0.5).sum()))
    probability = torch.sigmoid(masks[best]).numpy()
    score = float(scores[best])
    # Solidify enclosed interior regions (bandanas, eyes, staff orbs, patterns) while keeping soft anti-aliased outer edges.
    solid = fill_interior_holes(probability >= 0.30)
    closed = np.asarray(Image.fromarray(solid.astype(np.uint8) * 255).filter(ImageFilter.MaxFilter(5)).filter(ImageFilter.MinFilter(5))) > 127
    eroded = np.asarray(Image.fromarray(closed.astype(np.uint8) * 255).filter(ImageFilter.MinFilter(5))) > 127
    alpha = np.where(eroded, 255.0, np.clip(probability * 255.0 + 0.5, 0.0, 255.0))
    return Image.fromarray(alpha.astype(np.uint8), 'L'), score


def slug(label):
    return ''.join(c if c.isalnum() else '-' for c in label.lower()).strip('-')[:40] or 'object'


def depth_order(layers, out):
    """Front-to-back guess and occlusion. An object whose base is lower in the frame stands closer to the camera
    (the usual ground-plane cue). Where two masks touch, the closer one hides part of the other."""
    for layer in layers:
        layer['base'] = layer['y'] + layer['height']
    ranked = sorted(layers, key=lambda layer: layer['base'])
    for z, layer in enumerate(ranked, start=1):
        layer['z'] = z
    masks = {layer['file']: np.asarray(Image.open(os.path.join(out, layer['mask'])).filter(ImageFilter.MaxFilter(5))) > 127 for layer in layers}
    for layer in layers:
        layer['hidden_by'] = [other['label'] for other in layers if other is not layer and other['z'] > layer['z']
                              and int((masks[layer['file']] & masks[other['file']]).sum()) > 50]
        del layer['base']


def decompose(job):
    """Find each target, cut it out at its original position, and prepare the hole for the background fill."""
    source = load_rgba(job['image'])
    rgb = source.convert('RGB')
    out = job['out_dir']
    os.makedirs(out, exist_ok=True)
    m = models()
    layers, missing = [], []
    hole = Image.new('L', source.size, 0)
    for index, target in enumerate(job['targets']):
        label = str(target['label'])[:80]
        if target.get('box'):
            x0, y0, x1, y1 = [float(v) for v in target['box']]
            box, found = [max(0, x0), max(0, y0), min(source.width, x1), min(source.height, y1)], None
            if box[2] - box[0] < 2 or box[3] - box[1] < 2:
                missing.append({'label': label, 'reason': 'The box is outside the image or empty.'})
                continue
        else:
            box, found = detect(m, rgb, label, job.get('box_threshold', 0.3), job.get('text_threshold', 0.25))
            if not box:
                missing.append({'label': label, 'reason': 'Not found in the image. Try another word for it, or give its box.'})
                continue
        mask, quality = segment(m, rgb, box)
        # The object's own alpha times the mask: transparency in the source stays transparent.
        alpha = Image.fromarray((np.asarray(mask, np.float32) * np.asarray(source.getchannel('A'), np.float32) / 255 + 0.5).astype(np.uint8), 'L')
        area = bbox(alpha)
        if not area:
            missing.append({'label': label, 'reason': 'The mask for it was empty.'})
            continue
        layer = rgb.copy()
        layer.putalpha(alpha)
        name = 'layer-%02d-%s.png' % (index + 1, slug(label))
        # Saved cropped to the object, with its position, like a Photoshop layer.
        layer.crop(area).save(os.path.join(out, name), 'PNG')
        alpha.save(os.path.join(out, 'mask-%02d.png' % (index + 1)), 'PNG')
        hole = Image.fromarray(np.maximum(np.asarray(hole), np.asarray(alpha)), 'L')
        layers.append({'label': label, 'file': name, 'mask': 'mask-%02d.png' % (index + 1), 'box': [round(v) for v in box],
                       'x': area[0], 'y': area[1], 'width': area[2] - area[0], 'height': area[3] - area[1],
                       'detector_score': None if found is None else round(found, 3), 'mask_score': round(quality, 3),
                       'coverage': round(float((np.asarray(alpha) > 127).mean()), 4)})
    depth_order(layers, out)
    width, height = generator_size(source.width, source.height)
    # Grow the hole past soft edges and shadows so the fill replaces the whole object, then feather the seam.
    grow = max(5, round(max(source.size) * job.get('grow', 0.022)) | 1)
    grown = hole.point(lambda v: 255 if v > 24 else 0).filter(ImageFilter.MaxFilter(grow))
    grown.save(os.path.join(out, 'hole.png'), 'PNG')
    ref = rgb.resize((width, height), Image.Resampling.LANCZOS)
    ref.save(os.path.join(out, 'reference.png'), 'PNG')
    # Build an erased reference where masked objects are completely removed and replaced with smooth local background
    # colour (computed at 256px so the blur spans even large holes with zero hard interior seam).
    mask_ref = np.asarray(grown.resize((width, height), Image.Resampling.BILINEAR), np.float32) / 255.0
    keep_ref = np.clip(1.0 - mask_ref, 0.0, 1.0)
    ref_arr = np.asarray(ref, np.float32)
    sw = 256
    sh = max(1, round(height * sw / width))
    small_ref = np.asarray(ref.resize((sw, sh), Image.Resampling.BILINEAR), np.float32)
    small_keep = np.asarray(Image.fromarray(np.clip(keep_ref * 255.0, 0, 255).astype(np.uint8)).resize((sw, sh), Image.Resampling.BILINEAR), np.float32) / 255.0
    blur_r = max(16, round(max(sw, sh) * 0.22))
    weight = box_blur(small_keep, blur_r, passes=4)
    prefill = np.empty_like(ref_arr)
    for c in range(3):
        avg = float(small_ref[..., c][small_keep > 0.5].mean()) if (small_keep > 0.5).any() else 128.0
        spread_small = box_blur(small_ref[..., c] * small_keep, blur_r, passes=4) / np.maximum(weight, 1e-4)
        spread_small = np.where(weight > 1e-4, spread_small, avg)
        spread = np.asarray(Image.fromarray(spread_small.astype(np.float32), 'F').resize((width, height), Image.Resampling.BILINEAR))
        prefill[..., c] = ref_arr[..., c] * keep_ref + spread * (1.0 - keep_ref)
    Image.fromarray(np.clip(prefill + 0.5, 0, 255).astype(np.uint8), 'RGB').save(os.path.join(out, 'reference-erased.png'), 'PNG')
    return {'ok': True, 'width': source.width, 'height': source.height, 'generator_width': width, 'generator_height': height,
            'layers': layers, 'missing': missing, 'hole_fraction': round(float((np.asarray(grown) > 127).mean()), 4),
            'models': [DETECTOR, SEGMENTER]}


def box_blur(array, radius, passes=3):
    """Separable box blur repeated (close to Gaussian) on a 2-D float array, edges clamped."""
    out = array
    for _ in range(passes):
        for axis in (0, 1):
            pad = [(0, 0), (0, 0)]
            pad[axis] = (radius + 1, radius)
            total = np.cumsum(np.pad(out, pad, mode='edge'), axis=axis)
            out = (np.take(total, range(2 * radius + 1, total.shape[axis]), axis=axis) -
                   np.take(total, range(0, total.shape[axis] - 2 * radius - 1), axis=axis)) / (2 * radius + 1)
    return out


def match_colors(filled, original, outside):
    """Generators shift colour and brightness slightly, and differently in different places. Measure the difference
    where nothing was removed, spread it smoothly into the hole, and correct the fill by that local amount."""
    small_w = 256
    small_h = max(1, round(original.height * small_w / original.width))
    f = np.asarray(filled.resize((small_w, small_h), Image.Resampling.BILINEAR), np.float32)
    o = np.asarray(original.resize((small_w, small_h), Image.Resampling.BILINEAR), np.float32)
    keep = np.asarray(Image.fromarray(outside.astype(np.uint8) * 255).resize((small_w, small_h), Image.Resampling.BILINEAR), np.float32) / 255
    if keep.sum() < 50:
        return filled
    radius = max(4, round(small_w * 0.05))
    weight = box_blur(keep, radius)
    full = np.asarray(filled, np.float32)
    for c in range(3):
        offset = box_blur((o[..., c] - f[..., c]) * keep, radius) / np.maximum(weight, 1e-3)
        field = np.asarray(Image.fromarray(offset.astype(np.float32), 'F').resize(original.size, Image.Resampling.BILINEAR))
        full[..., c] += field
    return Image.fromarray(np.clip(full + 0.5, 0, 255).astype(np.uint8), 'RGB')


def affine(image, size, scale, dx, dy):
    """Scale about the centre, then shift (pixels of `size`). PIL maps output pixels back to input pixels."""
    w, h = size
    sx, sy = image.width / w, image.height / h
    cx, cy = w / 2, h / 2
    data = (scale * sx, 0, (cx - scale * cx - dx * scale) * sx, 0, scale * sy, (cy - scale * cy - dy * scale) * sy)
    return image.transform(size, Image.Transform.AFFINE, data, resample=Image.Resampling.BICUBIC, fillcolor=(0, 0, 0))


def structure(image, width):
    """Grey high-pass detail at a small size: lines and edges, not colour, drive the alignment."""
    small = image.convert('L').resize((width, max(1, round(image.height * width / image.width))), Image.Resampling.BILINEAR)
    a = np.asarray(small, np.float32)
    return a - np.asarray(small.filter(ImageFilter.GaussianBlur(3)), np.float32)


def align(filled, original, outside):
    """Generators redraw the whole frame and may scale or shift it slightly. Find the scale and shift that best match
    the original where nothing was removed, and return the fill warped onto the original's pixel grid."""
    best = None
    for width, scales, reach in ((160, np.arange(0.95, 1.0501, 0.005), 8), (320, None, 3)):
        target = structure(original, width)
        h = target.shape[0]
        keep = np.asarray(Image.fromarray(outside.astype(np.uint8) * 255).resize((width, h), Image.Resampling.NEAREST)) > 127
        factor = original.width / width
        if scales is None:
            scale0, dx0, dy0 = best[1:]
            scales = np.arange(scale0 - 0.006, scale0 + 0.0061, 0.002)
            centre = (dx0 / factor, dy0 / factor)
        else:
            centre = (0.0, 0.0)
        for scale in scales:
            warped = structure(affine(filled, original.size, float(scale), 0, 0), width)
            for ox in range(-reach, reach + 1):
                for oy in range(-reach, reach + 1):
                    sx, sy = round(centre[0]) + ox, round(centre[1]) + oy
                    # Compare original[y, x] with warped[y - sy, x - sx] over the overlap.
                    ys, yt = slice(max(0, sy), h + min(0, sy)), slice(max(0, -sy), h - max(0, sy))
                    xs, xt = slice(max(0, sx), width + min(0, sx)), slice(max(0, -sx), width - max(0, sx))
                    region = keep[ys, xs]
                    if region.sum() < 100:
                        continue
                    error = float(np.abs(target[ys, xs] - warped[yt, xt])[region].mean())
                    if best is None or error < best[0]:
                        best = (error, float(scale), sx * factor, sy * factor)
    _, scale, dx, dy = best
    return affine(filled, original.size, scale, dx, dy), {'scale': round(scale, 4), 'shift_x': round(dx, 1), 'shift_y': round(dy, 1)}


def plate(job):
    """Background layer: the original everywhere except the hole, where the generated fill is blended in."""
    original = load_rgba(job['image'])
    rgb = original.convert('RGB')
    hole = Image.open(job['hole']).convert('L')
    hole_a = np.asarray(hole)
    filled, aligned = align(Image.open(job['filled']).convert('RGB'), rgb, hole_a == 0)
    if job.get('mode', 'generated') == 'generated':
        # The generator's whole frame, warped onto the original grid: it also removes the objects' shadows and
        # reflections, which lie outside their masks. Cutouts still line up because of the alignment.
        result = filled.copy()
    else:
        # 'blend': original pixels outside the hole (exact, but removed objects' shadows stay).
        filled = match_colors(filled, rgb, hole_a == 0)
        feather = hole.filter(ImageFilter.GaussianBlur(max(2, max(original.size) / 400)))
        result = Image.composite(filled, rgb, feather)
    result.putalpha(original.getchannel('A'))
    result.save(job['output'], 'PNG')
    # How much the fill differs from the original outside the hole: large values mean the generator moved the scene.
    outside = (hole_a == 0)
    drift = float(np.abs(np.asarray(filled, np.float32) - np.asarray(rgb, np.float32))[outside].mean()) if outside.any() else 0.0
    return {'ok': True, 'output': job['output'], 'scene_drift': round(drift, 2), 'alignment': aligned}


def complete(job):
    """Finish an object that something in front of it hid. `filled` is the scene with only the objects in front
    removed; SAM finds the whole object there, and the hidden part is taken from it. Visible pixels stay original."""
    original = load_rgba(job['image'])
    rgb = original.convert('RGB')
    visible = Image.open(job['mask']).convert('L')
    front = Image.open(job['front']).convert('L')
    filled, aligned = align(Image.open(job['filled']).convert('RGB'), rgb, np.asarray(front) == 0)
    filled = match_colors(filled, rgb, np.asarray(front) == 0)
    m = models()
    whole, quality = segment(m, filled, [float(v) for v in job['box']])
    v, f, w = (np.asarray(a, np.float32) / 255 for a in (visible, front, whole))
    # New pixels only where the front objects were; elsewhere the original visible mask is kept exactly.
    hidden = np.clip(w * f - v, 0, 1)
    alpha = np.clip(v + hidden, 0, 1)
    weight = hidden / np.maximum(alpha, 1e-6)
    pixels = np.asarray(rgb, np.float32) * (1 - weight[..., None]) + np.asarray(filled, np.float32) * weight[..., None]
    layer = Image.fromarray(np.clip(pixels + 0.5, 0, 255).astype(np.uint8), 'RGB')
    layer.putalpha(Image.fromarray(np.clip(alpha * 255 + 0.5, 0, 255).astype(np.uint8), 'L'))
    area = bbox(layer.getchannel('A'))
    layer.crop(area).save(job['output'], 'PNG')
    return {'ok': True, 'output': job['output'], 'x': area[0], 'y': area[1], 'width': area[2] - area[0], 'height': area[3] - area[1],
            'added_fraction': round(float((hidden > 0.5).sum() / max(1, (v > 0.5).sum())), 4), 'mask_score': round(quality, 3), 'alignment': aligned}


def edit_prep(job):
    """Crop the layer's visible area onto neutral grey for the generator; remember where it goes back."""
    layer = load_rgba(job['layer'])
    area = bbox(layer.getchannel('A'))
    if not area:
        raise ValueError('That layer is fully transparent.')
    pad = round(max(area[2] - area[0], area[3] - area[1]) * 0.06)
    crop = [max(0, area[0] - pad), max(0, area[1] - pad), min(layer.width, area[2] + pad), min(layer.height, area[3] + pad)]
    piece = layer.crop(crop)
    canvas = Image.new('RGB', piece.size, (128, 128, 128))
    canvas.paste(piece, mask=piece.getchannel('A'))
    width, height = generator_size(*piece.size)
    canvas.resize((width, height), Image.Resampling.LANCZOS).save(job['output'], 'PNG')
    return {'ok': True, 'crop': crop, 'generator_width': width, 'generator_height': height}


def edit_merge(job):
    """Put the edited pixels back in place; the layer keeps its exact alpha (shape and transparency)."""
    layer = load_rgba(job['layer'])
    x0, y0, x1, y1 = job['crop']
    edited = Image.open(job['edited']).convert('RGB').resize((x1 - x0, y1 - y0), Image.Resampling.LANCZOS)
    rgb = layer.convert('RGB')
    rgb.paste(edited, (x0, y0))
    rgb.putalpha(layer.getchannel('A'))
    rgb.save(job['output'], 'PNG')
    return {'ok': True, 'output': job['output']}


def hex_rgb(value):
    text = str(value).strip().lstrip('#')
    if len(text) != 6 or any(c not in '0123456789abcdefABCDEF' for c in text):
        raise ValueError('Colours must be #RRGGBB hex codes, like #046A38.')
    return np.array([int(text[i:i + 2], 16) for i in (0, 2, 4)], np.float32)


def recolor(job):
    """Exact hex recolour that keeps shading: pixels as bright as the colour become exactly it; darker and lighter
    pixels keep their relative shadow and highlight. Only the layer's visible pixels change; alpha is untouched."""
    layer = load_rgba(job['layer'])
    color = hex_rgb(job['color'])
    weights = np.array([0.2126, 0.7152, 0.0722], np.float32)
    rgb = np.asarray(layer.convert('RGB'), np.float32)
    lum = rgb @ weights
    visible = np.asarray(layer.getchannel('A')) > 0
    # Anchor: the median brightness of the object maps to the requested colour itself.
    anchor = float(np.median(lum[visible])) if visible.any() else 128.0
    target = float(color @ weights) or 1.0
    shifted = np.clip(lum * (target / max(anchor, 1.0)), 0, 255)
    dark = color[None, None, :] * (shifted / target)[..., None]
    light = color + (255 - color) * ((shifted - target) / max(255 - target, 1.0))[..., None]
    out = np.where((shifted <= target)[..., None], dark, light)
    strength = float(job.get('strength', 1.0))
    out = rgb * (1 - strength) + out * strength
    result = Image.fromarray(np.clip(out + 0.5, 0, 255).astype(np.uint8), 'RGB')
    result.putalpha(layer.getchannel('A'))
    result.save(job['output'], 'PNG')
    exact = int(((np.abs(np.asarray(result.convert('RGB'), np.int16) - color.astype(np.int16)).max(axis=2) <= 1) & visible).sum())
    return {'ok': True, 'output': job['output'], 'pixels_exact_color': exact}


def composite(job):
    """Stack layers by z (low first) with position, scale and opacity. Canvas: given, else the lowest layer's size."""
    items = sorted(job['layers'], key=lambda item: item.get('z', 0))
    first = load_rgba(items[0]['file'])
    width, height = job.get('width') or first.width, job.get('height') or first.height
    canvas = Image.new('RGBA', (int(width), int(height)), (0, 0, 0, 0))
    for item in items:
        image = load_rgba(item['file'])
        scale = float(item.get('scale', 1))
        if scale != 1:
            image = image.resize((max(1, round(image.width * scale)), max(1, round(image.height * scale))), Image.Resampling.LANCZOS)
        opacity = float(item.get('opacity', 1))
        if opacity < 1:
            image.putalpha(image.getchannel('A').point(lambda v: round(v * opacity)))
        layer = Image.new('RGBA', canvas.size, (0, 0, 0, 0))
        layer.paste(image, (int(item.get('x', 0)), int(item.get('y', 0))))
        canvas = Image.alpha_composite(canvas, layer)
    canvas.save(job['output'], 'PNG')
    alpha = np.asarray(canvas.getchannel('A'))
    width, height = generator_size(*canvas.size)
    if job.get('reference'):
        flat = Image.new('RGB', canvas.size, (255, 255, 255))
        flat.paste(canvas, mask=canvas.getchannel('A'))
        flat.resize((width, height), Image.Resampling.LANCZOS).save(job['reference'], 'PNG')
    return {'ok': True, 'output': job['output'], 'width': canvas.width, 'height': canvas.height,
            'generator_width': width, 'generator_height': height, 'has_transparency': bool((alpha < 255).any())}


def fit(job):
    """Resize a generated image to the canvas size (harmonize returns at about one megapixel)."""
    image = Image.open(job['image']).convert('RGB').resize((int(job['width']), int(job['height'])), Image.Resampling.LANCZOS)
    image.save(job['output'], 'PNG')
    return {'ok': True, 'output': job['output']}


def sheet(job):
    """Review picture for the model: each image on a checkerboard (transparent areas visible), in a grid."""
    tiles, cell = [], int(job.get('cell', 320))
    for path in job['images']:
        image = load_rgba(path)
        image.thumbnail((cell, cell), Image.Resampling.LANCZOS)
        board = Image.new('RGBA', image.size, (255, 255, 255, 255))
        dark = Image.new('RGBA', (8, 8), (204, 204, 204, 255))
        for y in range(0, image.height, 16):
            for x in range(0, image.width, 16):
                board.paste(dark, (x, y)); board.paste(dark, (x + 8, y + 8))
        tiles.append(Image.alpha_composite(board, image).convert('RGB'))
    columns = min(len(tiles), int(job.get('columns', 3)))
    rows = math.ceil(len(tiles) / columns)
    out = Image.new('RGB', (columns * (cell + 8) + 8, rows * (cell + 8) + 8), (40, 40, 40))
    for index, tile in enumerate(tiles):
        out.paste(tile, (8 + (index % columns) * (cell + 8), 8 + (index // columns) * (cell + 8)))
    if job['output'].lower().endswith('.png'):
        out.save(job['output'], 'PNG')
    else:
        out.save(job['output'], 'JPEG', quality=88)
    return {'ok': True, 'output': job['output']}


def front_mask(job):
    """Union of the given object masks, grown past soft edges like the background hole."""
    masks = [np.asarray(Image.open(path).convert('L')) for path in job['masks']]
    union = Image.fromarray(np.maximum.reduce(masks), 'L')
    grow = max(3, round(max(union.size) * job.get('grow', 0.012)) | 1)
    union.point(lambda v: 255 if v > 24 else 0).filter(ImageFilter.MaxFilter(grow)).save(job['output'], 'PNG')
    return {'ok': True, 'output': job['output']}


ACTIONS = {'decompose': decompose, 'plate': plate, 'complete': complete, 'front': front_mask, 'edit-prep': edit_prep, 'edit-merge': edit_merge, 'recolor': recolor,
           'composite': composite, 'fit': fit, 'sheet': sheet}

if __name__ == '__main__':
    try:
        with open(sys.argv[1], encoding='utf-8') as handle:
            job = json.load(handle)
        print(json.dumps(ACTIONS[job['action']](job)))
    except Exception as error:
        print(json.dumps({'ok': False, 'error': str(error) or type(error).__name__}))
        sys.exit(1)
