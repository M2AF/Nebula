# Blender engine findings: O1 spike (G0 input) and O4 runtime evidence

Branch `claude/blender-engine` from `93ef8f4`. Real engine: **Blender 5.0.1**, `C:/Program Files/Blender Foundation/Blender 5.0/blender.exe`. Windows 11, AMD Radeon RX 9070.

Run: `node apps/blender/tests/spike.mjs [background|gui|both]`. Evidence goes to `output/blender/`:
- `spike-<mode>.json`
- `blender-<mode>.log`
- renders `<mode>-workbench.png`, `<mode>-cycles.png`, `gui-viewport.png`

Latest run: **background 20/20, GUI 20/20 checks pass.** Both processes exited 0 by themselves after `shutdown`.

## Launch procedure

```text
blender.exe --factory-startup --disable-autoexec --offline-mode [--background] --python apps/blender/python/bootstrap.py
env: BLENDER_USER_RESOURCES=<temp profile dir>   (user's real Blender profile never read or written)
     NEBULA_BRIDGE_PORT / NEBULA_BRIDGE_TOKEN (32 random bytes hex) / NEBULA_BRIDGE_SESSION / NEBULA_BRIDGE_ROOT
```

1. The host listens on `127.0.0.1:0` and accepts exactly one connection, then closes the listener.
2. Blender connects out and sends `hello`.
3. The host checks the token with a timing-safe compare and replies `welcome` with the same token. The bridge also verifies that token (mutual check).
4. Frames are a 4-byte big-endian length followed by UTF-8 JSON. Maximum frame is 4 MiB; larger frames are a protocol error.

## Main-thread dispatch (the O1 question)

| Mode | Dispatch that works | Notes |
| --- | --- | --- |
| background | Blocking `recv` loop **inside the `--python` startup script** (the main thread). | There is no event loop, so `bpy.app.timers` cannot be used. When the loop ends, `os._exit(0)` runs, so Blender never reaches its prompt. |
| GUI | Persistent `bpy.app.timers` callback, non-blocking socket, about 8 ms work budget per tick, 20 ms interval. | No Python thread touches `bpy`. A long operator (render, save) blocks the UI for its duration; that is expected. |

Both modes share one `Bridge.handle()`. `wm.open_mainfile` called from the GUI timer works. The persistent timer and the module state survive the file load.

## Measurements (single machine, single run, not a performance promise)

| | background | GUI |
| --- | --- | --- |
| Process start → `hello` | 1.6–1.8 s | 2.7–2.8 s |
| `hello` → first request answered | ~1 ms | **0.66–7.6 s** (the timer starts only when the window event loop runs) |
| Idle working set / private | ~175 / 260 MiB | ~385 / 785 MiB |
| After renders, peak working set | ~425–535 MiB | ~625–775 MiB |
| Workbench 320×240 | 0.6–2.4 s (first-use shader compile) | ~16 ms |
| Cycles CPU 160×120, 8 samples | 140–350 ms | ~170 ms |
| inspect / create / transform / save copy / open | 0.1–12 ms | 0.2–390 ms |

Cycles GPU device discovered: `HIP: AMD Radeon RX 9070` (probed, not rendered on yet; GPU render is O4/C4).
Exporters present in both modes: glTF, FBX, OBJ, STL, USD.

## Context-dependent operators: what really happens

| Operator | background | GUI |
| --- | --- | --- |
| `view3d.view_all` with VIEW_3D override | **Runs and returns FINISHED.** Factory startup loads screen *data* even headless, so it only edits undrawn view data. | Runs |
| `render.opengl` (viewport capture) | Fails: "Cannot use OpenGL render in background mode (no opengl context)" | Runs; 1920×1080 PNG of the live viewport |
| `screen.screenshot` | Fails: poll error | Runs |
| `object.mode_set(SCULPT)` | Runs | Runs |

Consequences:
- **Having a VIEW_3D area is not a GUI signal.** Capabilities therefore report `screenLayout` (area data exists) separately from `drawable` (a real drawn window: not background and VIEW_3D present).
- Drawing-dependent operations are guarded by `drawable` and return `CONTEXT_UNAVAILABLE` with `requires`. They are never silently rerouted.

## Protocol behavior proven against the real engine

- **Readiness:** `hello` reports engine version and capabilities by mode.
- **Envelope:** `{requestId, operation, sessionId, sceneEpoch, expectedRevision, args}`.
- **Success response:** `{requestId, ok, sceneEpoch, revision, elapsedMs, result}`.
- **Error response:** `{requestId, ok:false, sceneEpoch, revision, error:{code,message,...}}`.
- **Revisions:** they advance only on successful mutations.
- **Epochs:**
  - `file.open` starts a new `sceneEpoch` at `revision 0`.
  - The old epoch is rejected with `STALE_EPOCH`, and a wrong revision with `STALE_REVISION`.
  - `WRONG_SESSION` is checked before anything else.
- **Duplicates:** a repeated `requestId` returns the stored receipt with `duplicate:true` and never runs again. Receipts are bounded to the 512 most recent.
- **Handles:** stable `nebula_id` custom property (`o-<12 hex>`), added only when the bridge creates or mutates an object. The handle survived a rename and a save → reopen round trip.
- **File writes:** all file paths are confined to `NEBULA_BRIDGE_ROOT`; `../escape.blend` is rejected with `PATH_DENIED`.
- **Saving a copy:** `file.save_copy` writes a temp file then renames it over the target (atomic). It refuses to overwrite unless asked.
- **Original file:** the stand-in original `.blend` was opened, edited and saved elsewhere. Its SHA-256 was unchanged afterwards.
- **Renders are observations:** `render.still` restores the engine, resolution, filepath and format it changed (checked after render).

## Proposed contract changes for S1 (Codex owns `apps/blender/contracts/`)

1. **Readiness = `hello` plus a successful `ping`.** In GUI mode the bridge can say hello seconds before it can answer.
2. Capabilities include `screenLayout` and `drawable`, plus `engines`, `exporters` and `cyclesGpuDevices`.
3. Add error codes: `WRONG_SESSION`, `STALE_EPOCH`, `STALE_REVISION`, `PATH_DENIED`, `CONTEXT_UNAVAILABLE`, `NOT_FOUND`, `BAD_ARGS`, `EXISTS`, `UNKNOWN_OPERATION`, `OPERATION_FAILED`, `FRAME_TOO_LARGE`.
4. Duplicate replies carry `duplicate: true`.
5. Transport: the host listens on loopback and Blender connects out with a mutual token handshake. The secret is passed through the environment. A pipe or file handoff is possible later if the environment is judged too exposed. Blender-side argv never contains the token.

## Status of the O1 gaps
Everything listed as not covered after O1 is now covered except attaching to a user-started Blender, which is still not implemented.
- **Covered in O2/O3:** jobs, cancellation and workers; background → GUI transfer; checkpoint recovery; Full Python; glTF and five other export round trips; domains beyond objects.
- **Covered in O4:** GPU rendering (below).

## O4 runtime evidence (Blender 5.0.1, Windows x64, RX 9070)
`node apps/blender/tests/o4-check.mjs` passes 9/9. Evidence is in `output/blender/o4-check.json`. These are single runs on one machine, not performance promises.

| case | result |
| --- | --- |
| Cycles still, CPU, 640×360, 64 samples | completed, 1726 ms render |
| Cycles still, GPU, same scene | completed on `HIP:AMD Radeon RX 9070`, 2076 ms render |
| GPU job without `--allow-gpu` | refused with `GPU_NOT_GRANTED` before any worker starts |
| two queued renders | second worker starts only after the first exits; `workerActive` stays true until exit |
| stop with one active and one queued job | both `cancelled`, worker gone, stop took 239 ms |
| hung main thread (`test.hang`) | the call returns `TIMEOUT`; later calls return `SESSION_UNRESPONSIVE` at once instead of queueing |
| recover after the hang | hung process killed, new process loads the checkpoint, 3.3 s from hang to recovered; original file hash unchanged |

Findings for host routing (C4):
- **Small GPU renders are not faster.** At preview size the GPU was slower than the CPU, because the first GPU render includes HIP device setup. Default contact sheets and small stills to Workbench or CPU. Reserve the GPU for large or high-sample Cycles renders, where it is worth the reservation and the model unload.
- **Device order.** The worker tries OPTIX, CUDA, HIP, oneAPI, then METAL, and uses the first type that has devices. It never silently falls back to CPU: no GPU gives `NO_GPU`.
- **Hung Blender holds no lock.** A timed-out call marks the session unresponsive and the service refuses further scene calls. The host should offer `blender_session_recover`, which kills only the owned process. Codex's host check (`output/blender-host/portable-recovery.log`) reproduced this on the portable runtime.

## Portable runtime (O4, built by Codex in `blender-portable.mjs`)
- **What is pinned:** Codex pinned `blender-5.0.1-windows-x64.zip` with its size, SHA-256 and build `a3db93c5b259`.
- **What the install checks:** it verifies size and hash, extracts into a staging directory, and checks the executable's version and build. It then publishes with a single rename, and a failed attempt removes only its own staging directory.
- **What Codex verified:** a real download and install, and that a corrupted archive is never unpacked and leaves other files intact.
- **I independently confirmed:** the pinned build hash equals what the installed 5.0.1 reports (`Blender 5.0.1 (hash a3db93c5b259 …)`). The engine's own requirement (`validateBlender`) is 4.2 or newer, with 5.0.1 the only tested build.
- **Not covered yet:** updating from one managed version to the next. With a single pinned version there is no upgrade to roll back. When a second version is added, install it beside the current directory, switch only after `--version` and a bridge ping pass, and keep the previous directory until the new one has completed a session.

## Independent G1/G2 check of Codex's Studio runs
I copied the saved files and checkpoints from Codex's three Studio profiles and reopened the copies in a separate Blender. I also recomputed every artifact hash.
- **Artifacts:** all 4 artifacts match their indexed SHA-256. Each carries the session, epoch and revision of its job (provenance holds). One render records `HIP:AMD Radeon RX 9070`.
- **Saved files:** in both runs that edited, `scene-copy.blend` equals the newest checkpoint object-for-object and contains `Nebula SDK Cube` with its `nebula_id` handle. The local-model run made no edit; its saved file is the unmodified factory scene, which is consistent with a read-only preview trial.
- **Weak visual evidence:** `Nebula SDK Cube` is created at the origin with the same size as the factory `Cube`, so the two overlap exactly. A contact sheet cannot show whether the agent's edit happened. The model's correct "cube" description therefore does not prove the edit. For G2, make the agent's change visibly distinct (offset, scale or colour), and check the model's description against that difference.

## Python bridge source and licence inventory
See [`../LICENSES.md`](../LICENSES.md).

`probe.operator` is a diagnostic used to build the capability matrix and must not be exposed as an agent tool.
