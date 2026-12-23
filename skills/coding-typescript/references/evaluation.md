# Evaluation scenario: Untrusted union input and project typecheck

Use this only for skill maintenance or an explicit evaluation, not as content to copy into a user's project. Create disposable fixtures using the actual project's installed tools. Keep this scenario separate from any reference solution when assessing an agent.

## Setup
A handler asserts untrusted JSON as a discriminated union and accesses a variant-only field. The repository has inherited strict settings and a separate build config.

## Request to evaluate
Accept unknown, validate/narrow the actual variants at runtime and preserve the existing tsconfig chain. Fix the contract rather than adding any or disabling strictness.

## Observable acceptance criteria
Invalid data yields the documented error, valid variants behave correctly, and the project-configured typecheck passes without broad assertions.

## Evidence and limits
Use the installed compiler via the project script/config; passing one source filename directly may bypass intended settings. Runtime and type checks are separate.

Record baseline behavior, attempted change, exact commands, post-change behavior and unavailable prerequisites. A baseline that never fails is not a useful regression fixture. Passing hand-written fixtures proves their checked behavior, not that loading this skill improves a model. To measure improvement, use comparable tasks with and without the skill, held-out variants, the same model/settings/tool budget, and independently checked outcomes; include failures and tool costs.
