---
name: imagegen
description: Generate or edit raster images from text and image references. Shape the user's intent into a clear production prompt, preserve requested details, and review the generated result. Use for photos, illustrations, concept art, mockups, logos, textures and transparent cutouts; not for code that processes images.
---

# Image generation

Adapted from Codex's imagegen skill for this harness's local Ollama + ComfyUI tools. This is instruction guidance, not an image model or an OpenAI connection.

## Local tools and limits

- Use the live `image_generate` schema. Current source supports prompt, aspect, optional seed/steps, use_references and keep_style. Do not invent masks, API keys, negative-prompt fields, quality flags or file controls. A running packaged version may differ; the exposed schema/result is authoritative.
- The current source passes attached image pixels through FLUX.2 Klein when its reference models are installed and reference mode is enabled. Imported workflows, disabled references or missing models can use a text-only path. Inspect the result's generator and references fields before stating which path ran. With real references, identify image roles and requested changes without contradicting the pixels; never claim identity or untouched pixels are guaranteed.
- The default workflow is Z-Image Turbo, with eight steps and zeroed negative conditioning. Write natural descriptive English. Keep avoid/preserve requirements in the planning brief; phrase the generation prompt positively where possible rather than inserting a negative tag list.
- Supported aspects: square, portrait, landscape, wide, tall. Keep defaults unless the request benefits from another aspect. Do not promise exact pixel dimensions, 4K, alpha transparency, inpainting or pixel-preserving edits without a tool/workflow that actually supports them.
- For a request requiring those unavailable features, explain the limitation before spending a generation. A descriptive recreation can be offered, but must not be presented as an exact edit.
- The harness handles GPU unloading, rendering, saving and returning a preview. Do not change runtime settings or launch model processes yourself.
- For transparent/no-background requests, follow `image-transparency`. The separate `image_remove_background`
  tool creates and verifies a PNG alpha channel; explicit transparent generation requests run it automatically
  after the existing generator. This is post-processing, not native alpha support in Z-Image/Klein.

## Interpret and prepare

1. Distinguish a new image, a new image guided by references, and an edit preserving an existing image. Label multiple references by index and role: subject, style, composition or edit target.
2. Preserve the user's subjects, counts, colors, exact text, framing and requested changes. Normalize a detailed request; do not expand it with invented characters, props, branding, slogans or story beats. For a vague request add only details that materially support the intent.
3. For reference-heavy requests, load `image-reference-analysis` with `skill_load`. For complex prompts or a specialized asset, read `references/prompting.md` using `skill_read_file` with name `imagegen`.
4. Form a concise brief using only useful fields: intended use; primary request; reference roles; scene; subject; style/medium; composition; lighting; palette/materials; verbatim text; preserve; change; avoid. These are planning labels, not tool arguments.
5. Translate the brief into one concrete visual description, within the tool's 4,000-character limit. Include exact lettering in quotes with its placement and typography. Ask a question only when an unresolved detail blocks success.

## Generate and review

1. Call `image_generate` with the description and appropriate aspect. For prompt-writing-only requests, return the prompt without generating.
2. Inspect the actual returned preview against the original request. Use `image-output-review` for a detailed comparison. Never infer success solely from the tool completing.
3. If a material error is fixable, change one thing in the prompt, repeat critical preserve constraints, and reuse the seed when available. A fixed seed helps comparison; it does not guarantee unchanged composition. Allow at most two corrective retries, then explain any remaining mismatch.
4. For multiple requested assets, keep identity, palette and style consistent and generate one at a time. Complete the requested set; the retry limit applies per asset, not to the set size.
5. Reply with the actual image result and a short note about material choices or remaining limits. The harness displays the brief under the image. Only report paths or technical properties confirmed by tool results; never claim an asset was copied into a project merely because it appears in chat.

## Useful companion skills

- `image-reference-analysis`: visible details, reference roles and preserve/change lists.
- `image-output-review`: request-based visual QA and bounded corrective prompts.
- Existing specialized library skills, only when relevant: `nft-trait-fitting` and `nft-layer-art-skill` for measured layer fitting/compositing, `sprite-sheet-workflow` for animation grids, `magic-money-art-themes` for that wallet's complete skins. Check their required tools before following execution instructions.

Source: local Codex `.system/imagegen/SKILL.md` and its prompting reference. Prompting principles are retained; OpenAI-only execution paths are replaced with the harness's actual local interface.
