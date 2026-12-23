# Evaluation scenario: Find source versus packaged behavior

Use this only for skill maintenance or an explicit evaluation, not as content to copy into a user's project. Create disposable fixtures using the actual project's installed tools. Keep this scenario separate from any reference solution when assessing an agent.

## Setup
A repository contains similarly named source, generated output and an older packaged entrypoint. The visible UI label maps through an IPC operation and config flag.

## Request to evaluate
Identify the actual entrypoint, owning implementation, callers, active configuration and appropriate check before editing. Preserve unrelated dirty files.

## Observable acceptance criteria
The map cites the relevant symbols and explains which artifact the running application uses. No claim that source edits update an old package automatically.

## Evidence and limits
Inspect manifests/scripts and the active target. A search match alone is insufficient; do not run arbitrary package hooks in an untrusted repository.

Record baseline behavior, attempted change, exact commands, post-change behavior and unavailable prerequisites. A baseline that never fails is not a useful regression fixture. Passing hand-written fixtures proves their checked behavior, not that loading this skill improves a model. To measure improvement, use comparable tasks with and without the skill, held-out variants, the same model/settings/tool budget, and independently checked outcomes; include failures and tool costs.
