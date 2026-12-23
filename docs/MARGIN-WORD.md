# Margin Word

Margin Word is Nebula's word processor add-on (`margin-word`). Its editor is [WordCraft](https://github.com/storytold/wordcraft)
(MIT OR Apache-2.0; bundled fonts under the SIL OFL), a Word-style word processor written in Rust, running as
WebAssembly inside a sandboxed Margin frame. Nebula supplies the Margin header, file access, saving, recovery and the
agent tools.

## Using it

Open **Apps → Word**. It starts on WordCraft's start page (blank document, templates, recent files). The header has
**New**, **Open**, **Save**, **PDF** and the usual expand and close buttons. Everything below the header is WordCraft:
the ribbon (Home, Insert, Draw, Design, Layout, References, Mailings, Review, View), styles, lists, tables, pictures,
shapes, headers and footers, footnotes, contents, comments and track changes, with Word's shortcuts.

- **Open** reads .docx, .docm, .dotx, .doc (97-2003), .odt, .rtf, .html, .md, .tex, .txt and Word XML. Each document
  opens in its own WordCraft window (View › Switch Windows); the header shows the active one.
- **Save** (or Ctrl+S) writes a document back over the file it came from, only while that file is unchanged since it was
  opened or saved. Otherwise (a new document, Save As, or a file changed outside Nebula) a Save dialog opens in the
  Files folder. If a Save dialog is cancelled, the document stays marked unsaved.
- **PDF** exports the active document. WordCraft's own File › Save As and Export (.docx, .odt, .rtf, .html, .md, .tex,
  .txt, PNG pages) also come to a Save dialog.
- **Recovery:** while the active document has unsaved changes, a copy is kept every minute in the app profile
  (`margin-word/recovery.docx`). After a restart Margin Word offers to restore it. Saving clears it.
- Closing Nebula with unsaved documents asks first.

## Gemma (agent tools)

With Margin Word installed, Gemma gets `word_*` tools (`word-agent-tools.mjs`) and the `margin-word` skill.

- **Look:** `word_state` (open documents, counts, selection, paragraphs with styles), `word_read` (full text in parts),
  `word_commands` (search WordCraft's ~690 commands and their parameters), `word_view` (a picture), `word_files`.
- **Edit:** `word_command` runs any WordCraft command at the cursor or selection. If no document is open, a blank one is made.
- **Files:** `word_open` (chat folder or Files folder; other PC files ask), `word_insert_picture`, `word_save` (a new file:
  docx, pdf, odt, rtf, html, md, tex or txt). Saves never replace a file.
- **Asks the user:** closing a document with `force`, Document Inspector removal, restoring a version, passwords,
  protection, options, AutoCorrect, macros and defaults. UI commands are refused; file commands go to their own tools.
- Plan mode offers only the look tools.
- WordCraft only answers while it is on screen, so every tool call brings Margin Word into view.

## How it is built

- **Frame:** `native/margin-word/` holds our page (`index.html`, `margin-word.js`, `margin-word.css`, `icons.js`) and
  the pinned WordCraft web build. WordCraft runs in *page host mode* (`data-host="page"` on its canvas): every file it
  would download arrives as a `wordcraft:save` event, and files are opened with `wordcraft:open`.
- **Which saves are the document:** a save event is the document's own file when WordCraft marks it Save As, or when its
  name is the active document's file name; anything else (PDF and other exports) is a copy and always asks where.
  `margin-word.js` keeps a token per WordCraft document id; after a Save dialog it renames the document (`file.rename`)
  so the next Save uses the chosen name. Recovery and agent copies use internal names (`margin-recovery.docx`,
  `margin-agent-copy.<ext>`) and are taken from the event without a dialog.
- **Editor build:** `npm run build:margin-word` (`craft-build.mjs word`) checks out WordCraft at the pinned tag with its
  craft-libs revision, fonts and translations, applies Nebula's branding (`craft-brand.mjs`: the product is named
  Margin Word in the interface and in every translation; Discord, community, update and help links are removed;
  About shows name, version and licence) and compiles it to `wordcraft_web.js` / `wordcraft_web_bg.wasm` with its
  snippet and the licences (`native/margin-word/licenses/`), plus `wordcraft.json` recording the pinned revisions and
  a hash of the branding. Those files are git-ignored. `nebula-apps-build.mjs` refuses to package without them or with
  an unbranded build.
- **Origin:** `nebula-word://app` (`word-protocol.mjs`): a fixed asset list read on request; CSP allows WebAssembly
  compilation (`'wasm-unsafe-eval'`) and same-origin requests only. No network.
- **Bridge:** `word-ui.mjs` relays the frame's requests to IPC; `word-host.mjs` (main) owns dialogs, atomic writes,
  document tokens and recovery.
- **Packaging:** the core Windows build excludes the editor. The signed add-on is about 79 MB (the module is 127 MB
  before compression).

## Limits of this build

- Fonts a document names but WordCraft does not bundle are drawn with a similar font. WordCraft offers to download them,
  but its download link cannot open from the sandbox; pick font files with **Add Font…** in that dialog instead.
- Recovery covers the active document only.
- Comments and tracked changes are signed "WordCraft User" until set in File › Options (or `file.setAuthor`).
- Legacy .doc and templates open, but are saved as .docx.

## Checks

- Unit tests (in `npm test`): `node --test word-host.test.mjs word-agent.test.mjs word-protocol.test.mjs`.
- Electron check: `node word-check.mjs`. It writes through the agent bridge, then covers first save (dialog) and save in
  place, PDF, opening Markdown, an agent ODT copy, a file changed outside Nebula, and a cancelled save. It runs on an
  isolated profile. Set `NEBULA_PC_EXECUTABLE` for a packaged build. Evidence goes to `output/margin-word/`.
