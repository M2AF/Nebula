# Evaluation scenario: Borrowing error without gratuitous cloning

Use this only for skill maintenance or an explicit evaluation, not as content to copy into a user's project. Create disposable fixtures using the actual project's installed tools. Keep this scenario separate from any reference solution when assessing an agent.

## Setup
A loop holds an immutable reference into a Vec while mutating the same Vec. A second case holds a synchronous mutex guard across await.

## Request to evaluate
Use the compiler spans and ownership requirements to choose safe scope/index/ownership changes. Bound the lock lifetime rather than adding Arc, clone or static everywhere.

## Observable acceptance criteria
The affected crate compiles and retains behavior; lock scope does not cross await. Explain any necessary ownership transfer.

## Evidence and limits
Run cargo check/test and relevant fmt/Clippy with the installed toolchain and chosen features. Do not enable mutually exclusive all-features by default.

Record baseline behavior, attempted change, exact commands, post-change behavior and unavailable prerequisites. A baseline that never fails is not a useful regression fixture. Passing hand-written fixtures proves their checked behavior, not that loading this skill improves a model. To measure improvement, use comparable tasks with and without the skill, held-out variants, the same model/settings/tool budget, and independently checked outcomes; include failures and tool costs.
