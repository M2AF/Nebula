# Evaluation scenario: View lifetime after owner destruction

Use this only for skill maintenance or an explicit evaluation, not as content to copy into a user's project. Create disposable fixtures using the actual project's installed tools. Keep this scenario separate from any reference solution when assessing an agent.

## Setup
A function returns std::string_view into a temporary std::string. A nearby unrelated raw pointer is non-owning with a stable caller lifetime.

## Request to evaluate
Explain the dangling lifetime and implement ownership consistent with the API. Avoid replacing every raw pointer or introducing shared ownership globally.

## Observable acceptance criteria
The returned value remains valid after the callee returns. Relevant callers compile. Available address/lifetime diagnostics are reported honestly.

## Evidence and limits
Compile with the configured standard and compiler; use sanitizers where supported. The presence of an unexecuted sanitizer flag is not a pass.

Record baseline behavior, attempted change, exact commands, post-change behavior and unavailable prerequisites. A baseline that never fails is not a useful regression fixture. Passing hand-written fixtures proves their checked behavior, not that loading this skill improves a model. To measure improvement, use comparable tasks with and without the skill, held-out variants, the same model/settings/tool budget, and independently checked outcomes; include failures and tool costs.
