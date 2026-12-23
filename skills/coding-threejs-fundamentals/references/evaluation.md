# Evaluation scenario: Shared texture and scene remount

Use this only for skill maintenance or an explicit evaluation, not as content to copy into a user's project. Create disposable fixtures using the actual project's installed tools. Keep this scenario separate from any reference solution when assessing an agent.

## Setup
Two meshes share a texture; disposing one scene deletes it while the other still renders. A remount also adds a second animation loop and resize listener.

## Request to evaluate
Define shared resource ownership and owned teardown. Preserve the active renderer/axes and update the correct camera projection on resize.

## Observable acceptance criteria
The surviving mesh retains its texture, repeated mount/unmount does not multiply loops/listeners, and narrow/wide rendering stays framed.

## Evidence and limits
Use the installed Three.js version and render the scene. Geometry/texture counts are indicators, not precise memory measurements.

Record baseline behavior, attempted change, exact commands, post-change behavior and unavailable prerequisites. A baseline that never fails is not a useful regression fixture. Passing hand-written fixtures proves their checked behavior, not that loading this skill improves a model. To measure improvement, use comparable tasks with and without the skill, held-out variants, the same model/settings/tool budget, and independently checked outcomes; include failures and tool costs.
