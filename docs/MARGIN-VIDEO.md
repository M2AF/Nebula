# Margin Videoshoot

Margin Videoshoot is Nebula's video editor add-on (`margin-video`). Its editor is [FilmCraft](https://github.com/storytold/filmcraft)
(MIT OR Apache-2.0), a Premiere-style non-linear editor written in Rust, running as WebAssembly inside a sandboxed
Margin frame. Nebula supplies the Margin header, file access, saving, MP4 export, recovery and the agent tools.

## Using it

Open **Apps → Video**. The header has **New**, **Open** (a `.fcproj` project), **Import** (video, audio, images,
captions), **Save**, **Export** (MP4) and the usual expand and close buttons. Everything below the header is FilmCraft:
Project and Media panels, Source and Program monitors, the timeline, Effect Controls, Lumetri colour, the audio mixer,
Essential Graphics, captions, markers and multicam, with Premiere's default shortcuts.

- **Import** opens a native picker. Clips are read in chunks straight from disk; nothing is copied into the profile.
- **Save** writes the project back over the file it came from, only while that file is unchanged since it was opened or
  saved. Otherwise (a new project, or one changed outside Nebula) a Save dialog opens in the Files folder.
- **Export** renders the active sequence and writes an H.264/AAC MP4 where you choose. FilmCraft's **File › Export ›
  Media** dialog also works for its other formats (MOV, ProRes, DNxHR, GIF, WAV and more); its output comes to a Save dialog.
- **Reopening a project** brings its clips back online when they were imported through Margin Videoshoot on this computer
  and are still in place (same name and size). Other clips show as offline; use **File › Link Media** or import them again.
- **Recovery:** while a project has unsaved changes, a copy is kept every minute in the app profile
  (`margin-video/recovery.fcproj`). After a restart Margin Videoshoot offers to restore it. Saving the project clears it.
- Closing Nebula with an unsaved project asks first.

## Gemma (agent tools)

With Margin Videoshoot installed, Gemma gets `video_*` tools (`video-agent-tools.mjs`) and the `margin-video` skill.

- **Look:** `video_state` (project, active sequence with tracks and clips, offline media), `video_commands` (search
  FilmCraft's ~750 commands and their parameters), `video_view` (a picture of the editor or one panel), `video_files`.
- **Edit:** `video_command` runs any FilmCraft command (the ids and parameters of its menus). One undo step each.
- **Files:** `video_import`, `video_open` (chat folder or Files folder; other PC files ask), `video_save` (a new
  `.fcproj`), `video_export` (a new MP4 or MOV). Saves and exports never replace a file.
- **Asks the user:** closing projects, reverting, clearing history or the media cache, removing unused media, and
  changing preferences, shortcuts or presets. File commands are routed to their own tools.
- Plan mode offers only the look tools.
- FilmCraft only answers while it is on screen, so every tool call brings Margin Videoshoot into view.

## How it is built

- **Frame:** `native/margin-video/` holds our page (`index.html`, `margin-video.js`, `margin-video.css`, `icons.js`) and
  the pinned FilmCraft web build. FilmCraft runs in its *page host mode* (`data-host="page"` on its canvas): every
  file it would download arrives as a `filmcraft:save` event, and files are opened with `filmcraft:open`.
- **Editor build:** `npm run build:margin-video` (`craft-build.mjs video`) checks out FilmCraft at the pinned tag, its
  craft-libs revision and the pinned fonts, applies Nebula's branding (`craft-brand.mjs`: the product is named Margin
  Videoshoot; upstream community, Discord, help-site and update links are removed; About shows name, version and
  licence) and compiles the web build with Rust (`wasm32-unknown-unknown`) and the matching `wasm-bindgen-cli`. It
  writes the files served plus licences (`native/margin-video/licenses/`) and `filmcraft.json`, which records every
  pinned revision and a hash of the branding. Those files are git-ignored. `nebula-apps-build.mjs` refuses to package
  without them or with an unbranded build. A full build takes 15-30 minutes; set `NEBULA_CRAFT_WORK` to keep the
  checkouts and Cargo cache somewhere other than the temp folder.
- **Origin:** `nebula-video://app` (`video-protocol.mjs`). A fixed asset list read on request; CSP allows WebAssembly
  compilation (`'wasm-unsafe-eval'`) and same-origin fetches only. Media is served at `nebula-video://app/media/<token>`,
  for tokens main issued for files the user picked or the agent was allowed to open, and only while the file is unchanged.
- **Bridge:** `video-ui.mjs` relays the frame's requests to IPC. `video-host.mjs` (main) owns dialogs, atomic writes,
  the remembered-media index, recovery and the MP4 step.
- **MP4:** FilmCraft's web build cannot encode H.264 yet (upstream
  [storytold/filmcraft#4635](https://github.com/storytold/filmcraft/issues/4635)). It renders Motion JPEG; Nebula turns that
  into H.264/AAC with **FFmpeg** when it is on PATH (`winget install ffmpeg`), otherwise with the bundled Convert Anything
  converter for renders up to 256 MB. Without FFmpeg, longer MP4 exports are refused with that advice; MOV always works.
  When upstream fixes #4635, update the pinned build and export H.264 directly.
- **Packaging:** the core Windows build excludes the editor. The signed add-on is about 42 MB.

## Limits of this build

- Single-threaded: render previews, proxies, Project Manager and mask tracking report an error.
- Media picked in FilmCraft's own dialogs (instead of the header's Import) is not remembered for reconnecting.
- FilmCraft's menu bar overlaps itself in a narrow pane; use Expand.

## Checks

- Unit tests (in `npm test`): `node --test video-host.test.mjs video-agent.test.mjs video-protocol.test.mjs`.
- Electron check: `node video-check.mjs` (needs ffmpeg on PATH). It imports a generated clip, builds a sequence, drives
  the agent bridge, exports and probes the MP4, saves, reopens and checks reconnection. It runs on an isolated profile.
  Set `NEBULA_PC_EXECUTABLE` for a packaged build. Evidence goes to `output/margin-video/`.
