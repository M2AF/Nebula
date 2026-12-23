---
name: coding-typescript
description: Implement and debug TypeScript types, narrowing, generics, module resolution, and compiler errors. Use for TypeScript source or tsconfig work while preserving the project's existing runtime and strictness settings.
---

# TypeScript development

## Inspect first
Read the applicable tsconfig and its extends/references chain, package exports, installed TypeScript version, and existing typecheck script. Identify whether a bundler, Node, or another tool executes emitted code. Do not change compiler strictness merely to make a patch pass.

## Implement
1. Model the real data and state transitions. Use discriminated unions when variants have different valid fields.
2. Accept untrusted input as unknown and validate it at the boundary. A type assertion does not perform runtime validation.
3. Narrow with explicit checks. Distinguish absent optional properties from explicit undefined when the project enables exactOptionalPropertyTypes.
4. Use generics to preserve a real relationship between inputs and outputs. Prefer a concrete type when no relationship needs expressing.
5. Check callback variance, overload selection, indexed access, and nullability at the error's source before casting at the failing line.
6. Preserve the public API and runtime behavior unless the task requires changing them. Use type-only imports when required by the repository's module settings.

## Avoid false fixes
Do not introduce broad any, double assertions, non-null assertions, ts-ignore, skipLibCheck, or weaker compiler flags as a substitute for understanding an error. A narrowly justified escape hatch must identify the invariant and its runtime enforcement. The satisfies operator checks compatibility without validating external data at runtime.

## Verify
Use the repository's typecheck command. If none exists, use the installed compiler with the applicable project configuration, for example tsc --noEmit -p tsconfig.json for a compatible single project. Composite projects may require the repository's build mode. Passing a filename directly may bypass intended project options. Also run behavioral checks where runtime logic changed; successful typechecking alone does not establish correctness.

## References
- [TSConfig reference](https://www.typescriptlang.org/tsconfig/)
- [Narrowing](https://www.typescriptlang.org/docs/handbook/2/narrowing.html)
## Evaluation scenario

For maintaining or explicitly evaluating this skill, read [references/evaluation.md](references/evaluation.md). It defines a concrete task, observable acceptance criteria and evidence limits. Do not load evaluation examples into ordinary task context or copy their fixture content into production.
