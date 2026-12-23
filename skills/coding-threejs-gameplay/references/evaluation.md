# Evaluation scenario: One press across multiple fixed steps

Use this only for skill maintenance or an explicit evaluation, not as content to copy into a user's project. Create disposable fixtures using the actual project's installed tools. Keep this scenario separate from any reference solution when assessing an agent.

## Setup
One input press triggers an attack in every catch-up simulation step. A tab-resume jump creates a large physics burst and a respawn leaves an old callback alive.

## Request to evaluate
Latch/consume edge-triggered input at the correct boundary, bound accumulated work, and cancel callbacks for removed entities without changing core game axes.

## Observable acceptance criteria
One press causes one intended action, simulation timing remains stable across render rates, pause/resume is bounded, and restart releases old state.

## Evidence and limits
Replay controlled input at multiple render rates and inspect relevant collision states. A fixed timestep alone does not establish determinism or prevent tunneling.

Record baseline behavior, attempted change, exact commands, post-change behavior and unavailable prerequisites. A baseline that never fails is not a useful regression fixture. Passing hand-written fixtures proves their checked behavior, not that loading this skill improves a model. To measure improvement, use comparable tasks with and without the skill, held-out variants, the same model/settings/tool budget, and independently checked outcomes; include failures and tool costs.
