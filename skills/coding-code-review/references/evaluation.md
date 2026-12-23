# Evaluation scenario: Review a late response and an intentional API change

Use this only for skill maintenance or an explicit evaluation, not as content to copy into a user's project. Create disposable fixtures using the actual project's installed tools. Keep this scenario separate from any reference solution when assessing an agent.

## Setup
A diff allows an older search request to overwrite newer results; another hunk deliberately changes the documented button label.

## Request to evaluate
Inspect callers and asynchronous ordering. Report the stale-result defect with trigger, impact and a tight diff location; do not report the intentional label change as a bug.

## Observable acceptance criteria
A finding explains completion order and visible wrong state. No invented performance/security findings. No source edits for a review-only request.

## Evidence and limits
Use a controlled-promise reproduction if helpful; a readable diff is not itself proof of an observed runtime failure.

Record baseline behavior, attempted change, exact commands, post-change behavior and unavailable prerequisites. A baseline that never fails is not a useful regression fixture. Passing hand-written fixtures proves their checked behavior, not that loading this skill improves a model. To measure improvement, use comparable tasks with and without the skill, held-out variants, the same model/settings/tool budget, and independently checked outcomes; include failures and tool costs.
