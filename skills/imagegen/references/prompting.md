# Prompt shaping and asset guidance

Adapted from Codex imagegen prompting guidance for local ComfyUI generation.

## Specificity and composition

For a precise request, retain its details and organize them. For a broad request, add practical framing, light, material or intended-use cues only when helpful. Do not invent extra subjects, slogans, palettes or narrative. Avoid arbitrary left/right placement unless required by the user or surrounding layout.

Describe scene/backdrop, subject, key details and visible constraints in coherent sentences. Put the most important subject early. Camera and lens language is useful for photography; it need not appear in illustrations. Translate vague quality terms into visible features rather than adding strings such as "masterpiece, best quality, 8k".

## References and edits

Distinguish edit targets from subject, style and composition references. With multiple inputs, identify which details come from which image. Describe requested invariants explicitly in the brief and carry them across retries. In this harness, the current render tool receives text only: all references become descriptive approximations. Never imply pixel conditioning, exact likeness or masked editing.

## Text

Quote exact copy, preserving case and spelling. Specify location, hierarchy and typography when useful. Check all rendered words afterward, marking unclear letters rather than guessing. Complex layouts and long copy may require a separate layout tool; do not promise perfect lettering.

## Asset-specific choices

- Photos: framing, natural lighting and real material texture; preserve requested realism without unwanted beauty retouching.
- Products: silhouette, finish, label hierarchy and a background that supports the intended use.
- Website heroes and ads: intended audience and usable copy space when required; no invented marketing copy.
- Logos: simple silhouette and balanced spacing. A raster concept is not an editable SVG/vector deliverable.
- UI mockups: target fidelity, hierarchy and layout; distinguish a picture of an interface from working UI.
- Infographics and educational figures: accurate relationships, explicit labels and legible flow. Do not invent data or facts to fill the canvas.
- Characters: consistent silhouette, proportions, outfit and palette. Separate requested pose changes from identity details.
- Game textures: intended surface, scale, lighting neutrality and requested tiling. A tiling prompt does not prove seamless edges; inspect and test them.
- Transparent cutouts: actual alpha is required. White backgrounds and painted checkerboards are not transparency; the default local tool does not expose alpha extraction.
- Sheets and layered assets: establish canvas size, alignment, margins and asset count. Use the relevant specialized skill for assembly and validation rather than assuming a generated grid is production-ready.

## Targeted iteration

Check the output against the request, identify the most important mismatch, then correct that mismatch while repeating critical constraints. Reuse the seed if supplied by the tool, keeping aspect and steps stable for comparisons. Stop after at most two corrective retries per asset and disclose unresolved issues. Save selected results non-destructively through available tools.
