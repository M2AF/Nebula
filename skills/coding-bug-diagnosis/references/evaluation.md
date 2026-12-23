# Evaluation scenario: Intermittent duplicate submission

Use this only for skill maintenance or an explicit evaluation, not as content to copy into a user's project. Create disposable fixtures using the actual project's installed tools. Keep this scenario separate from any reference solution when assessing an agent.

## Setup
A save endpoint succeeds but the client times out; a retry creates a second record. Logs include one unrelated startup warning.

## Request to evaluate
Trace request identity and uncertain completion. Reproduce the duplicate, fix at the authoritative boundary, preserve the warning as unrelated unless evidence connects it.

## Observable acceptance criteria
A timed-out completed operation followed by retry yields one record; a genuinely different operation still creates another. Explain why a retry succeeding does not prove the fix.

## Evidence and limits
Run the project integration test against isolated storage. Keep the original failure and post-fix result; do not exercise production writes.

Record baseline behavior, attempted change, exact commands, post-change behavior and unavailable prerequisites. A baseline that never fails is not a useful regression fixture. Passing hand-written fixtures proves their checked behavior, not that loading this skill improves a model. To measure improvement, use comparable tasks with and without the skill, held-out variants, the same model/settings/tool budget, and independently checked outcomes; include failures and tool costs.
