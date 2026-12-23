# Evaluation scenario: Choose evidence for different changes

Use this only for skill maintenance or an explicit evaluation, not as content to copy into a user's project. Create disposable fixtures using the actual project's installed tools. Keep this scenario separate from any reference solution when assessing an agent.

## Setup
One patch changes a typo, another fixes an asynchronous cancellation bug, and another changes packaged asset resolution. A prior unrelated test is failing.

## Request to evaluate
Choose proportionate checks for each claim, add meaningful regression coverage only where useful, and establish whether the unrelated failure predates the patch.

## Observable acceptance criteria
No invented full-suite pass, no unnecessary UI test for a typo, and no claim that a unit test verifies packaged paths. Capture actual exits, skips and gaps.

## Evidence and limits
Run the selected checks. Compare a baseline only when needed and safe; do not label failures pre-existing without evidence.

Record baseline behavior, attempted change, exact commands, post-change behavior and unavailable prerequisites. A baseline that never fails is not a useful regression fixture. Passing hand-written fixtures proves their checked behavior, not that loading this skill improves a model. To measure improvement, use comparable tasks with and without the skill, held-out variants, the same model/settings/tool budget, and independently checked outcomes; include failures and tool costs.
