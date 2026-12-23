# Blender bridge contract

Protocol 1 is confirmed for O2. Codex owns this contract and the Nebula host. Claude owns the Blender service and engine protocol. The starting runtime is installed Blender 5.0.1 in managed background and connected GUI modes.

## Nebula to native service

The signed SDK 2 add-on ID is `nebula-blender`. Nebula launches the signed `service/blender-service.mjs` entry with `--data-dir <directory>` and `--blender <approved executable>`. Use MCP over stdio, with diagnostics on stderr. Advertise `blender_capabilities`. The host classifies and allows tools by name, independent of service annotations. Closing stdin releases managed Blender processes and workers.

Report the exact MCP schemas and structured result fields in the scoped journal before connecting the Studio controls. Session state must distinguish a connected MCP service from a ready Blender engine.

## Service to Blender

1. The service listens on `127.0.0.1` at an ephemeral port. Blender connects out. Close the listener once the intended client authenticates.
2. The bridge sends `hello` with protocol, token, mode, engine and capabilities. The service checks the 32-byte random token with a timing-safe comparison and responds with `welcome` and the same token. The bridge checks it too. Pass the token in the worker environment and omit it from logs and command-line arguments.
3. Frames use a four-byte unsigned big-endian length followed by UTF-8 JSON. Cap a frame at 4 MiB.
4. A successful `ping` after `hello` is the readiness signal. Capabilities include `screenLayout`, `drawable`, `engines`, `exporters`, and `cyclesGpuDevices`. A background session can have a screen layout without a drawable context.
5. Requests carry `requestId`, `operation`, `sessionId`, `sceneEpoch`, `expectedRevision`, and `args`. Responses carry `requestId`, `ok`, `sceneEpoch`, `revision`, and either `result` or `error`. A successful mutation advances the revision. Opening a project changes the epoch and resets the revision. A duplicate request returns the stored receipt with `duplicate: true`.

Errors include `WRONG_SESSION`, `STALE_EPOCH`, `STALE_REVISION`, `PATH_DENIED`, `CONTEXT_UNAVAILABLE`, `NOT_FOUND`, `BAD_ARGS`, `EXISTS`, `UNKNOWN_OPERATION`, `OPERATION_FAILED`, and `FRAME_TOO_LARGE`.

## Jobs and artifacts

Jobs return an ID and the scene revision used. Terminal states include `completed`, `failed`, `cancelled`, `interrupted`, and `outcome-unknown`. Cancelled jobs publish no artifacts. See [fixture records](fixtures.json) for success, stale revision and job cancellation examples.

The shipped service contract is documented in [service/README.md](../service/README.md). Its MCP structured result carries job receipts under `result.artifacts` and cached previews under `result.artifact`. Job files live under `<data-dir>/jobs/<jobId>/<filename>`, with opaque handles and hash, size, and scene revision in each receipt. The host verifies the path, file size, and SHA-256 before exposing PNG bytes through `nebula-app://nebula-blender/_artifacts/<handle>` or attaching them to a model turn. Studio uses a native folder picker to grant a project directory for each connection. The service enforces that directory for project files.

## G0 evidence

Codex independently verified Claude's O1 commit `dbba227` on Blender 5.0.1 with isolated profiles. Both background and GUI passed 20 checks covering readiness, scene operations, receipts, render, save copy, reopen and context differences. This evidence covers the engine bridge. The new MCP service and host job integration are verified at G1.
