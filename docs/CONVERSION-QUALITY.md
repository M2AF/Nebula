# Quality-preserving file processing

Nebula favors fidelity over small files and speed. This does not reconstruct detail missing from a source, and changing formats can have unavoidable losses.

## Image pipeline

- Recognized inputs already in the requested format are copied byte-for-byte when no explicit re-encoding is requested. This preserves their original compressed data and metadata. Supported signatures include PNG, JPEG, WebP, GIF, BMP, TIFF, WAV, FLAC, MP3 and PDF; other files use the converter's normal format detection.
- Static PNG/JPEG/WebP/BMP/TIFF conversions to PNG/JPEG/WebP/BMP/TIFF use a direct ImageMagick route rather than multiple intermediate formats or a browser canvas. There is no implicit resize or color-profile stripping. Metadata support still depends on the target format.
- WebP defaults to lossless encoding with alpha quality 100 and exact transparent RGB enabled. PNG keeps RGBA. The automated 8-bit PNG→WebP→PNG test compares every RGBA byte, including semi-transparent and invisible color values.
- JPEG uses quality 100 and full chroma sampling, but remains lossy. If an image is transparent, Nebula asks for PNG/WebP or an explicit background such as `Convert to JPEG flatten on white`. It never silently substitutes a background.
- An upscale-and-convert job retains its upscaled PNG master as an additional output. Later exports can start from that master instead of repeatedly decoding a lossy export. The original source is also preserved.
- SpriteLift is an 8-bit RGBA engine. Higher-depth PNG inputs are refused rather than silently reduced to 8 bits. The direct image route likewise refuses precision reductions it detects. Same-format byte copies retain high-depth originals unchanged.
- Animated/multipage images are not silently flattened by the static image route. Frame extraction or a separate animation-preserving workflow is required.

Default SpriteLift Crisp changes transparent contours; it is not pixel-exact geometric repetition. Ask for `nearest` when source-pixel replication is intended. Linear/Mitchell/Lanczos intentionally interpolate colors. Upscaling increases dimensions and does not recover missing real detail.

## Other file types

The generic graph receives quality 100 where the selected handler supports it; MP3/AAC/Opus/OGG routes request a high audio bitrate where supported. These settings do not make lossy codecs lossless. Replies call out known lossy audio/image targets and explain that video/container routes may re-encode. There is no universal guarantee for document formatting, metadata, color depth or video stream preservation across arbitrary formats. For audio, choose WAV/FLAC when another lossy generation is unacceptable. Converting previously lossy content to a lossless container does not restore discarded information.

Output records retain encoding/route metadata where known. Exact byte-copy, lossless image encoding, upscaled master, and best-available generic conversion are distinct outcomes. Files are never overwritten.

Evidence: `conversion-quality.test.mjs`, `spritelift.test.mjs`, and `NEBULA_QUALITY_CHECK=1 node upscaler-check.mjs`. The latter exercises the actual Assistant with the models disabled, native file drop, pixel comparisons, master retention, JPEG background handling, same-format copies, collisions and reload persistence. Set `NEBULA_UPSCALER_EXECUTABLE` to exercise the packaged application.
