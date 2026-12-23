---
name: coding-rust
description: Implement and debug Rust crates, ownership and borrowing, lifetimes, traits, Result handling, async tasks, and Cargo diagnostics. Use for Rust source changes and crate-level verification.
---

# Rust development

## Establish constraints
Read Cargo.toml, the workspace manifest, Cargo.lock, rust-toolchain files, feature flags, and CI. Respect the edition, minimum supported Rust version, target, and runtime. Inspect existing error types and ownership conventions.

## Implement
1. Decide who owns each value and how long references must remain valid. Read the full compiler diagnostic, including secondary spans, before editing.
2. Prefer borrowing when the callee does not need ownership. Do not add clone, Arc, a static lifetime, or a mutex only to silence an error; establish the required ownership or sharing first.
3. Return Result for recoverable failures and propagate errors with context. Reserve unwrap/expect for a documented invariant or appropriate test code.
4. Keep lock scopes small. Do not hold a synchronous mutex guard over await. Bound task lifetimes and define cancellation and shutdown behavior.
5. Separate blocking work from async runtime workers. Check Send and Sync requirements where tasks cross thread boundaries.
6. Use unsafe only when needed. Document the safety contract and prove bounds, alignment, initialization, aliasing, and lifetime assumptions at each boundary.

## Verify
Use the installed toolchain and project scripts. Typical checks are cargo check, cargo test, cargo fmt --check, and cargo clippy. Select affected packages, features, and targets deliberately; all-features can be invalid for mutually exclusive features. Do not add dependency downloads or nightly-only tools without a concrete need. For unsafe changes, use available sanitizers or Miri when supported and relevant; state what was actually exercised.

## Completion
Explain the ownership or concurrency decision when it is material. Distinguish compiler success, test coverage, and untested target configurations.

## References
- [Rust book](https://doc.rust-lang.org/book/)
- [Clippy usage](https://doc.rust-lang.org/clippy/usage.html)
- [Cargo reference](https://doc.rust-lang.org/cargo/reference/)
## Evaluation scenario

For maintaining or explicitly evaluating this skill, read [references/evaluation.md](references/evaluation.md). It defines a concrete task, observable acceptance criteria and evidence limits. Do not load evaluation examples into ordinary task context or copy their fixture content into production.
