# Margin E-Books

Margin E-Books is Nebula's e-book reader add-on (`margin-ebooks`). Its engine is
[foliate-js](https://github.com/johnfactotum/foliate-js) (MIT), vendored at a pinned commit; Nebula supplies the Margin
header, the library, file access and Read Aloud with the local Kokoro-82M voices.

## Using it

Open **Apps → E-Books**. It starts on your library.

- **Open** reads EPUB, MOBI, AZW3/KF8 (Kindle books without DRM), FB2 and FB2.zip, CBZ comics, plain text and web
  pages. A PDF chosen here opens in Margin PDF. DRM-protected books (Adobe, Readium LCP, Kindle/KFX) are refused with
  an explanation; no open reader can read them.
- **Library:** every book you open is listed with its cover, author and how far you have read. Books stay where they
  are on disk; the library only remembers them. A moved file shows as missing; × removes a book from the library
  (never the file).
- **Library folder** (the folder button, on the library only; it then shows the folder's name): choose a folder and
  every e-book in it and its subfolders (up to six levels) joins the library, without opening each one. Their title,
  author and cover are read from the books in the background while the library is showing (books over 100 MB get
  theirs when first opened). The folder is checked each time the library is shown: new books appear, and books never
  opened leave when their file leaves the folder. Books you opened keep their place wherever they are. A book you
  remove with × stays out until you open it again. Text files and web pages are not added from the folder (a folder
  holds many that are not books); open them with **Open**. If the folder's drive is not connected, nothing changes.
- **Reading:** ← → / Page Up / Page Down / Space turn pages; the slider jumps anywhere. The list button opens
  **Contents**, **Bookmarks** and **Search**. The bookmark button marks the page. Your place is saved as you read and
  restored next time.
- **Aa** sets text size, font, line spacing, page colour (match Nebula, light, sepia, dark), pages or scrolling, one or
  two columns, and line width. These are remembered.
- **Read aloud** reads from the top of the page (or from selected text), highlighting each sentence and turning pages
  as it goes. The bar under the page has previous/next sentence, pause, voice, speed (0.8×–1.5×) and stop. With Kokoro
  downloaded (Settings → Images & voice) it uses the 28 natural Kokoro voices; otherwise Windows voices, with a link to
  get Kokoro. If Kokoro fails mid-book it carries on with a Windows voice.

## How it is built

- **Frame:** `native/margin-ebooks/` holds our page (`index.html`, `margin-ebooks.js`, `margin-ebooks.css`, `icons.js`,
  `text-book.js`, `mark.png`) and `foliate/` (the vendored engine) with `foliate.json` recording the commit and a
  SHA-256 per file. `npm run fetch:foliate` (`ebooks-fetch.mjs`) refreshes it; PDF.js, OPDS and the demo reader are
  left out. The vendored files are committed (`.gitattributes` keeps their bytes exact) and
  `ebooks-protocol.test.mjs` checks them against the manifest.
- **Text and web pages:** `text-book.js` adapts them to foliate's book interface. Text is split at chapter headings
  ("Chapter 3", "PART II", "Prologue"…) or into even parts; web pages lose scripts, frames, forms and handlers and are
  split at `<h1>`/`<h2>`.
- **Origin:** `nebula-ebooks://app` (`ebooks-protocol.mjs`): a fixed asset list. Book sections render in sandboxed
  `blob:` frames that inherit the policy `script-src 'self'`, so scripts inside e-books never run. No network.
- **Bridge:** `ebooks-ui.mjs` relays the frame's requests to IPC; `ebooks-host.mjs` (main) owns the open dialog, reads
  books and keeps `margin-ebooks/library.json` in the app profile (position, progress, chapter, bookmarks, title,
  author, a small cover; the library folder and the ids of its books the user removed). The frame never sees a path:
  `ebooks-folder` gives only the folder's name, and `ebooks-peek` gives a book's bytes for its card without counting
  as opening it. Read Aloud uses the existing `tts-synthesize` IPC sentence by
  sentence, making the next sentences' audio while the current one plays; `ebooks-voice` reports the installed voices.
- **Packaging:** the core Windows build excludes `native/margin-ebooks`; the signed add-on is about 330 KB.

## Limits of this build

- PDFs are handed to Margin PDF rather than read here.
- Pictures in a web page that point to other files cannot load (the page's folder is not shared with the reader).
- Fixed-layout books and comics have no Read Aloud.
- Gemma has no book tools yet.

## Checks

- Unit tests (in `npm test`): `node --test ebooks-host.test.mjs ebooks-protocol.test.mjs`.
- Electron check: `node ebooks-check.mjs`. On an isolated profile it opens a generated EPUB (with a hostile script that
  must not run), text, FB2, CBZ and a DRM EPUB; covers contents, search, bookmarks, display settings, Read Aloud
  (real Kokoro when installed on this PC, copied into the test profile; then a Windows voice), the library and resume,
  the library folder (subfolders, cards filled from the books, remove, open), a narrow pane and Close. Set `NEBULA_PC_EXECUTABLE` for a packaged build (the add-on must be installed). Evidence
  goes to `output/margin-ebooks/`.
