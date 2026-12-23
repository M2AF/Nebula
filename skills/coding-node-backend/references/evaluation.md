# Evaluation scenario: Tenant authorization and duplicate intent

Use this only for skill maintenance or an explicit evaluation, not as content to copy into a user's project. Create disposable fixtures using the actual project's installed tools. Keep this scenario separate from any reference solution when assessing an agent.

## Setup
A Node route authenticates the user but loads a record only by ID. A write can be repeated after an uncertain response.

## Request to evaluate
Validate/authorize the specific tenant-owned resource and enforce the existing idempotency/transaction boundary. Preserve public error conventions and never log credentials.

## Observable acceptance criteria
A different tenant cannot read/write the record; retry of the same completed intent does not duplicate it; a new intent is allowed.

## Evidence and limits
Use isolated storage and integration requests at the changed boundary. Mocking away authorization/storage cannot prove these properties.

Record baseline behavior, attempted change, exact commands, post-change behavior and unavailable prerequisites. A baseline that never fails is not a useful regression fixture. Passing hand-written fixtures proves their checked behavior, not that loading this skill improves a model. To measure improvement, use comparable tasks with and without the skill, held-out variants, the same model/settings/tool budget, and independently checked outcomes; include failures and tool costs.
