# Evaluation scenario: Measured draw-call versus pixel-cost optimization

Use this only for skill maintenance or an explicit evaluation, not as content to copy into a user's project. Create disposable fixtures using the actual project's installed tools. Keep this scenario separate from any reference solution when assessing an agent.

## Setup
A repeatable scene has many identical meshes; another scene is dominated by shadows and postprocessing at a high pixel ratio.

## Request to evaluate
Measure CPU/GPU indicators and comparable frame-time scenarios; optimize the demonstrated bottleneck while preserving picking, culling and visual output.

## Observable acceptance criteria
Report before/after settings and frame-time evidence for the same route/device/viewport/cache state; do not call a lower-resolution image an equivalent-quality speedup.

## Evidence and limits
Warm assets, use repeatable interactions, and inspect output after each change. If GPU timing is unavailable, mark conclusions as indirect.

Record baseline behavior, attempted change, exact commands, post-change behavior and unavailable prerequisites. A baseline that never fails is not a useful regression fixture. Passing hand-written fixtures proves their checked behavior, not that loading this skill improves a model. To measure improvement, use comparable tasks with and without the skill, held-out variants, the same model/settings/tool budget, and independently checked outcomes; include failures and tool costs.
