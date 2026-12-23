"""Bounded local PNG alpha inspection and CPU segmentation/matting. Originals are never written."""
import json
import sys
import warnings

from PIL import Image, ImageOps, ImageChops

# Large camera and design files are normal input. Pillow still raises a DecompressionBombError above twice this.
Image.MAX_IMAGE_PIXELS = 100 * 1000 * 1000
# Quality first: alpha matting with foreground color recovery runs at full resolution up to 20 MP (measured on
# a 32 GB PC: 17 MP took about 12 s at about 10 GB peak; 49 MP reached 26 GB). Larger images are matted on a
# 20 MP working copy and the refined alpha is scaled back to full resolution.
MATTING_MAX_PIXELS = 20 * 1000 * 1000
warnings.simplefilter('error', Image.DecompressionBombWarning)


def alpha_info(image):
    alpha = image.convert('RGBA').getchannel('A')
    histogram = alpha.histogram()
    total = image.width * image.height
    return {
        'width': image.width, 'height': image.height,
        'transparent_pixels': histogram[0],
        'partial_pixels': sum(histogram[1:255]),
        'opaque_pixels': histogram[255],
        'transparent_fraction': round(histogram[0] / total, 6),
        'has_transparency': sum(histogram[:255]) > 0,
        'has_visible_content': sum(histogram[1:]) > 0,
    }


def review_preview(image, path):
    """Show identical pixels on light and dark; these backgrounds never enter the exported PNG."""
    small = image.copy()
    if image.info.get('icc_profile'):
        from PIL import ImageCms
        from io import BytesIO
        small = ImageCms.profileToProfile(small, ImageCms.ImageCmsProfile(BytesIO(image.info['icc_profile'])), ImageCms.createProfile('sRGB'), outputMode='RGBA')
    small.thumbnail((384, 384), Image.Resampling.LANCZOS)
    canvas = Image.new('RGB', (small.width * 2, small.height))
    for index, color in enumerate(('#f4f4f4', '#20242c')):
        pane = Image.new('RGBA', small.size, color)
        pane.alpha_composite(small)
        canvas.paste(pane.convert('RGB'), (index * small.width, 0))
    canvas.save(path, 'PNG')


def main(action, source, output, preview, edge_mode):
    if action not in ('inspect', 'remove', 'remove-explicit') or edge_mode not in ('matting', 'mask'):
        raise ValueError('Invalid background operation.')
    with open(source, 'rb') as stream:
        header = stream.read(25)
    if header[:8] == b'\x89PNG\r\n\x1a\n' and len(header) > 24 and header[24] > 8:
        raise ValueError('Background removal supports 8-bit images; high-depth PNG originals are not reduced silently.')
    try:
        opened = Image.open(source)
    except (Image.DecompressionBombWarning, Image.DecompressionBombError):
        raise ValueError('Background removal supports images up to 100 megapixels; use a smaller copy of this image.')
    with opened:
        if opened.format not in ('PNG', 'JPEG', 'WEBP'):
            raise ValueError('Choose a PNG, JPEG or WebP image.')
        if opened.width * opened.height > Image.MAX_IMAGE_PIXELS:
            raise ValueError('Background removal supports images up to 100 megapixels; this one is ' + str(round(opened.width * opened.height / 1e6, 1)) + ' megapixels.')
        if getattr(opened, 'n_frames', 1) != 1:
            raise ValueError('Background removal requires a static image; animation is not flattened.')
        if opened.mode not in ('RGB', 'RGBA', 'P', 'L', 'LA') or opened.mode in ('L', 'LA') and opened.info.get('icc_profile'):
            raise ValueError('Use an 8-bit RGB/sRGB image; this color mode/profile is not reduced silently.')
        image = ImageOps.exif_transpose(opened).convert('RGBA')
        image.load()
    original_alpha = image.getchannel('A').copy()
    metadata = {key: image.info[key] for key in ('icc_profile', 'dpi', 'exif') if key in image.info}
    before = alpha_info(image)
    warnings_out = []
    if action == 'remove-explicit' and not before['has_visible_content']:
        raise ValueError('The input is entirely transparent. Original preserved.')
    model = 'birefnet-general-lite' if action == 'remove-explicit' else 'isnet-general-use'
    method = 'existing alpha preserved'
    # Existing partial alpha must not be flattened and re-segmented (especially clouds and smoke).
    if action == 'remove-explicit' or action == 'remove' and not before['has_transparency']:
        from rembg import new_session, remove
        session = new_session(model, providers=['CPUExecutionProvider'])
        # rembg may fall back silently when matting fails. Run it explicitly so the result is honest.
        inference_image = Image.new('RGBA', image.size, 'white')
        inference_image.alpha_composite(image)
        mask = remove(inference_image.convert('RGB'), session=session, only_mask=True)
        if edge_mode == 'matting':
            from rembg.bg import alpha_matting_cutout
            try:
                pixels = image.width * image.height
                if pixels > MATTING_MAX_PIXELS:
                    scale = (MATTING_MAX_PIXELS / pixels) ** 0.5
                    size = (max(1, round(image.width * scale)), max(1, round(image.height * scale)))
                    small = alpha_matting_cutout(image.resize(size, Image.Resampling.LANCZOS), mask.resize(size, Image.Resampling.LANCZOS), 240, 10, 10)
                    image.putalpha(small.getchannel('A').resize(image.size, Image.Resampling.LANCZOS))
                    method = model + ' segmentation + alpha matting at ' + str(size[0]) + 'x' + str(size[1]) + ', scaled to full size (CPU)'
                    warnings_out.append('Large image: edges were refined on a reduced copy and scaled up, without foreground color recovery. Inspect fine edges such as hair.')
                else:
                    image = alpha_matting_cutout(image, mask, 240, 10, 10)
                    method = model + ' segmentation + foreground color recovery + alpha matting (CPU)'
            except ValueError:
                image.putalpha(mask)
                method = model + ' soft segmentation mask (CPU)'
                warnings_out.append('Alpha matting could not find enough definite foreground/background; soft mask used. Inspect edges carefully.')
        else:
            image.putalpha(mask)
            method = model + ' soft segmentation mask (CPU)'
    if action == 'remove-explicit':
        image.putalpha(ImageChops.multiply(original_alpha, image.getchannel('A')))
    after = alpha_info(image)
    if action != 'inspect':
        if not after['has_transparency'] or not after['has_visible_content']:
            raise ValueError('No usable cutout: result is entirely opaque or empty. Original preserved; do not claim transparency.')
        if after['transparent_fraction'] < 0.01:
            warnings_out.append('Very little fully transparent space was found; inspect whether the background was actually removed.')
        image.save(output, 'PNG', **metadata)
    image.info.update(metadata)
    review_preview(image, preview)
    return {'ok': True, **after, 'model': model, 'method': method, 'warnings': warnings_out,
            'note': 'Alpha is verified numerically, not semantic cutout accuracy. Review both light (left) and dark (right) composites; smoke, glass and nebulae may need specialized matting.'}


if __name__ == '__main__':
    try:
        print(json.dumps(main(*sys.argv[1:])))
    except Exception as error:
        print(json.dumps({'ok': False, 'error': str(error)}))
        sys.exit(1)
