---
name: coding-code-review
description: Review software changes for actionable correctness, security, concurrency, compatibility, and resource-lifetime defects. Use for requested code reviews or a focused final review of a coding change; prioritize evidenced problems over stylistic preferences.
---

# Code review

## Establish scope
Read the requested diff or files, applicable instructions, relevant contracts, and tests. Inspect callers and owning code where needed to understand the change. Respect the requested review scope; distinguish introduced defects from supported pre-existing issues.

## Investigate
1. Trace changed inputs through branches, state transitions, side effects, and cleanup. Check invalid input, empty cases, duplicate operations, partial failure, and cancellation when relevant.
2. Review authorization at resource boundaries, untrusted input handling, secret exposure, and unsafe execution when those paths are affected.
3. Inspect async ordering, thread safety, lock scope, stale callbacks, object lifetime, and resource disposal where applicable.
4. Check API/ABI contracts, persistence formats, dependency versions, build configuration, and platform assumptions for compatibility problems.
5. Read tests for what they actually establish. Run a focused reproduction or check when it can resolve a potential finding safely.

## Findings
Report a finding only when you can explain a concrete trigger, incorrect behavior, and why the changed code causes it. Point to a tight file/line location and give a proportionate severity. Describe the user or system impact and a viable correction without rewriting the whole patch.

Separate uncertainty from verified facts. Do not invent defects to fill a quota, flag unsupported hypothetical requirements, or treat personal style as a correctness bug. If no actionable issue is found, say so and mention meaningful verification gaps. A review finding is not authorization to apply changes unless the task includes fixes.
## Evaluation scenario

For maintaining or explicitly evaluating this skill, read [references/evaluation.md](references/evaluation.md). It defines a concrete task, observable acceptance criteria and evidence limits. Do not load evaluation examples into ordinary task context or copy their fixture content into production.
## Review workflow selection

For a requested review, use this skill directly. If another agent explicitly delegates a defect-only review and review-agent is available, use that focused contract rather than stacking two review checklists. Neither workflow authorizes fixes or public review comments by itself.
