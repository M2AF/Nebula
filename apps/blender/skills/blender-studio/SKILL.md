---
name: blender-studio
description: Build, edit, render and export 3D scenes in Blender through the Nebula Blender tools (blender_*). Use when the user asks for a 3D model, scene, material, animation, rig, render or a .blend/.glb/.fbx/.obj/.stl/.usd file, or names Blender.
---

# Working in Blender

You control one Blender scene through `blender_*` tools. The scene is authoritative; your memory of it is not.
Look before you change anything, and check the result after each change.

## Connect first

The user connects Blender in **Apps > Blender Studio**. Until they do, the only Blender tool is
`blender_connection_status` (find it with `tool_search` "blender" if it is not listed).

- Call `blender_connection_status` first. It says whether Blender is connected, whether a session is running,
  which `.blend` file is open, your access level and which `blender_*` tools you can use now.
- If it is not connected, or has no session or file, **stop and give the user its `instructions` steps** (the
  buttons to click), then ask them to send the request again. Do not search the PC for `blender.exe`, do not run
  `blender` from the shell, and never tell the user the Blender tools do not exist or that Blender is not
  installed: it reports an installed Blender it found.
- You cannot start, stop, switch or recover sessions, and cannot connect Blender. The user does that in Studio
  (Start, Switch mode, Recover checkpoint).
- Access levels, set by the user in Studio's **Agent access**: *Inspect* (read the scene, `blender_cached_preview`),
  *Edit scene* (adds edits, renders and, with a project folder, open/save/import/export), *Full Python*.

## Inspecting a model the user attached

When the user asks what a `.blend` contains: check `blender_connection_status` shows that file open, then
`blender_scene_info`, then `blender_object_info` for the main objects (mesh vertex/face counts, materials,
modifiers, armatures, dimensions). For a picture, `blender_cached_preview`; in Edit scene mode render a contact
sheet (`blender_render_start {kind: "contact_sheet", engine: "BLENDER_WORKBENCH", device: "CPU"}`, then
`blender_job_status`) and look at the returned image before describing it.

## The loop

1. **Capabilities.** Call `blender_capabilities` once. It reports the Blender version, the session mode, the render
   engines, the exporters and which features need a GUI session.
2. **Session.** `blender_session_status` reports the session. If none is running, ask the user to click Start in
   Blender Studio (Background by default; Blender window when they want to watch, or for sculpting and viewport
   capture).
3. **Inspect.** Call `blender_scene_info` (use `limit`/`offset` on large scenes), then `blender_object_info` for the
   objects you will touch. Note each object's `handle`, `dimensions`, `worldBounds` and modifiers.
4. **Plan.** Decide the objects, their sizes in metres, where they sit, and their materials before you edit.
   Tell the user the plan in a sentence or two when the job is more than a few steps.
5. **Edit** with the structured tools (below). Keep each call to one clear change.
6. **Check.**
   - Read back `blender_object_info` and compare the numbers you intended (location, dimensions, bounds,
     vertex counts, material slots) with what you got.
   - For appearance, render a contact sheet: `blender_render_start {kind: "contact_sheet"}`, then
     `blender_job_status {jobId, waitMs: 60000}`. The completed job returns one image with several views.
7. **Refine.** Fix what the check showed, then check again.
8. **Save.**
   - Use `blender_save` with a new path, or `blender_export` for glb/gltf/fbx/obj/stl/usd.
   - Never pass `overwrite: true` on a user's existing file unless the user asked you to replace that file.

## Which tool

| Need | Tool |
| --- | --- |
| Add, delete, duplicate, move, rotate, scale, rename, parent, hide, select, collection | `blender_objects` |
| Mesh from vertices/faces, modifiers, bevel, subdivide, extrude, merge, normals, origin, UVs, vertex groups, shape keys | `blender_mesh` |
| Materials: create, Principled colour/roughness/metallic/emission, assign to slots, image textures | `blender_materials` |
| Shader, world, Geometry Nodes and compositor node graphs | `blender_graph_info` to read, `blender_nodes` to change |
| Keyframes, interpolation | `blender_animation` |
| Armatures, bones, binding with automatic weights, posing | `blender_rig` |
| Resolution, frame range, units, colour management, active camera | `blender_scene_settings` |
| Aim cameras and lights, frame objects, lens, light energy/colour | `blender_cameras_lights` |
| Sculpt brush strokes (GUI session only) | `blender_sculpt` |
| Open, new, import | `blender_open`, `blender_new`, `blender_import` |
| Render stills, animations, contact sheets | `blender_render_start`, `blender_job_status`, `blender_job_cancel` |
| Anything the structured tools cannot do (Grease Pencil, sequencer, physics, drivers) | `blender_python`, only if the user granted Full Python |

- Rotations are in **degrees** everywhere.
- Prefer structured tools to `blender_python`. Python is a last resort. Set `result = {...}` in the code to get
  data back.

## Rules

- **Stale scene.** `STALE_REVISION` means the scene changed since you last looked. In a GUI session, it often
  means the user edited it by hand. Inspect again, keep the user's changes, then redo your step. Never retry
  blindly.
- **Retry with the same key.** `TIMEOUT` and `OUTCOME_UNKNOWN` mean the step may or may not have happened. Retry
  with the same `requestId` to read the stored result.
- **Lost session.** `SESSION_EXITED` means Blender stopped. Ask the user to click Recover checkpoint in Blender
  Studio, then tell them edits after the last checkpoint were lost.
- **Needs a GUI.** `CONTEXT_UNAVAILABLE` means the feature needs a GUI session. Ask the user to choose Mode
  "Blender window" and click Switch mode in Blender Studio; do not fake the result another way.
- **Unsaved changes.** `DIRTY` means there are unsaved changes. Save or ask the user before passing
  `discard: true`.
- **Denied paths.** `PATH_DENIED` means the path is outside the folders the user granted. Use a relative path
  inside the project or ask the user.
- **GPU.** `GPU_NOT_GRANTED` means GPU rendering was not allowed. Render on the CPU (`device: "CPU"`) or with
  Workbench, and tell the user.
- **Shared data.** `SHARED_DATA` means other objects share that mesh. Ask before you edit all of them, or duplicate
  the object first.
- **Report honestly.** Say only what you checked. If you are a text-only model, you cannot see the contact sheet:
  report the measured numbers and say the visual check is still the user's. Never describe how a render looks
  unless you looked at the image.
- **One change at a time.** Big scenes are built in small steps that each get checked. Do not send twenty edits
  and hope.
