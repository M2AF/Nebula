---
name: coding-testing-verification
description: Choose, run, and interpret meaningful software checks for a specific change, including regression tests, typechecks, integration tests, and runtime validation. Use when verifying behavior or diagnosing test failures rather than mechanically maximizing test count.
---

# Testing and verification

## Choose evidence that matches the claim
1. Read repository scripts, CI requirements, and the changed behavior. Identify the boundary where an incorrect implementation would be observable.
2. Select the smallest reliable check that distinguishes correct from incorrect behavior. Add broader checks when shared contracts, dependencies, migrations, or build outputs are affected.
3. Prefer behavior assertions over private implementation details, exact incidental wording, or snapshots with no reviewed meaning. Test relevant boundary and failure cases.
4. For a bug regression, confirm the test exposes the original failure when practical. Do not rewrite expectations solely to make current output pass.
5. Keep fixtures deterministic and isolated. Control clocks, random seeds, and network dependencies when they obscure the behavior. Mock unrelated boundaries while retaining the integration being verified.

## Run and interpret
- Use the existing package manager, runner, toolchain, and configuration. Check the exit status and final summary, including skipped tests and incomplete runs.
- On failure, determine whether the cause is the change, a prior defect, environment, or a test problem using evidence. Do not label a failure pre-existing without a comparison or other support.
- Avoid arbitrary sleeps and blind retries. For async tests, wait for the actual observable condition with a bounded deadline.
- A typecheck does not establish runtime correctness; a unit test does not establish packaging or rendering; a screenshot does not establish interaction.
- Once relevant checks pass, repeat or broaden only for a new change, failure, or unresolved risk.

## Report
State executed commands and results, including failures and skips. Clearly identify checks that were unavailable or only suggested. Do not infer an improvement in model coding quality merely from skill syntax checks or skill discovery; that needs representative before/after task evaluation.
## Evaluation scenario

For maintaining or explicitly evaluating this skill, read [references/evaluation.md](references/evaluation.md). It defines a concrete task, observable acceptance criteria and evidence limits. Do not load evaluation examples into ordinary task context or copy their fixture content into production.
