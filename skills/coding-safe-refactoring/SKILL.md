---
name: coding-safe-refactoring
description: Restructure software while preserving its required observable behavior, public contracts, state semantics, and resource lifetime. Use for extraction, module moves, interface cleanup, or internal simplification with compatibility requirements.
---

# Safe refactoring

## Identify invariants
Read the owning code, callers, tests, current diff, and project instructions. State the behavior that must stay stable: inputs/outputs, errors, ordering, side effects, persistence, timing requirements, and supported platforms. Distinguish a requested behavior change from a pure refactor.

## Refactor
1. Locate public exports, dynamic imports, reflection, serialization keys, configuration names, and dependency injection registrations that ordinary symbol search may miss.
2. Change cohesive boundaries in reviewable steps. Keep behavior changes separate where practical so regressions can be attributed.
3. Preserve initialization order, cancellation, ownership, and cleanup. Moving code can change closure capture, this binding, module side effects, transaction boundaries, and resource lifetime.
4. Update callers and tests consistently. Retain compatibility adapters only when consumers actually require them; avoid permanent abstractions for hypothetical use cases.
5. Keep generated files generated through their existing tools. Avoid unrelated formatting churn or modifying another agent's work.

## Verify
Run existing behavior checks before changing fragile logic when practical, then repeat the affected checks. Use characterization coverage for important undocumented behavior when the risk justifies it. Check build/type resolution after module moves and exercise runtime discovery for dynamically registered components. Inspect the final diff for accidental API or data-format changes.

## Deliver
Explain what structure changed and why, which behavior was preserved, and the checks supporting that claim. Do not claim full equivalence from a small test suite; state significant untested paths when they affect confidence.
## Evaluation scenario

For maintaining or explicitly evaluating this skill, read [references/evaluation.md](references/evaluation.md). It defines a concrete task, observable acceptance criteria and evidence limits. Do not load evaluation examples into ordinary task context or copy their fixture content into production.
