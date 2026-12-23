---
name: coding-threejs-performance
description: Profile and optimize Three.js frame time, draw calls, allocations, asset memory, instancing, and GPU resource lifetime. Use for measured rendering performance or memory problems and explicit performance budgets.
---

# Three.js performance

## Measure before changing
Record the scene, device, renderer, viewport, pixel ratio, asset state, and reproducible interaction. Compare frame-time distributions and pauses, not only average FPS. Separate startup/loading from steady-state rendering and CPU work from GPU cost.

## Diagnose
- Inspect renderer statistics for draws, triangles, geometries, and textures where supported. These counts are indicators, not direct GPU-memory measurements.
- Use a CPU performance trace for main-thread work, garbage collection, layout, and event processing. GPU timing support varies; report when only indirect evidence is available.
- Repeat the same route through the scene after assets are warm. Check whether resource counts stabilize after scene teardown rather than expecting every internal renderer cache to reach zero.

## Optimize the measured bottleneck
1. Reduce unnecessary work before introducing new architecture.
2. Consider instancing or batching for compatible repeated objects. Preserve per-instance picking, culling, materials, and updates.
3. Evaluate pixel ratio, shadow resolution/update frequency, transparent overdraw, postprocessing, and light count for GPU-bound scenes.
4. Reuse hot-path objects when allocation is measured as a problem. Avoid a full scene traversal or asset rebuild every frame without need.
5. Budget texture dimensions and formats, loading concurrency, and geometry complexity. Compressed assets require compatible loaders/decoders and target support.
6. Dispose resources according to ownership. Track shared textures/materials so cleanup neither leaks nor invalidates active objects.

## Verify
Repeat the baseline scenario on the same configuration and report before/after measurements. Check visual output and interaction after the optimization. Do not claim an improvement from unrelated scene, viewport, hardware, or cache changes. State the tested device and remaining bottleneck.

## References
- [Three.js manual](https://threejs.org/manual/)
- [Chrome DevTools performance](https://developer.chrome.com/docs/devtools/performance)
## Evaluation scenario

For maintaining or explicitly evaluating this skill, read [references/evaluation.md](references/evaluation.md). It defines a concrete task, observable acceptance criteria and evidence limits. Do not load evaluation examples into ordinary task context or copy their fixture content into production.
