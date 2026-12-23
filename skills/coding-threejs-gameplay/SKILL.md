---
name: coding-threejs-gameplay
description: Implement Three.js gameplay systems including input, fixed-step simulation, movement, collisions, animation state, camera controllers, and game-state transitions. Use for interactive game behavior rather than standalone scene rendering.
---

# Three.js gameplay

## Define observable behavior
Inspect the current game loop, input abstraction, physics engine, world units, coordinate convention, and entity lifecycle. State the action and its expected result before changing mechanics. Reuse the engine's existing systems.

## Implement
1. Separate input sampling, simulation, and presentation. Buffer edge-triggered input so multiple simulation steps do not repeat a single press.
2. Use a fixed simulation step when physics or deterministic timing requires it. Bound accumulated catch-up work and handle pause/background/resume without a large time jump. Interpolate presentation where useful.
3. Give position authority to one system. Do not let both physics and rendering independently overwrite the same transform. Convert world/local coordinates and collider offsets explicitly.
4. Choose collision handling appropriate to speed and shape. Test tunneling, slopes, steps, grounded detection, and spawn overlap where relevant.
5. Model animation and gameplay transitions explicitly. Avoid restarting the same animation every frame; clean up mixer/event subscriptions when an entity despawns.
6. Keep the camera's smoothing and collision separate from simulation authority. Define input ownership for pointer lock, UI focus, gamepads, and touch according to supported platforms.
7. Make spawn, death, restart, and scene exit release timers, bodies, listeners, and callbacks. Ensure delayed events cannot act on removed entities.

## Verify
Exercise movement and action behavior at different rendering frame rates, after pause/resume, and across restart. Test relevant collision boundaries and supported input devices. For timing changes, compare simulation outcomes rather than judging smoothness alone. Report unsupported or untested devices.

## References
- [Three.js manual](https://threejs.org/manual/)
- Use the installed physics engine's official documentation for controller and collision APIs.
## Evaluation scenario

For maintaining or explicitly evaluating this skill, read [references/evaluation.md](references/evaluation.md). It defines a concrete task, observable acceptance criteria and evidence limits. Do not load evaluation examples into ordinary task context or copy their fixture content into production.
