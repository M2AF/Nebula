---
name: coding-cpp
description: Implement and review modern C++ ownership, object lifetimes, RAII, move semantics, templates, bounds, and concurrency. Use for C++ source changes; use coding-cpp-build-debug for build-system and native crash investigations.
---

# Modern C++ development

## Establish constraints
Inspect the configured C++ standard, compiler, target platform, exception/RTTI settings, ABI boundaries, and nearby conventions. Use features supported by that configuration rather than assuming the latest standard.

## Implement
1. Give every resource an explicit owner. Prefer RAII and value semantics; use unique_ptr for exclusive dynamic ownership and shared_ptr only for genuinely shared lifetime.
2. Treat raw pointers, references, spans, iterators, and string_view as non-owning unless the contract says otherwise. Check that their owners outlive every use.
3. Check container invalidation and reallocation before retaining pointers or iterators. A moved-from object remains valid only within its specified guarantees.
4. Prefer the rule of zero. If custom copy/move/destruction is necessary, review the complete set and exception guarantees together. Do not mark a potentially throwing move noexcept without justification.
5. Check signed/unsigned conversions, overflow, bounds, initialization, and narrowing at data boundaries. Avoid relying on undefined behavior or platform-dependent layout.
6. Define thread ownership and synchronization for shared state. A data race is not repaired by volatile. Review callback captures and background work for dangling this references.
7. Preserve ABI, serialization layouts, and exported interfaces when required. Validate template changes at actual instantiation sites.

## Verify
Build the affected target using the project's configured toolchain. Run relevant tests, and use available sanitizers or static analysis when lifetime, bounds, or concurrency behavior changed. Do not claim a sanitizer result for an unsupported or unexecuted target.

## References
- [C++ Core Guidelines](https://isocpp.github.io/CppCoreGuidelines/CppCoreGuidelines)
- [Clang diagnostics and tools](https://clang.llvm.org/docs/)
## Evaluation scenario

For maintaining or explicitly evaluating this skill, read [references/evaluation.md](references/evaluation.md). It defines a concrete task, observable acceptance criteria and evidence limits. Do not load evaluation examples into ordinary task context or copy their fixture content into production.
