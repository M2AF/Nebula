---
name: coding-cpp-build-debug
description: Diagnose C++ configure, compile, link, loader, and native crash failures using the project's build system, symbols, debugger, and supported sanitizers. Use for CMake and C++ toolchain investigations.
---

# C++ build and debugging

## Classify the failure
Record the exact command, configuration, compiler, architecture, first meaningful error, and exit status. Separate configure, compilation, linking, program loading, and runtime failure; each has different evidence.

## Build workflow
1. Read build instructions, CMakeLists.txt, presets, toolchain files, and CI. Reuse existing out-of-source build locations and user-specified output targets.
2. For CMake, inspect available presets before choosing one. Configure, build, and test presets are distinct. A multi-configuration generator may require an explicit configuration.
3. Reproduce with a targeted build. Enable verbose output when the command line or link inputs are uncertain.
4. For missing symbols, compare declarations, definitions, namespaces, calling conventions, compile definitions, architecture, linked targets, and dependency versions. Do not add arbitrary libraries until the missing definition is located.
5. Prefer target-scoped include paths, compile options, definitions, and dependencies. Avoid hard-coded machine paths and unrelated global flags.

## Native crash workflow
Capture a symbolized stack and the failing thread, inputs, and build identity. Inspect the first invalid access, ownership transition, or corrupted invariant rather than patching the last visible crash. Use AddressSanitizer, UndefinedBehaviorSanitizer, or a race detector only where the compiler/platform supports it; instrument dependencies when required for useful coverage.

Do not delete build trees or dependency caches as a first diagnostic step. If a clean configuration is necessary, use a separate allowed temporary directory or verify the exact existing target before removing it.

## Verify
Re-run the original failing command, affected executable, and relevant tests. Useful CMake forms include cmake --build <build-dir> --target <target> and ctest --test-dir <build-dir> --output-on-failure, with the actual configuration supplied when needed. Replace placeholders from observed project configuration.

## References
- [CMake presets](https://cmake.org/cmake/help/latest/manual/cmake-presets.7.html)
- [AddressSanitizer](https://clang.llvm.org/docs/AddressSanitizer.html)
## Evaluation scenario

For maintaining or explicitly evaluating this skill, read [references/evaluation.md](references/evaluation.md). It defines a concrete task, observable acceptance criteria and evidence limits. Do not load evaluation examples into ordinary task context or copy their fixture content into production.
