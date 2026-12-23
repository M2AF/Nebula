---
name: margin-photoshoot
description: Edit photos and make designs in Margin Photoshoot with the photo_* tools — open images, adjust and filter them, crop and resize, add text and shapes, paint, remove backgrounds, manage layers and export. Use when the user asks to edit, retouch, crop, resize, caption, design or export an image, or mentions Photoshoot.
---

# Editing in Margin Photoshoot

Photoshoot is the user's photo editor in Nebula. The photo_* tools drive it exactly like the user's own clicks: every
edit shows up in the editor, is one undo step, and stays unsaved until it is exported. Work in the editor, not on
files: do not write image files with other tools while the user is editing in Photoshoot.

## Always work in this order

1. **Look first.** Call `photo_state` to see the open designs and the current design's layers (ids, positions, settings).
   If nothing is open, use `photo_files` and `photo_open`, or `photo_new` for a blank design.
2. **Edit.** Use the most specific tool (below). Layer ids come from `photo_state`; leave `layer` out to use the selected one.
3. **Check.** Call `photo_view` after a visible change and look at the picture. Fix what is off before moving on.
4. **Export only when asked**, or when the user wants a file. `photo_export` makes a new file in the Files folder and
   never replaces one. Tell the user the file name it returns.

## Which tool

| Goal | Tool |
| --- | --- |
| Brightness, contrast, saturation, warmth, hue, blur, black & white | `photo_edit_layer` with `props.adjust` (only the keys you give change) |
| A one-click look (vivid, warm, cool, bright, drama, fade, vintage, mono, noir, pop, dream) | `photo_edit_layer` with `props.filter` |
| Quick fix | `photo_layer_action` `auto-enhance` |
| Move, resize, rotate, opacity, blend mode, hide, lock, rename | `photo_edit_layer` |
| Rotate 90°, flip, centre/align, fit or fill the canvas, reorder, duplicate, delete | `photo_layer_action` |
| Crop or resize the whole picture, change the background colour | `photo_canvas` |
| Trim one photo layer without changing the canvas | `photo_edit_layer` with `props.crop` (fractions 0–0.95 per side) |
| Words on the image | `photo_add_text`, then `photo_edit_layer` for font, size, colour, weight, shadow |
| Banner, frame, circle, line | `photo_add_shape` |
| Draw or erase by hand | `photo_paint` (strokes are lists of [x, y] canvas points) |
| Cut out the subject | `photo_remove_background` (can take a minute the first time) |
| Combine photos | `photo_open` with `as_layer: true` |
| Take back an edit | `photo_history` |
| Show the user a tool or panel, zoom | `photo_ui` |

## Getting it right

- Coordinates are canvas pixels with (0, 0) at the top left. A layer's `x`, `y` is its top-left corner before rotation.
  To centre something, use `photo_layer_action` `align` `center` instead of computing it.
- Social sizes: use `photo_canvas` `resize` with a preset (`ig-post`, `ig-portrait`, `story`, `yt-thumb`, `hd`, `x-post`,
  `fb-cover`, `a4`). A photo that fills the canvas keeps filling it.
- Readable text on a photo: large size (about a tenth of the shorter side for a heading), white or black for contrast,
  `shadow: true` on busy backgrounds, and keep it away from the edges.
- Keep edits modest unless asked: adjustments of 10–30 usually look natural; ±100 is extreme.
- A locked layer refuses changes: unlock it (`locked: false`) only if the user wants it changed.
- JPEG has no transparency; use PNG or WebP after removing a background. TIFF, BMP and PDF are converted on this computer.
- If a tool says something is not possible, tell the user rather than guessing another way around it.
- Closing a design with unsaved edits asks the user. Prefer exporting first.
