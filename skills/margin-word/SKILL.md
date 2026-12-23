---
name: margin-word
description: Write and edit documents in Margin Word with the word_* tools — open .docx/.odt/.rtf/.md files, type and restructure text, apply headings and styles, lists, tables, pictures, a table of contents, footnotes, headers, footers, page numbers, comments and tracked changes, then save as Word or PDF. Use when the user asks to write, draft, edit, format or export a Word document, letter, report or résumé, or mentions Margin Word.
---

# Writing in Margin Word

Margin Word is the user's word processor in Nebula, a Word-style editor. The word_* tools drive the same editor the
user sees: every edit appears on the page, can be undone, and stays unsaved until saved. Work in the editor, not on
files.

## Always work in this order

1. `word_state` — the open documents, counts, selection and the paragraphs (block index, style, start of text).
   If nothing is open, the first edit makes a blank document. `word_open` opens a file from the chat or Files folder.
2. `word_commands` with a few words — find the command id and its exact parameters. Do not guess parameters.
3. `word_command` — one command at a time. Commands act at the cursor or on the selection, so place the cursor first.
4. `word_state`, `word_view` or `word_read` — check the result before going on.
5. `word_save` — a new file (docx by default, or pdf, odt, rtf, html, md, tex, txt). Tell the user where it went.

## Recipe: a complete report (verified end to end)

Write top to bottom. Each paragraph is: type it, style it, start the next one.

1. Title page: `text.insert {"text":"Annual Report 2026"}`, `para.style {"style":"Title"}`, `text.newParagraph`;
   `text.insert {"text":"Prepared by …"}`, `para.style {"style":"Subtitle"}`, `text.newParagraph`.
2. Contents: `references.toc {"levels":2,"title":"Contents"}`, then `caret.docEnd` (the cursor goes to the empty
   paragraph after it).
3. First section on a new page: `text.insert {"text":"Overview"}`, `para.style {"style":"Heading1"}`,
   `para.pageBreakBefore {"value":true}`, `text.newParagraph`, then `para.pageBreakBefore {"value":false}` (a new
   paragraph inherits it, and every paragraph would start a page) and `para.style {"style":"Normal"}` for the body text.
4. Subheadings: `Heading2`, `Heading3`; return to body text with `para.style {"style":"Normal"}`.
5. Bullets: `para.style {"style":"Normal"}`, `para.bullets {}`, then each item followed by `text.newParagraph`;
   after the last one `para.bullets {"off":true}`. Numbered: `para.numbering {"kind":"numbered"}`.
6. Table: `insert.table {"rows":3,"cols":3,"style":"<a name from styles.list>"}`; the cursor is in the first cell.
   Fill it with `text.insert {"text":…}` and `text.tab` to move to the next cell. `caret.docEnd`, `text.newParagraph`
   to continue below it. Header row and banding: `table.look {"headerRow":true,"bandedRows":true}`.
7. Picture: `word_insert_picture {"path":"chart.png","width":320,"alt":"…"}` on its own paragraph.
8. Header and page numbers: `insert.header {"text":"…"}`, `insert.closeHeader`, then
   `insert.pageNumber {"position":"bottom","align":"center"}`, `insert.closeHeader`.
9. Footnotes last (a footnote moves the cursor into the note): `edit.find {"text":"<the phrase it belongs to>"}`,
   `caret.right` (to the end of the phrase), `references.footnote {"text":"…"}`.
10. `references.updateToc` so the contents list every heading with its page.
11. Check with `word_state` (every heading has its style) and `word_view`, then `word_save` as docx and, if wanted, pdf.

Do not put line breaks inside `text.insert` to start paragraphs one at a time; use `text.newParagraph`. To paste a
block of plain paragraphs at once, `text.insert {"text":"One\nTwo","paragraphs":true}` makes each line a paragraph.

## More recipes

| Goal | Commands |
|---|---|
| Move the cursor | `caret.docStart`, `caret.docEnd`, `caret.set {"pos":…}` (positions come from `word_state`) |
| Select | `select.all`, `select.paragraph`, `select.range {"anchor":…,"focus":…}`, `edit.find {"text":…}` |
| Bold, italic, colour | `format.bold {"value":true}`, `format.italic`; `word_commands` "font color" for colour |
| Alignment | `para.align {"value":"center"}` |
| Styles available | `styles.list` (paragraph and table style names) |
| Find and replace | `edit.replaceAll {"text":"old","with":"new"}` |
| Page break | `para.pageBreakBefore {"value":true}` on the heading, or `insert.pageBreak` |
| Cover page | `insert.coverPage {"title":…,"subtitle":…,"author":…}` |
| Page setup | `layout.pageSetup`, `layout.pageNumberFormat {"format":"lowerRoman","start":1}` |
| Review | `review.trackChanges {"value":true}`, `review.newComment {"text":"…"}` (on the selection) |
| Equation | `insert.equation {"latex":"E=mc^2"}` |
| New document | `file.new {}` or `file.new {"template":"letter|resume|report"}` |
| Undo | `edit.undo` |

## Rules

- The user's open files are theirs: `word_save` never replaces a file. Only the user saves over the original (Save in
  the header); say so when they want the original updated.
- Opening, saving, printing and inserting pictures from disk have their own tools; `word_command` refuses them.
- Closing a document with unsaved changes (`force`), Document Inspector removal, passwords, protection and options ask
  the user first. If they decline, do not retry.
- Margin Word only answers while it is on screen; each tool call brings it into view.
