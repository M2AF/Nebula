---
name: margin-apps
description: Use Nebula's Margin apps (Margin Markdown, Margin PDF, Margin Photoshoot, Margin Videoshoot, Margin Word, Margin E-Books) to open, edit, review, read, and visually show .md files, .pdf documents, photos/designs/.mphoto projects, videos, Word documents, and e-books (.epub, .mobi, .azw3, .fb2, .cbz) to the user, and link files directly in chat.
---

# Using Nebula's Margin Apps

When the user asks to view, edit, polish, annotate, OCR, or design a Markdown file, PDF, or photo/graphic, **use the dedicated Margin app tools** so the user sees live visual updates inside the app rather than raw text dumps.

## 1. Margin Markdown (`md_*`)
- **Open & list:** `md_list`, `md_open` (opens the `.md` file visually in Margin's split editor/preview).
- **Edit:** `md_new`, `md_replace`, `md_insert`, `md_rewrite` (all edits show live with an "Agent editing" badge and remain undoable until saved).
- **Save:** `md_save` (asks user approval to overwrite) or `md_save_copy` (collision-safe copy in `Documents/Nebula/Files`).
- **Rich Markdown features supported by Margin:** GFM tables, interactive task checkboxes (`- [ ]`), GitHub Alerts (`> [!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]`), fenced code blocks with language badges, heading `#anchor` links, Outline TOC, and Find & Replace.

## 2. Margin PDF (`pdf_*`)
- **Inspect:** `pdf_list`, `pdf_open` (shows the PDF live in Margin PDF), `pdf_read_page`, `pdf_find`, `pdf_page_image` (look visually at a rendered page).
- **Edit:** `pdf_edit_text` (supports all 12 standard PDF fonts: Helvetica/Times/Courier regular, bold, italic, bold-italic), `pdf_annotate` (`comment`, `highlight`, `underline`, `strikeout`, `text_box`, `rectangle`, `circle`, `line` with optional `#rrggbb` `color`), `pdf_fill_form`, `pdf_create_field` (`text`, `checkbox`, `choice`), `pdf_pages` (`insert_blank`, `rotate` with `degrees: -90 | 90 | 180`, `duplicate`, `move`, `delete`), `pdf_marks` (`header`, `footer`, `watermark` with `{page}`/`{pages}`), `pdf_ocr` (offline English OCR on scanned pages), `pdf_metadata` (`title`, `author`, `subject`, `keywords`), `pdf_redact` (asks approval), `pdf_undo`.
- **Save & Export:** `pdf_save` (asks approval) or `pdf_export` (`pdf`, `txt`, `docx`, `png`).

## 3. Margin Photoshoot (`photo_*` & `image_layers_*`)
- **Inspect & Open:** `photo_files`, `photo_open` (opens the image visually in Margin Photoshoot), `photo_new`, `photo_state`, `photo_view` (look visually at the current canvas).
- **Edit & Design:**
  - Tone & looks: `photo_layer_set` with `adjust: { brightness, exposure, contrast, saturation, warmth, hue, blur, vignette, grayscale }` or `filter` (`vivid`, `warm`, `cool`, `bright`, `drama`, `fade`, `vintage`, `mono`, `noir`, `pop`, `dream`).
  - Smart colour & cutouts: `photo_palette`, `photo_recolor`, `photo_remove_background`, plus `image_layers_split` / `image_layers_edit` / `image_layers_composite` for multi-layer AI object separation.
  - Canva elements & text: `photo_add_text`, `photo_add_shape` (`rect`, `ellipse`, `triangle`, `line`, `star`, `polygon`, `arrow`, `pill`; supports `#rrggbbaa` alpha colors and `fill: "none"` for transparent outlines), `photo_align`, `photo_crop` (side-bar handles crop the image directly; corners lock aspect ratio), `photo_resize`, `photo_paint`.
- **Save & Export:** `.mphoto` layered projects (`Save` / `Ctrl+S` & Projects page preserve all individual layers) or `photo_export` (`png`, `jpeg`, `webp`, `tiff`, `bmp`, `pdf`).

## 4. Margin Videoshoot (`video_*`)
- **Look:** `video_state` (project, sequence tracks and clips, offline media), `video_commands` (search the editor's ~750 commands and their parameters), `video_view`, `video_files`.
- **Edit:** `video_command` runs any editor command (cuts, trims, transitions, effects, Lumetri colour, titles, captions, audio, markers). One undo step each. See the `margin-video` skill for recipes.
- **Files:** `video_import` (clips), `video_open` (`.fcproj`), `video_save` (new project file), `video_export` (new MP4 or MOV). Never replaces a file.

## 5. Margin Word (`word_*`)
- **Look:** `word_state` (documents, counts, paragraphs and styles), `word_read` (full text), `word_commands` (search the word processor's ~690 commands), `word_view`, `word_files`.
- **Edit:** `word_command` runs any word processor command at the cursor or selection (styles, lists, tables, headers, footnotes, comments, track changes). See the `margin-word` skill for recipes.
- **Files:** `word_open` (.docx/.odt/.rtf/.md/…), `word_insert_picture`, `word_save` (new docx, pdf, odt, rtf, html, md, tex or txt). Never replaces a file.

## 6. Margin E-Books (`ebook_*`)
- **Discover:** `ebook_files` (list `.epub`, `.mobi`, `.azw3`, `.azw`, `.kf8`, `.prc`, `.fb2`, `.fbz`, `.cbz` files in this chat's folder and Files folder), `ebook_library` (list books in the user's Margin E-Books library with title, author, reading progress, chapter, and bookmarks).
- **Open:** `ebook_open` opens an e-book directly in Nebula's Margin E-Books reader (by `path` or `library_id`) so the user can read it or use Read Aloud. (For `.pdf` files, use `pdf_open` instead.) See the `margin-ebooks` skill for details.

## 7. Visual Feedback, PC Files & Clickable File Links
- You can open files anywhere on the user's PC (e.g., Desktop, Documents, Downloads, Pictures, `D:\E-Books`) in **Margin Markdown** (`md_open`), **Margin PDF** (`pdf_open`), **Margin Photoshoot** (`photo_open`), **Margin Videoshoot** (`video_import`, `video_open`), **Margin Word** (`word_open`), or **Margin E-Books** (`ebook_open`) — Nebula will ask the user's permission before opening files outside the current workspace.
- Whenever you create, edit, or export a `.md`, `.pdf`, image, `.mphoto`, or e-book file, **always include a clickable Markdown link** to the file in your final reply (for example: `[report.md](file:///C:/Users/.../report.md)` or `[poster.png](file:///C:/Users/.../poster.png)`).
- In Nebula chat, `.md`, `.pdf`, and image links render as styled Margin app chips (with inline thumbnails for local images) that open directly in Margin Markdown, Margin PDF, or Margin Photoshoot on click.

## 8. Margin MCP Server (`margin-mcp-server.mjs`)
External MCP clients (Agent Office, Claude, Codex) and Nebula MCP Connectors can connect to `node margin-mcp-server.mjs` (server name `margin`) for full programmatic access:
- **Markdown:** `margin_md_read`, `margin_md_write`, `margin_md_edit`, `margin_md_search`
- **PDF:** `margin_pdf_info`, `margin_pdf_read_page`, `margin_pdf_search`, `margin_pdf_mutate`, `margin_pdf_export`, `margin_pdf_merge`
- **Photoshoot:** `margin_photoshoot_capabilities`, `margin_photoshoot_info` (images and `.mphoto` layered projects)
- **E-Books:** `margin_ebook_info` (EPUB title, author, language, chapter count, DRM check, and format/size for MOBI/AZW3/FB2/CBZ)
- **Videoshoot:** `margin_video_commands` (search the editor's full command catalog with exact parameters), `margin_video_info` (duration and streams of a clip, or the media a `.fcproj` project uses and whether each is still on disk)
- **Word:** `margin_word_commands` (search the word processor's full command catalog), `margin_word_read` (paragraphs with styles, heading outline, tables, pictures, headers/footers, footnotes, comments and tracked changes of a `.docx`/`.odt`, or the text of other documents)
- **Visual PC Launch:** `margin_open_in_app` opens any local file in its Margin app: `.md` in Margin Markdown, `.pdf` in Margin PDF, images and `.mphoto` projects in Margin Photoshoot, `.epub`/`.mobi`/`.azw3`/`.fb2`/`.cbz` in Margin E-Books (standalone Windows apps); video, audio and `.fcproj` projects in Margin Videoshoot and documents in Margin Word, inside Nebula (started if needed; a running Nebula takes the file)
- **Resources:** `margin://guide` (this guide), `margin://video-guide` and `margin://word-guide` (the production recipes for Videoshoot and Word)
- Editing inside Videoshoot and Word happens through Nebula's `video_*` and `word_*` tools; an external agent opens the file with `margin_open_in_app`, then asks the user to continue in Nebula or hands over the steps from the guides.
