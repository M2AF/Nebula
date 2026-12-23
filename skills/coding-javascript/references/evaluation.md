# Evaluation scenario: Awaited work and ordered effects

Use this only for skill maintenance or an explicit evaluation, not as content to copy into a user's project. Create disposable fixtures using the actual project's installed tools. Keep this scenario separate from any reference solution when assessing an agent.

## Setup
A function uses async forEach to write records and returns before the writes settle. Some writes depend on earlier records; independent reads do not.

## Request to evaluate
Choose an awaited loop for dependent writes and appropriate promise collection for independent reads. Preserve rejection semantics and return only after required work.

## Observable acceptance criteria
Completion and failures are observable by the caller; dependent effects remain ordered. Test with controlled promises rather than arbitrary sleeps.

## Evidence and limits
Use the installed JavaScript test runner. Exercise success and rejection; do not claim browser coverage from a Node-only test.

Record baseline behavior, attempted change, exact commands, post-change behavior and unavailable prerequisites. A baseline that never fails is not a useful regression fixture. Passing hand-written fixtures proves their checked behavior, not that loading this skill improves a model. To measure improvement, use comparable tasks with and without the skill, held-out variants, the same model/settings/tool budget, and independently checked outcomes; include failures and tool costs.
