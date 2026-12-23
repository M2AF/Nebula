---
name: image-transparency
description: Create genuinely transparent PNG cutouts or remove the background from existing photos. Use for transparent background, no background, background removal, background-free assets, transparent PNG and alpha-channel requests. Uses image_remove_background and numerical alpha verification.
---

# Transparent images

## New image

Use the existing `image_generate` tool and image-prompting guidance. Describe an isolated subject, fully inside
the frame with padding, against a simple contrasting studio backdrop. Describe only the user's subject and
style; do not add props or scenery. Never ask the image model to paint a checkerboard.

The local Z-Image/Klein generator does not produce native alpha. For an explicit transparent/no-background
request, the harness automatically runs separate CPU background removal after generation. The original is
kept, and the returned `saved` image is the new verified transparent PNG. Do not change the generator,
workflow, settings, models or GPU behavior. Do not run background removal a second time when the result
already says transparency was handled automatically.

## Existing photo or earlier generated image

Call `image_remove_background`. Default source is the first image attached to this message, otherwise the
latest saved image in this chat. Set `source` to `attachment:2`, an exact saved PNG name, or
`workspace:relative/path.png` when a different image is intended. Ask only if the intended subject/source
is ambiguous; do not generate a replacement for a photo the user wants cut out.

Default `edge_mode: "matting"` uses segmentation, foreground color recovery and alpha matting for fine
edges. Use `mask` for a graphic if matting damages sharp details. Processing uses a separate CPU runtime;
first use downloads dependencies/model. Never install into ComfyUI or request API keys for this tool.

## Verify and report

- Check `has_transparency`, `has_visible_content`, pixel counts and warnings. A PNG extension or a prompt
  mentioning transparency is not proof. `action: "inspect"` checks actual alpha without editing pixels.
- Inspect the returned review image: left is a light backdrop, right is dark. Look for missing subject
  detail, remaining background and colored halos. Those preview backdrops are not in the saved PNG.
- Real alpha does not prove correct subject extraction. Nebulae, smoke, glass and overlapping subjects may
  need specialized matting; preserve existing alpha and disclose visible losses rather than claiming perfection.
- Never delete black/white pixels or threshold brightness as a general removal method; that damages dark
  subject details and luminous clouds. Never claim native transparent generation from these local workflows.
- If removal fails, the original remains. Retry removal at most once with the other edge mode if appropriate,
  or explain the limitation. Do not spend another image generation to fix a background-removal failure.
## Version and result checks

Inspect the current image tool and removal result before promising automatic alpha processing. If the active workflow changes, verify whether it produces native alpha, invokes postprocessing or returns an opaque image. Use actual has_transparency/has_visible_content and output-path fields; a previous request's successful removal does not prove this output. Preserve sources and avoid installing another runtime or reprocessing an already verified result.
