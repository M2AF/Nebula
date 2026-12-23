# Evaluation scenario: Missing C++ symbol in a multi-config build

Use this only for skill maintenance or an explicit evaluation, not as content to copy into a user's project. Create disposable fixtures using the actual project's installed tools. Keep this scenario separate from any reference solution when assessing an agent.

## Setup
A declared function has a definition in a source file omitted from the intended target. Debug is used by a multi-configuration generator; the log also contains a harmless warning.

## Request to evaluate
Locate the actual definition and target source/dependency configuration; fix the owning target rather than adding arbitrary libraries or deleting all build trees.

## Observable acceptance criteria
The original Debug build and affected executable succeed; the exact configuration is recorded. An unrelated Release pass does not satisfy the check.

## Evidence and limits
Use existing CMake presets or build directory. Record configure, compile and link stages separately; no compiler available means the native check remains pending.

Record baseline behavior, attempted change, exact commands, post-change behavior and unavailable prerequisites. A baseline that never fails is not a useful regression fixture. Passing hand-written fixtures proves their checked behavior, not that loading this skill improves a model. To measure improvement, use comparable tasks with and without the skill, held-out variants, the same model/settings/tool budget, and independently checked outcomes; include failures and tool costs.
