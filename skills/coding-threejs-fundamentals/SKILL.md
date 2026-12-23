---
name: coding-threejs-fundamentals
description: Implement and debug Three.js scenes, cameras, transforms, rendering, materials, glTF loading, resize behavior, animation loops, and resource cleanup. Use for core Three.js rendering work rather than gameplay architecture or performance profiling.
---

# Three.js fundamentals

## Inspect
Read the installed Three.js version, renderer choice, import conventions, scene lifecycle, and asset pipeline. Match addons to that version. Check official documentation or installed source for APIs that may have changed; do not mix examples from different releases or WebGL/WebGPU renderers.

## Implement
1. Establish the renderer, scene, camera, and one owned animation loop. Avoid creating another loop when the engine already provides one.
2. Track local versus world coordinates. Update transforms before dependent raycasts or bounds queries where the framework requires it. Reuse vectors/quaternions in hot paths.
3. Resize to the canvas display dimensions and update camera projection. Use the appropriate projection update for perspective or orthographic cameras. Apply a deliberate pixel-ratio budget.
4. Respect color-space annotations for color textures and keep non-color data maps in the appropriate data space. Inspect lighting, tone mapping, exposure, and material settings together.
5. Handle asset load failure and late completion after scene disposal. Preserve glTF hierarchy and animations; inspect asset scale and orientation before applying corrective transforms.
6. On teardown, stop owned loops, detach controls/listeners, and release owned GPU resources. Removing an object from the scene does not by itself dispose its geometry, materials, or textures. Do not dispose shared resources while other objects still use them.

## Verify
Render the actual scene, inspect console errors, and exercise resize and mount/unmount. Verify camera framing, asset visibility, loading failure, and pointer interaction where affected. A build passing does not prove correct rendering. If no rendering tool is available, report that visual verification remains unperformed.

## References
- [Three.js manual](https://threejs.org/manual/)
- [Three.js source and versioned releases](https://github.com/mrdoob/three.js)
## Evaluation scenario

For maintaining or explicitly evaluating this skill, read [references/evaluation.md](references/evaluation.md). It defines a concrete task, observable acceptance criteria and evidence limits. Do not load evaluation examples into ordinary task context or copy their fixture content into production.
