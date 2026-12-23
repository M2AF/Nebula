---
name: coding-bug-diagnosis
description: Reproduce and repair software defects using runtime evidence, focused hypotheses, and verification of the original failure. Use for exceptions, incorrect behavior, regressions, and intermittent coding problems.
---

# Bug diagnosis and repair

## Establish the failure
Capture the trigger, expected result, actual result, environment, and smallest available reproduction. Inspect relevant logs, full diagnostics, configuration, and current changes. If reproduction is unavailable, state that and investigate useful static evidence without inventing an observed failure.

## Diagnose
1. Trace the failing path and its dependencies. Separate the symptom from the earliest violated invariant.
2. Form a specific hypothesis and choose an observation that could disprove it. Add narrow temporary instrumentation when it resolves uncertainty; avoid exposing secrets.
3. Change one causal factor at a time where practical. Check input shape, ordering, resource lifetime, boundary conditions, and version/configuration differences.
4. For intermittent failures, record timing and state transitions. A successful retry is evidence of intermittency, not proof of repair.
5. When a hypothesis fails, use the result to narrow the next one. Do not accumulate speculative patches, longer delays, catch-all exceptions, or disabled checks.

## Repair
Fix the cause at its owning layer while preserving the requested behavior and existing public contracts. Handle relevant failure paths and cleanup. A dependency change should have an evidenced reason and use the repository's package manager.

## Verify
Re-run the original reproduction and a relevant neighboring case. Add a regression test when the failure has a stable, meaningful automated reproduction; avoid tests that merely mirror the patch. Run the affected build/typecheck if required. Report what failed before, what changed, and what passed after. If a live dependency or device is unavailable, distinguish the verified fix from the remaining operational check.
## Evaluation scenario

For maintaining or explicitly evaluating this skill, read [references/evaluation.md](references/evaluation.md). It defines a concrete task, observable acceptance criteria and evidence limits. Do not load evaluation examples into ordinary task context or copy their fixture content into production.
