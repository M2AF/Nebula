# Margin Photoshoot

Margin Photoshoot is Nebula's photo editor add-on (`margin-photoshoot`). It aims to be as easy as Canva and grow toward Photoshop.

## Using it

Open **Apps → Photoshoot**. You can open photos, drop them, or paste them. You can also start from a blank size preset. Each photo opens in its own tab.

- **Left panel (easy):**
  - **Edit:** Auto enhance, Remove background, rotate and flip, fit.
  - **Adjust:** brightness, contrast, saturation, hue, warmth, blur, mono.
  - **Filters:** 12 looks.
  - **Text** opens the font library, type settings and editable effects.
  - **Elements** offers 318 shapes and graphics in 12 categories. Search, save favourites, build collections or upload a local SVG.
  - **Resize:** social and print presets, or a custom size.
- **Tool strip (advanced):** Move, Crop (free or fixed ratio), Brush, Eraser, Text, Eyedropper, Hand, Zoom.
- **Right panel:** properties (position, size, rotation, opacity, blend mode, per-layer adjustments) and Layers (drag to reorder, hide, lock, duplicate, delete).
- **Floating bar:** above the selected layer, like Canva's: Colour, Effects and Adjust (photos), Bold/Italic/Shadow (text), Transparency, Flip, bring forward or send backward, Duplicate, Lock and Delete.
- **Smart colour** (from the floating bar's colour button, or **Edit → Smart colour**):
  - On a photo, it detects the main colour families and lets you pick a new colour for each, keeping shading and highlights. The recolour is ported from AfterGlow and never changes the original pixels; **Reset colours** undoes it.
  - Select text, a shape or a graphic to edit its colour. Choose **Resize → Background colour and gradient** for the canvas.
  - **Colours in this design** replaces matching colours across unlocked layers, including gradient stops and the background.
- **Canvas navigation:** the bottom and right scrollbars pan the image, including when it has been dragged offscreen. Hand dragging, wheel panning and zoom stay synchronized with the scrollbars. Click the zoom percentage (or press Ctrl+0) to fit and recenter the image. Tool instructions and controls wrap into extra rows only when needed; that bar has no internal scrollbar.
- **Undo and redo:** each slider drag or brush stroke is one step. Selecting a layer is not an edit.
- **Saving:** unsaved work is kept in the editor and restored after a restart.
- **Export:**
  - PNG, JPEG and WebP. JPEG and WebP have a quality setting.
  - TIFF, BMP and PDF go through Nebula's Convert Anything converter, from a lossless PNG master.
  - GIF, animated GIF and video are not offered yet.

## Typography and colour

1. Add a heading and choose its font. Hover over a family to preview the selected text. The catalogue contains 247 families, with 45 bundled for offline use. Desktop users can browse installed fonts and download more. **Mine** accepts TTF, OTF, WOFF and WOFF2 files. Downloads and uploads stay in the local profile. A project stores font names, so opening it on another computer may require adding the same fonts.
2. Try **Retro** for white lettering with a gold outline and purple depth. The six presets stay editable. Expand the text controls for tracking, kerning, path, warp, outlines, shadows, glows, bevel and extrusion. Image fill uses a photo or drawing from the design. Select a vector outline as a path to set type along its first contour.
3. **Trace letters to a vector** creates a simplified silhouette and hides the original editable text in Layers. The trace preserves its fill. It leaves shadows and other dimensional effects on the original. Complex outlines above 2,000 commands need shorter text.
4. Open **Colour** on the floating toolbar. Choose a solid colour or a linear, radial, conic, diamond or mesh gradient. Drag stops, edit their opacity, or adjust the centre and direction on the canvas. Mesh points have individual X and Y controls. Diamond and mesh colours use a 512 × 512 field. Styled lettering uses intermediate surfaces up to 16 megapixels.
5. SVG uploads support simple paths and shapes. External resources, embedded images, text and SVG gradients are unsupported. Add gradients after insertion. Uploaded graphics are stored locally.

## Large images

Photoshoot 0.3.2 removes the 64 MiB input and 512 MiB export byte quotas. Originals stay at their decoded resolution; opening a file does not downscale it. Canvas dimensions allow up to 32,767 pixels per side and 268,435,456 total pixels (including 16,384 × 16,384). Available RAM, graphics resources, image decoders and IPC still determine which operations succeed. This is an in-memory canvas editor, not a tiled, disk-backed editor.

Warmth and layer masks use buffers at the working resolution instead of capping them at 8,192 pixels. The independent background-removal service retains its 128 MiB / 100-megapixel limits. PNG/JPEG/WebP export directly; converted formats retain the converter’s own constraints.

Verification: `node photoshoot-check.mjs` exercises native opening of a 192 MiB 8K BMP, editing and original-resolution PNG export, plus preservation of single-pixel detail in a 20,000-pixel-wide warm-filter render. Set `NEBULA_PC_EXECUTABLE` to check the packaged desktop app and installed signed add-on.

## Gemma (agent tools)

When Photoshoot is installed, Gemma gets `photo_*` tools for common editing operations (`photoshoot-agent-tools.mjs`), plus the `margin-photoshoot` skill (`skills/margin-photoshoot/SKILL.md`), which is always offered while Photoshoot is installed.

- **Look:**
  - `photo_state` lists open designs, layers and their main settings.
  - `photo_view` returns a picture of the canvas.
  - `photo_colors` shows detected photo colours and design colours.
  - `photo_pick_color` reads a pixel.
  - `photo_files` lists images Gemma may open.
- **Edit:**
  - `photo_open`, `photo_new` and `photo_tab` open, create, switch, rename and close designs.
  - `photo_add_text` and `photo_add_shape` add layers.
  - `photo_edit_layer` changes supported layer settings.
  - `photo_layer_action` covers select, order, align, fit, rotate, flip, auto enhance and reset.
  - `photo_canvas` resizes, crops and sets the background.
  - `photo_paint` draws brush and eraser strokes.
  - `photo_recolor` is smart colour.
  - `photo_remove_background`, `photo_history` (undo/redo) and `photo_ui` (tool, panel, zoom, brush) do what their names say.
- **Export:** `photo_export` writes a new file in the Files folder (or the chat folder) and never replaces a file.
- **Safety:**
  - Edits behave like clicks: one undo step each, unsaved until exported, so they don't ask for approval.
  - Closing a design with unsaved edits asks the user.
  - Images open only from the chat folder or the Files folder.
  - In plan mode only the look tools are offered.
- **How it connects:** the main process sends `photoshoot-agent` events. `photoshoot-ui.mjs` passes them to the frame, where `js/agent.js` runs them through the editor's own functions and replies.

## How it is built

- **Editor:** `native/margin-photoshoot/`. Plain ES modules with no dependencies.
  - The document model is `js/model.js`; it is unit-tested.
  - Rendering is a Canvas2D compositor in `js/render.js`.
  - The UI is in `js/app.js`; agent commands are in `js/agent.js`.
  - Smart colour is `js/recolor.js` (from AfterGlow); recoloured copies are cached per photo in `js/render.js`.
  - Recovery data is stored in IndexedDB in `js/store.js`.
- **Hosting:** the editor runs in a sandboxed iframe served from `nebula-photoshoot://app` (`photoshoot-protocol.mjs`).
  - Only an allowlist of the editor's own files is served, under a strict CSP.
  - The frame has no Node access, no preload, and no form submission.
- **Bridge:** `photoshoot-ui.mjs` relays a few postMessage requests to IPC: pick, export, remove background, cancel.
- **Main process (`photoshoot-host.mjs`):**
  - Shows the native Open and Save dialogs; the frame never receives a file path.
  - Validates export requests and writes files through a temporary file.
  - Runs local background removal (rembg) and Convert Anything.
- **Packaging:** the core Windows build excludes the editor. `nebula-apps-build.mjs` packs it into the add-on.

## Checks

- **Unit tests:** `node --test photoshoot-model.test.mjs photoshoot-host.test.mjs photoshoot-agent.test.mjs`. Both are part of `npm test`.
- **Electron check:** `node photoshoot-check.mjs` runs on an isolated profile with a generated photo.
  - Set `NEBULA_PC_EXECUTABLE` to check a packaged build.
  - Screenshots go to `output/photoshoot/`.

## Release

Build the signed add-on with `npm run package:addons -- --app margin-photoshoot --key <path> --version <x.y.z>`, then publish it to `M2AF/nebula-addons`.

Navigation regression check: `NEBULA_PHOTOSHOOT_NAV_ONLY=1 node photoshoot-check.mjs` (set the environment variable using your shell). It checks offscreen recovery, keyboard/track scrolling, zoom/fit synchronization, centered resize and instruction/control wrapping at 1920, 1100 and 860 window widths. Set `NEBULA_PC_EXECUTABLE` for the packaged app.
