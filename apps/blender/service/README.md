# Nebula Blender service (O2/O3): host integration contract

Codex owns the host side. This file is the Blender service's side of the seam. Machine-readable tool list: [`tools.json`](tools.json), generated from [`tools.mjs`](tools.mjs).

## Process

```text
node apps/blender/service/blender-service.mjs --data-dir <dir> --blender <blender.exe>
     [--project-root <dir>]...   granted folders for user files (repeatable; default <data-dir>/projects)
     [--allow-gpu]               host GPU grant: enables device "GPU" render jobs (otherwise GPU_NOT_GRANTED)
     [--idle-minutes N]          clean background session stops after N idle minutes (default 10; 0 = never)
```

- **Dependencies:** none. Node ≥ 20 built-ins only, so the signed package needs no `node_modules`.
- **stdout/stdin:** MCP JSON-RPC 2.0, one message per line. Protocol versions `2025-06-18`, `2025-03-26` and `2024-11-05` (the client's choice is echoed).
- **Methods:** `initialize`, `ping`, `tools/list`, `tools/call`, and the `notifications/initialized` and `notifications/cancelled` notifications.
  - A cancelled call's reply is suppressed.
  - Cancellation does not interrupt Blender. To stop render work, use `blender_job_cancel`.
- **Shutdown:** when stdin closes or on SIGINT/SIGTERM, the service cancels jobs, checkpoints unsaved scene changes, and stops only the Blender processes it started.
- **Logs:**
  - service: `<data-dir>/logs/service.log`
  - Blender: `<data-dir>/logs/blender-<session>-<mode>.log`
  - workers: `<data-dir>/jobs/<id>/worker.log`
- **Executable:** `--blender` must be a host-approved `blender(.exe)`. The service validates it with `--version`; supported is 4.2+, tested is 5.0.1. The renderer can never supply an executable, arguments or environment.
- **Blender profile:** isolated `BLENDER_USER_RESOURCES=<data-dir>/blender-profile` with `--factory-startup --disable-autoexec --offline-mode`. The user's Blender profile is never read or written.
- **One service = one authoritative scene** (single writer). Run one service per project/data dir for independent projects; handles do not resolve across services.

## Tools (30) and host policy class

The host enforces control modes from `_meta.nebula.class` in `tools/list`. The MCP `annotations` mirror it but must not be trusted over it.

| class | tools | Plan only / Inspect |
| --- | --- | --- |
| read | `blender_capabilities` `blender_session_status` `blender_scene_info` `blender_object_info` `blender_graph_info` `blender_job_status` `blender_cached_preview` | allowed |
| session | `blender_session_start` `blender_session_transfer` `blender_session_stop` `blender_session_recover` | excluded |
| file | `blender_open` `blender_new` `blender_save` `blender_checkpoint` `blender_export` `blender_import` | excluded |
| edit | `blender_objects` `blender_mesh` `blender_materials` `blender_nodes` `blender_animation` `blender_rig` `blender_scene_settings` `blender_cameras_lights` `blender_sculpt` | Edit scene |
| job | `blender_render_start` `blender_viewport_capture` `blender_job_cancel` | excluded (fresh renders) |
| python | `blender_python` | Full Python grant only |

Notes on the read class:
- `blender_scene_info`, `blender_object_info` and `blender_graph_info` start nothing. They return `NO_SESSION` when no session is running.
- A read call resumes an idle-stopped background session from its clean checkpoint. If Plan only must never spawn a process, gate reads on `blender_session_status.state === 'ready'`.

Notes on paths and overwrites:
- Relative paths resolve against the first `--project-root`. Absolute paths must be inside a project root or the data dir.
- `blender_save` and `blender_export` refuse to replace an existing file unless `overwrite: true`. Saving over a user's original is therefore always an explicit argument the host can gate.

## Result shape (every `tools/call`)

- `content[0]` is `{type:"text", text: JSON}`, and `structuredContent` holds the same object.
- `isError` is `true` when `ok` is `false`.
- Image results add `content[1] = {type:"image", mimeType:"image/png", data:<base64>}`. This applies to completed `blender_job_status` jobs, `blender_cached_preview` and `blender_viewport_capture`.

```jsonc
// success
{"ok":true,"sessionId":"s-…","sceneEpoch":2,"revision":5,"result":{…},"elapsedMs":3.1,"duplicate":true?}
// failure (a Blender-side error carries the scene position; service-level errors may omit it)
{"ok":false,"sessionId":"s-…","sceneEpoch":2,"revision":5,"error":{"code":"STALE_REVISION","message":"…","externalEdits":1}}
```

`requestId` (optional on every non-read tool) is an idempotency key. Repeating a call with the same key returns the stored result with `duplicate: true`, and the action does not run twice.

**Error codes:**
- Session: `NO_SESSION`, `SESSION_EXITED` (call recover), `SESSION_UNRESPONSIVE`, `SESSION_RUNNING`, `SESSION_BUSY`, `RECOVERABLE_SESSION`, `TRANSFER_FAILED`, `NOTHING_TO_RECOVER`.
- Scene state: `STALE_REVISION`, `STALE_EPOCH`, `WRONG_SESSION`, `DIRTY`, `CHECKPOINT_CONFLICT`.
- Arguments and files: `BAD_ARGS`, `NOT_FOUND`, `EXISTS`, `PATH_DENIED`, `WRONG_TYPE`, `WRONG_MODE`, `SHARED_DATA`.
- Context and execution: `CONTEXT_UNAVAILABLE` (needs a GUI session), `NO_CAMERA`, `EMPTY_SCENE`, `OPERATION_FAILED`, `PYTHON_ERROR`, `TIMEOUT` and `OUTCOME_UNKNOWN` (retry with the same `requestId` to read the receipt).
- Rendering: `GPU_NOT_GRANTED`, `NO_GPU`.
- Engine: `NO_BLENDER`, `UNSUPPORTED_BLENDER`.

## Artifacts

Every produced file is registered with an opaque handle. Tool results never contain absolute paths. `relPath` is relative to `--data-dir`, and the host maps `handle` to bytes, for example via `nebula-app://nebula-blender/_artifacts/<handle>`.

```json
{"handle":"a-f616076a8554224a9952d834","kind":"contact-sheet","mime":"image/png","bytes":263788,
 "sha256":"2c77a976…","relPath":"jobs/j-0395b8e996554860/contact-sheet.png","jobId":"j-0395b8e996554860",
 "sessionId":"s-d0957c25b266473f","sceneEpoch":2,"revision":1,"createdAt":"2026-12-07T18:56:42.480Z",
 "meta":{"views":["front","right","top","iso"],"layout":[2,2],"engine":"BLENDER_WORKBENCH","renderMs":[544.6,15.8,14.2,15.1]}}
```

- Index: `<data-dir>/artifacts/index.json`, the last 500 entries.
- `kind` is one of `contact-sheet`, `render`, `frame`, `filmstrip` or `viewport-capture`.
- Before serving, the host should re-check `sha256`. The service does this itself before inlining.
- `blender_cached_preview` reports `stale: true` when the preview's `sceneEpoch` or `revision` differs from the live scene.

## Jobs

- `blender_render_start` snapshots the scene into `jobs/<id>/snapshot.blend` and returns `{job}` at once.
- One owned background worker renders at a time, from the snapshot. The editing session stays responsive.
- **States:** `queued → preparing → running → completed | failed | cancelled`.
  - `interrupted` means the service restarted mid-job; the jobs index is in `jobs/index.json`.
  - `progress {done,total,frame}` is reported for animation jobs.
- `blender_job_cancel` kills only the worker the service owns. It was measured at about 0.3 s, and the editing session was unaffected.
- **GPU:** the host enables the GPU-capable service and submits `device: "GPU"` only for Studio renders with a current GPU reservation. The host releases its reservation only when the job is terminal and `workerActive` is false. The service does not coordinate Ollama or ComfyUI itself.

## Sessions, single writer, recovery

- **`blender_session_start {mode}`:** `background` (hidden) or `gui` (a Blender window the service owns). Readiness is the hello handshake plus a successful ping.
- **`blender_session_transfer {mode}`:**
  1. Force a checkpoint.
  2. Stop the old process and wait for it to exit (kill only if it doesn't).
  3. Start the new mode and load the checkpoint.
  4. Return a new `sceneEpoch`. Handles survive.
- **User edits in the GUI** bump the revision through a depsgraph handler, so the agent's next write fails with `STALE_REVISION` (`externalEdits` > 0). The agent re-inspects, then retries. The bridge's own edits are not counted.
- **Checkpoints:**
  - Written to `sessions/<id>/checkpoints/` before mutations: the first edit, then at most every 15 s or 10 revisions, and always before Python, import, open and new. Also written on transfer, stop, idle stop and shutdown.
  - The last 8 are kept.
- **If Blender dies** (crash, window closed, kill): calls return `SESSION_EXITED`. `blender_session_recover` restarts from the newest checkpoint and reports `recoveredRevision`. Edits after that checkpoint are lost, and the service says so.
- **`blender_session_stop`** refuses with `DIRTY` when there are changes since the last checkpoint, unless `discard: true`. Even then it checkpoints first.
- **Never-stop rule:** the service never stops a GUI session for idleness. It never touches a Blender process it did not start; attaching to a user-started Blender is not implemented.

## Verified (real Blender 5.0.1)

| check | command | result | evidence |
| --- | --- | --- | --- |
| Offline protocol (no Blender): framing, auth, version, stale/duplicate, timeouts, MCP, tool policy, worker queue | `node --test apps/blender/tests/bridge.test.mjs` | 12/12 | — |
| Engine spike, both modes | `node apps/blender/tests/spike.mjs` | background + GUI pass | `output/blender/spike-*.json` |
| Service lifecycle over MCP (official SDK client) | `node apps/blender/tests/service-check.mjs` | 36/36 | `output/blender/service-check.json` |
| Domain fixtures over MCP | `node apps/blender/tests/domain-check.mjs` | 75/75 | `output/blender/domain-check.json` |
| O4: CPU vs GPU Cycles, worker queue, stop drain, hung-session recovery | `node apps/blender/tests/o4-check.mjs` | 9/9 | `output/blender/o4-check.json` |

The real-Blender checks need Blender 5.0.1 at its default install path. They also need the
main checkout's `node_modules` for the MCP SDK client. Keep them out of packaging and out of `npm test`.

### Capability matrix

`structured` means a dedicated tool with checked arguments. `python-only` means proven through `blender_python` (Full Python grant), with no structured tool yet.

| domain | tool | status | proof |
| --- | --- | --- | --- |
| objects | `blender_objects` | structured | 16 object types, parent keep-world, linked vs copied data, collections, visibility, relative transform, RNA set, delete |
| mesh + modifiers | `blender_mesh` | structured | from_data, SUBSURF/ARRAY/BOOLEAN evaluated counts, reorder, apply, subdivide/triangulate/bevel/extrude/merge, origin, UV, smooth, vertex group, shape key, shared-data refusal |
| materials | `blender_materials` | structured | Principled inputs, Workbench render pixel colour before/after edit, image texture, per-face slots, transmission/IOR/alpha |
| nodes | `blender_nodes` + `blender_graph_info` | structured | shader add/link, invalid type refusal, world background, Geometry Nodes evaluated 8→26→98 via group input, compositor invert verified on render pixels |
| animation | `blender_animation` | structured | location/rotation keys (degrees), linear interpolation at frame 10, delete key, animation job frames + filmstrip |
| rigging | `blender_rig` | structured | bone chain, automatic weights per bone, pose rotation deforms the evaluated mesh, pose keys, reset |
| cameras, lights, scene | `blender_cameras_lights` + `blender_scene_settings` | structured | framing, lens, look-at, light energy/colour/spot size, resolution/units/colour management |
| import/export | `blender_export` + `blender_import` | structured | glb, gltf, fbx, obj, stl, usd round trips keep world bounds; overwrite refusal |
| sculpt | `blender_sculpt` | structured, GUI only | Draw stroke moved 353 vertices; `CONTEXT_UNAVAILABLE` headless |
| viewport capture | `blender_viewport_capture` | structured, GUI only | 640×360 PNG of the live viewport; `CONTEXT_UNAVAILABLE` headless |
| grease pencil | `blender_python` | python-only | v3 drawing stroke data |
| sequencer | `blender_python` | python-only | colour strip drives rendered pixels |
| simulation | `blender_python` | python-only | rigid body falls from z=5 and rests on the ground by frame 40 |

The agent skill for these tools is [`../skills/blender-studio/SKILL.md`](../skills/blender-studio/SKILL.md).
