# Project instructions

## Shared agent work

Use the `agent-handoff` skill when multiple agents work on this project or Claude
is working on it. Check the shared handoff state, claim the appropriate scope,
and preserve other agents' changes.

## Build output layout

Keep `dist/` organized using these existing
targets:

- `chat-workspace/` — packaged desktop application.
- `installer/` — Windows installer output.
- `office-bundle/` — bundled Agent Office staging/resources.
- `Nebula-Phone.apk` — phone APK.

Reuse and overwrite the corresponding existing target when building. Prefer the
standard packaging commands and their existing output paths. Do not create extra
preview, test, feature-named or version-named build directories under `dist`
unless the user explicitly requests a separate output.

Temporary build staging, such as `.package-stage/`, may exist while a build runs;
remove it when finished.

## Folder organization

This project folder holds only what is part of the app: source, its tests and
test scripts, assets, `node_modules` and the build output in `dist`.

- Screenshots, logs, scratch scripts, sample files and other test or validation
  evidence go in the operating-system temp folder, never in the project folder.
  `*-check.mjs` scripts use `checkDir()` from `check-output.mjs`
  (`%TEMP%/nebula-checks/<name>`). Delete that evidence once it has been looked at,
  and delete test files copied into other programs' folders (such as ComfyUI's
  `input/` and `output/`).
- Do not create `output/`, `runs/` or similar folders in the project. The old
  `output/` folder now holds only signed add-on and SDK release files
  (`output/addons`, `output/sdk`) until they get a permanent home.
- Programs Nebula downloads or uses at run time live in its data folder
  (`%APPDATA%/Gemma Harness/runtime/`), for example the AMD ROCm Ollama build in
  `runtime/ollama`.
- Everything Nebula agents produce for the user goes under `Documents/Nebula`
  (`Images`, `Files`, `converted file outputs`).

For isolated worktree checks, use the same canonical layout inside that worktree.
Do not copy its result into the main checkout under another build-folder name.
