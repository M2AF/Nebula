# Assistant background removal

Open the robot Assistant panel, drop a PNG/JPEG/WebP image or use Add files, then ask:

- Remove the background.
- Remove background and upscale 2x nearest.
- Remove background, upscale 2x nearest and convert to lossless WebP.
- Remove background and refine edges.

This is a direct local image job. The CPU Assistant model can remain disabled; Smart/Fast/Qwen are not involved. Default removal uses rembg 2.0.88 with BiRefNet-General-Lite on CPU. Refine edges requests optional alpha matting/foreground-color recovery, which can be much slower. The regular soft-mask mode preserves source RGB values and changes alpha; matting intentionally adjusts edge colors. Neither mode guarantees semantic segmentation accuracy.

The original is preserved. RGB ICC profiles are retained on the cutout and color-managed to sRGB for previews. Cutouts retain their original dimensions (with EXIF orientation honored) and use lossless PNG. For subsequent upscaling or conversion, the cutout PNG is retained as a master; upscale-and-convert also retains the upscaled PNG master. Existing lossless WebP/exact-alpha encoding and explicit JPEG-flatten requirements still apply.

Outputs are saved to the existing Documents/Nebula/converted file outputs location, with collision-safe names. Each result offers a Preview showing the cutout on light and dark backgrounds. These composites are only previews: exported PNG/WebP keep transparency. Preview files are held in the app profile's converted-previews cache, retained with the last 1000 output records.

Inputs are limited to 12 MiB and 4,194,304 pixels per image, up to 10 files. Static 8-bit PNG, JPEG and WebP are accepted. Animated, CMYK/unsupported color-profile modes and higher-depth PNG inputs are refused rather than silently flattened or reduced. Existing transparent pixels stay transparent, and the new mask cannot increase the source alpha. Upscaling retains its separate SpriteLift limits and interpolation choices.

The isolated Python runtime is shared with Nebula's existing generated-image transparency tool, whose ISNet model/default behavior are retained. First use prepares dependencies and downloads the approximately 224 MB BiRefNet Lite model; processing subsequently stays local. The pinned rembg downloader checks its model checksum. One background job runs at a time; Stop/app close terminate the owned worker, and the model leaves memory when the worker exits. Runtime/model caches remain on disk.

## AMD check

An isolated Windows DirectML probe used the same BiRefNet Lite model and the user's 2048-square duck image. ONNX profiling recorded 41 DmlExecutionProvider nodes; mask alpha differed from CPU by at most 1/255 (mean absolute difference about 0.000029 alpha levels). This is a single-image compatibility check, not a performance benchmark or a shipped GPU backend. App processing remains CPU; the probe did not change its Python environment or hardware/model settings. Evidence: output/background-removal/amd-check.json and amd-profile*.json.

## Verification

background-removal.test.mjs covers routing, cancellation, empty-mask rejection, pipeline order, PNG masters, original retention, collisions, previews and reload. rembg-check.mjs uses the user's real duck image through native drop and Add files with the CPU assistant disabled; checks shirt/corner alpha, exact source RGB, dimensions, original SHA256, previews, remove/upscale/WebP output and exact RGBA round-trip, cancellation and reload. Set NEBULA_PC_EXECUTABLE for the packaged app. Worker edge-case checks use deterministic masks for exact alpha multiplication plus animated/high-depth rejection; real inference is checked separately.
