# Nebula phone interface

The installed Android app loads its interface from the desktop Phone Bridge over
Tailscale. Interface updates ship in the desktop package; close and reopen the
existing phone app to load them. Its package remains `com.gemmaharness.remote` and
its pairing is preserved. General phone downloads require wrapper version 1.0.1
(version code 2), installed as an update to the same package; no new pairing is needed.

- The header model dropdown selects Smart, Fast, or Qwen using the same saved
  models and active choice as desktop. Selection is disabled during a main-chat task.
- The robot button uses the desktop Assistant icon. The Assistant has the shared
  PC-control conversation, approval cards, Stop, and reminders with dismissal,
  snooze, and deletion. It can be enabled from this panel. **＋ Files** uploads phone
  files into the same processing pipeline used by desktop Add files and drop.
  Background removal, SpriteLift upscaling and conversion use their existing
  quality, format, dimension and cancellation rules. Closing the panel does not stop its task.
- The menu groups Assistant, Terminal, Office, Chat files and the installed add-ons (Margin PDF,
  Markdown, Photoshoot, Blender Studio) under PC tools, followed by chats, next-message skill, chat actions,
  workspace folder, and collapsed connection options. Add-on tiles appear only when that add-on is
  installed on the PC. See [Add-ons on the phone](#add-ons-on-the-phone).
- Terminal uses the desktop tab component: PowerShell and CMD tabs, a `+` shell
  menu, independent drafts/output/working folders, Stop, and per-tab close. Phone
  terminal sessions are separate from desktop terminal tabs. Output and drafts
  last for the loaded phone page; reloading resets its tab UI. Commands execute
  separately, as on desktop; directory changes persist per tab while Nebula runs.

Only paired phones can call these actions. Desktop file dialogs, attachment paths,
connector settings, and arbitrary IPC remain unavailable through the phone bridge.
Terminal calls include the displayed chat ID so a concurrent PC chat switch cannot
redirect a command into a different chat.

## Uploads and downloads

Both phone and desktop retain byte-exact upload originals. Regular chat accepts
up to eight files at 64 MB each. Text/code within the existing 256K-character limit
is included in model context; up to four supported images also get the existing
1536-pixel vision reference. Other formats remain files in the chat workspace for
the model's existing file and shell tools; uploading a binary is not a promise
that the selected model can interpret that format directly. Vision references do
not change the retained original image.

The Assistant accepts ten files at 64 MB each, with the same processing-specific
limits as desktop. Its source attachments and outputs have download buttons on
both devices. A desktop selection is copied at upload time, so editing or moving
the original later does not alter its uploaded copy. File IDs survive desktop restart.

- **Phone:** Save to phone streams into **Downloads/Nebula**; browser access uses
  the browser's normal download destination. Each file is limited to 256 MB.
- **PC:** Save as copies to the chosen location; Show on PC reveals the existing
  copy. Processing outputs are already saved in **Documents/Nebula/converted file outputs**.
- **Regular chat:** The attachment cards and the menu's **Chat files** expose
  originals, generated images and output files. Desktop's **Output** panel also
  lists downloadable files. Output links and recorded workspace writes are resolved
  inside that chat folder, including real-path checks against symlink escapes.
- Main uploads live under `.nebula-uploads/<id>/` in the selected chat workspace;
  Assistant uploads live under `Uploads/<id>/` in the configured Files root.
  Names are sanitized, directories are unique, and originals are never overwritten.

Transfers acknowledge 384 KB chunks instead of sending one huge WebSocket message.
Incomplete uploads can be cancelled and never appear as complete attachments.
Interrupted phone downloads are removed rather than published as completed files.
The desktop profile's `file-transfers.json` indexes originals without exposing local
paths to the phone. Existing pre-update attachments may lack retained originals;
existing conversion outputs remain available when their files still exist.

## Add-ons on the phone

Margin Markdown, Margin Photoshoot and Blender Studio open full screen from the menu. Each runs on its
own origin, so it never shares browser storage with the phone page (which holds the phone's secret):

| Port | Serves | Access |
|---|---|---|
| 47821 | Phone page and live link | Paired phone |
| 47822 | Agent Office | One-time ticket, then a cookie |
| 47823 | Margin Markdown and Photoshoot editors | Static bundled files; framable only by the phone page |
| 47824 | Official SDK apps (Blender Studio) | Per-phone session path from the live link (12 hours); framable only by the phone page |

Ports 47823 and 47824 are optional: if either is in use, phone access still starts and those tiles stay hidden.

- **Markdown:** Open picks a file on the phone and uploads it. Save writes over that PC copy and
  Save as writes a new copy in the Nebula Files folder. Both offer **Save to phone**. Links to other
  `.md` files in the chat folder open as on the PC.
- **Photoshoot:** Open reads photos on the phone (10 files, 64 MB each). Export saves the file in the
  Nebula Files folder and offers **Save to phone**. TIFF/BMP/PDF go through the PC converter. Background
  removal runs on the PC.
- **Blender Studio:** controls Blender on the PC. Choosing Blender, connecting a project folder,
  opening or saving a .blend copy, downloading portable Blender and Python agent mode need a PC dialog
  or confirmation, so the phone shows "Do this on the PC". The rest (status, sessions, previews,
  renders, jobs, inspect/edit mode) works from the phone. Developer SDK apps stay on the PC.
- The agent's Markdown and Photoshoot tools act on the PC's editors, not the phone's.
- **Agent Wallet stays on the PC.** Its owner page needs the wallet passphrase and can reveal the seed,
  and its dApp approvals are restricted to the PC window.

Verification: `node phone-ui-check.mjs` exercises a real paired bridge and isolated
desktop profile with harmless shell commands and deterministic timers, without
model inference. Set `NEBULA_PC_EXECUTABLE` to the packaged executable to repeat
the check against the shipping app. Evidence goes under `output/phone-ui/`.

`node file-transfer-check.mjs` verifies paired phone/desktop uploads, real nearest
upscaling, exact original/output bytes, browser downloads, PC Save as, regular-chat
text and image context, binary files, output links, and persistence after a full
desktop restart. Set `NEBULA_PC_EXECUTABLE` for the packaged app. Evidence is under
`output/file-transfer/`; `file-transfers.test.mjs` covers chunk order, limits,
cancellation, retained copies, empty files, mutation and traversal/symlink refusals.
English spelling suggestions in phone chat and PC Assistant support tap or Tab acceptance through the authenticated bridge. See [Spelling suggestions](SPELLING.md).

