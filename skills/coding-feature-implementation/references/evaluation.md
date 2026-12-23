# Evaluation scenario: Complete a cancellable saved filter feature

Use this only for skill maintenance or an explicit evaluation, not as content to copy into a user's project. Create disposable fixtures using the actual project's installed tools. Keep this scenario separate from any reference solution when assessing an agent.

## Setup
The UI can display a new filter but the API, persistence and reload behavior have not been connected. Existing filters must remain compatible.

## Request to evaluate
Establish observable acceptance criteria and implement the complete existing UI/API/storage path with useful loading, failure and cancellation states.

## Observable acceptance criteria
A saved filter survives reload, a failed save preserves user input, stale responses cannot overwrite newer selections, and existing filters still load.

## Evidence and limits
Run affected integration/type/browser checks. Do not substitute a hard-coded success toast or unrelated architecture migration.

Record baseline behavior, attempted change, exact commands, post-change behavior and unavailable prerequisites. A baseline that never fails is not a useful regression fixture. Passing hand-written fixtures proves their checked behavior, not that loading this skill improves a model. To measure improvement, use comparable tasks with and without the skill, held-out variants, the same model/settings/tool budget, and independently checked outcomes; include failures and tool costs.
