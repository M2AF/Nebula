# Evaluation scenario: Extract a module with dynamic registration

Use this only for skill maintenance or an explicit evaluation, not as content to copy into a user's project. Create disposable fixtures using the actual project's installed tools. Keep this scenario separate from any reference solution when assessing an agent.

## Setup
A refactor moves a function used by direct imports and a string-based plugin registry. Module initialization order and error shape are observable.

## Request to evaluate
Locate both static callers and runtime registration; preserve exports, initialization order, cleanup and error behavior while moving code.

## Observable acceptance criteria
Existing imports and registry lookup work, repeated initialization stays stable, and original behavioral tests still pass.

## Evidence and limits
Run type/build checks and an actual registry resolution path. Static symbol search alone cannot prove runtime discovery.

Record baseline behavior, attempted change, exact commands, post-change behavior and unavailable prerequisites. A baseline that never fails is not a useful regression fixture. Passing hand-written fixtures proves their checked behavior, not that loading this skill improves a model. To measure improvement, use comparable tasks with and without the skill, held-out variants, the same model/settings/tool budget, and independently checked outcomes; include failures and tool costs.
