---
name: coding-feature-implementation
description: Deliver an authorized software feature through existing architecture with clear acceptance criteria, complete data flow, failure handling, and appropriate verification. Use for concrete implementation requests rather than open-ended architecture advice.
---

# Feature implementation

## Define done
Translate the request into observable acceptance criteria: user trigger, successful result, relevant failure behavior, and compatibility constraints. Infer routine choices from the repository. Ask only when a missing decision materially blocks correct work; continue independent work where possible.

## Build the complete path
1. Inspect instructions, existing changes, the owning code, nearby patterns, and available verification commands.
2. Map the affected UI/API/storage/runtime boundaries. Identify contracts that must change together and external actions that need separate authorization.
3. Prefer a complete vertical slice through existing architecture. Avoid unrelated refactoring and new dependencies when existing facilities suffice.
4. Implement real state changes and persistence where requested. Handle relevant empty, loading, error, retry, cancellation, and cleanup behavior rather than only a static success display.
5. Keep validation and authorization at authoritative boundaries. Preserve compatibility or explicitly implement the requested migration using the project's conventions.
6. Inspect the diff for unintended files, generated output, secrets, placeholder implementations, and changes belonging to others.

## Verify and deliver
Exercise the acceptance criteria with the appropriate compiler, tests, browser, or runtime. Use meaningful tests for behavior with regression risk; a reversible copy or styling edit may only need direct inspection. Complete required project checks. Summarize the resulting behavior, verification, and material limitations. Do not claim deployment, packaging, or an external write unless performed and observed.

If the user asks for working code, proceed from planning to implementation and verification. Skill instructions do not grant permission for unrelated publishing, destructive operations, or messages to others.
## Evaluation scenario

For maintaining or explicitly evaluating this skill, read [references/evaluation.md](references/evaluation.md). It defines a concrete task, observable acceptance criteria and evidence limits. Do not load evaluation examples into ordinary task context or copy their fixture content into production.
## Workflow selection

This is the focused feature workflow. An existing fullstack-iteration skill can route a larger task here; do not repeat both workflows or require every language/runtime skill for a small change. Load only guidance that changes implementation decisions.
