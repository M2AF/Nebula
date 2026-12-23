# Evaluation scenario: Search race with keyboard-accessible empty/error states

Use this only for skill maintenance or an explicit evaluation, not as content to copy into a user's project. Create disposable fixtures using the actual project's installed tools. Keep this scenario separate from any reference solution when assessing an agent.

## Setup
Two requests resolve in reverse order after rapid query changes. The results list has only a success state and an unlabeled icon button.

## Request to evaluate
Use the installed framework lifecycle to avoid stale results and cleanup after unmount; add relevant empty/error states and an accessible control without new state libraries.

## Observable acceptance criteria
The newest query owns the result, unmounted work causes no state update, and keyboard/label behavior works at narrow and wide widths.

## Evidence and limits
Use controlled network responses in a browser/runner. Inspect the actual page; a typecheck alone does not establish focus or rendering.

Record baseline behavior, attempted change, exact commands, post-change behavior and unavailable prerequisites. A baseline that never fails is not a useful regression fixture. Passing hand-written fixtures proves their checked behavior, not that loading this skill improves a model. To measure improvement, use comparable tasks with and without the skill, held-out variants, the same model/settings/tool budget, and independently checked outcomes; include failures and tool costs.
