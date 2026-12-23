# Margin Markdown editor

Live English spelling suggestions support Tab, click or tap acceptance, dismissal and Undo. See [Spelling suggestions](SPELLING.md).

Margin is bundled directly into Nebula. Its full offline editor, live GFM preview, formatting tools, Write/Split/Read views, native file opening, drag-and-drop and draft recovery run inside the app. No separate Margin executable, installation or temporary extraction directory is required.

Use the M icon in the top toolbar, click a local Markdown link in a reply, or choose **Open in Margin** for a Markdown file in Details > Output. Relative chat links resolve against that chat's workspace. Links are limited to the approved workspace and generated Files roots, with realpath checking to reject directory traversal and symlink escapes. **Open .md** uses the native picker for other Markdown documents. Supported extensions: .md, .markdown, .mdown and .mkd; UTF-8 text up to 5 MiB.

**Save as** opens a native Save As dialog in the existing Files output folder (`Documents/Nebula/Files` by default, or the user's configured Files folder). The suggested name is `<name>-edited.md`, incremented if occupied. Existing files cannot be overwritten through this operation; the original input stays intact. Cancelling Save As leaves the unsaved draft available. Draft storage uses Margin's stable app origin and is recovered on reopening. Unsaved changes prompt before closing a tab or Nebula.

Both editor and preview follow Nebula's active custom background, surface and accent colors, including live theme changes. Margin's standalone light/dark button is hidden. The user's transparent M logo is used for the toolbar/header and tinted using CSS to follow the theme; both original logo images are bundled unchanged.

**Sync scroll** is enabled by default and works in both directions. Source text wrap measurements and rendered Markdown block anchors are used to keep the corresponding passage near the same viewport position. Formatting, resizing and loaded images rebuild those anchors. Disable the checkbox for independent scrolling. Differently sized Markdown blocks are interpolated; raw source lines and rendered lines cannot always align one for one.

The original Margin application is preserved under `native/margin/`, with its package provenance and library notices. A sandboxed, separate-origin frame has no Node or Nebula preload access. The host relays only bounded document operations and theme updates; native filesystem access remains in the main process. The app stays lazy-loaded until opened and does not load an AI model.

Margin uses one branded header with New, Open, Save as, an expand/restore icon and
Close together. The duplicate Nebula panel heading and Markdown-editor status row
are hidden for this view. File controls use icons when the panel is narrow;
accessible names and tooltips remain available. Expand and Close relay only those
two host actions through the existing checked frame channel. Closing the pane
retains the document and its local draft; Save as still creates a new copy.

## Tabs and saving

Margin keeps up to 8 Markdown documents open in tabs. Open, New, dropping a file and Markdown links open a new tab (or reuse a blank, unchanged tab) instead of replacing the current document; a file that is already open switches to its tab. Close a tab with its × button or a middle-click; a tab with unsaved changes asks first. Tabs and their drafts are kept with Margin's local draft and come back after a restart.

**Save** (Ctrl/Cmd+S) writes over the file the tab was opened from. Nebula refuses when that file changed or moved outside Nebula since it was opened or last saved, so outside edits are never lost; use **Save as** then. The file is written to a temporary file and renamed into place. A tab with no file (new, dropped, or restored after a restart) saves a new copy through Save as.

## Agent access

The agent can use Margin through `md_*` tools: `md_list`, `md_open` (chat folder or Files folder only), `md_read`, `md_new` (an unsaved tab, for example a preview for the user), `md_replace`, `md_insert`, `md_rewrite`, `md_save`, `md_save_copy` and `md_close`. Edits change the tab like typing would, show an **Agent editing** label and stay unsaved. Saving over a file and closing a tab with unsaved changes always ask the user in the chat approval card (no Always allow). `md_save_copy` writes a new file in the Files folder and never overwrites. Plan mode offers only list, open and read.

Validation: `node --test margin-documents.test.mjs markdown-agent-tools.test.mjs`; `node margin-agent-check.mjs` (scripted model, writes `output/margin-agent/`); `node margin-check.mjs` for the source app or set `NEBULA_PC_EXECUTABLE` to the canonical executable for packaged checks. Current header, file-operation and draft-recovery checks write evidence under `output/margin-header/`; earlier integration evidence remains under `output/margin/`.
