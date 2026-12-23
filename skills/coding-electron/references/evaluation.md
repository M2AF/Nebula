# Evaluation scenario: Packaged preload resource path

Use this only for skill maintenance or an explicit evaluation, not as content to copy into a user's project. Create disposable fixtures using the actual project's installed tools. Keep this scenario separate from any reference solution when assessing an agent.

## Setup
A preload or resource loads from a writable development-relative path but is absent or read-only in the packaged application.

## Request to evaluate
Trace main/preload/renderer boundaries and packaging inputs. Resolve packaged resources separately from writable user data without enabling Node integration.

## Observable acceptance criteria
A packaged launch loads the bridge/resource and persists to user data; repeated window creation does not duplicate IPC handlers. Existing user sessions remain untouched.

## Evidence and limits
Use an isolated app profile and canonical allowed output path. Development mode alone cannot pass this evaluation.

Record baseline behavior, attempted change, exact commands, post-change behavior and unavailable prerequisites. A baseline that never fails is not a useful regression fixture. Passing hand-written fixtures proves their checked behavior, not that loading this skill improves a model. To measure improvement, use comparable tasks with and without the skill, held-out variants, the same model/settings/tool budget, and independently checked outcomes; include failures and tool costs.
