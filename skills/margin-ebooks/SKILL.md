---
name: margin-ebooks
description: Open, inspect, and manage e-books (.epub, .mobi, .azw3, .azw, .kf8, .prc, .fb2, .fbz, .cbz) in Nebula's Margin E-Books reader or the standalone Margin E-Books Windows app.
---

# Margin E-Books

Use Margin E-Books whenever the user asks to open, browse, or read an e-book (`.epub`, `.mobi`, `.azw3`, `.azw`, `.kf8`, `.prc`, `.fb2`, `.fbz`, `.cbz`). For `.pdf` files, use **Margin PDF** (`pdf_open`) instead.

## In-app Nebula tools (`ebook_*`)
- `ebook_files`: List e-book files in the current chat's workspace folder and the Files folder.
- `ebook_library`: List books currently in the user's Margin E-Books library (id, title, author, format, reading progress %, current chapter, bookmarks).
- `ebook_open`: Open a book directly inside Nebula's Margin E-Books reader so the user can read it or start Read Aloud.
  - Pass `path` (workspace-relative or absolute PC path like `D:\E-Books\book.epub` — Nebula will ask permission for files outside the workspace) **or** `library_id` from `ebook_library`.

## Margin MCP server tools (`margin` connector)
- `margin_ebook_info`: Inspect a local e-book file without opening it (format, file size, and for `.epub`: title, author, language, chapter count, and DRM check).
- `margin_open_in_app`: Launch the standalone **Margin E-Books** Windows app (`MarginEBooks.exe`) with any local `.epub`, `.mobi`, `.azw3`, `.fb2`, or `.cbz` file (`app: "auto"` or `"ebooks"`).

## Notes
- DRM-protected Kindle/Adobe books cannot be opened by any open reader; `margin_ebook_info` reports `drm: true` for Adobe/LCP EPUBs so you can tell the user clearly.
- Always include a clickable Markdown file link in your reply when referencing a local e-book file.
