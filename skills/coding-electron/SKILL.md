---
name: coding-electron
description: Implement and debug Electron main/preload/renderer boundaries, IPC, window lifecycle, native integration, packaging, and desktop startup. Use for Electron application changes and packaged-versus-development failures.
---

# Electron development

## Map the processes
Identify the installed Electron version, main entry, preload scripts, renderer entry, BrowserWindow settings, IPC contracts, user-data locations, and packaging commands. Trace the affected operation across process boundaries before changing it.

## Implement
1. Keep privileged capabilities in the appropriate main/preload boundary. Expose narrow, validated operations rather than a general-purpose IPC or filesystem bridge.
2. Validate IPC payloads and the sender/frame against the application's trusted origins. Do not trust renderer input because it came through a typed interface.
3. Preserve context isolation, sandboxing, and the application's security model. Do not enable Node integration or disable web security to work around an integration bug.
4. Handle window creation, reload, close, single-instance behavior, and application shutdown. Register handlers once and remove owned subscriptions to prevent duplicates.
5. Distinguish read-only packaged resources from writable user data. Resolve assets using the repository's development/packaged path conventions, including ASAR constraints.
6. Handle navigation, new-window requests, permissions, and external URLs with explicit validation. Keep untrusted remote content away from privileged preload APIs.
7. Keep native modules compatible with the Electron ABI and target architecture. Use established packaging and signing configuration.

## Verify
Run relevant IPC and lifecycle checks, then exercise the packaged application when paths, resources, preload loading, or startup changed. A development-window pass does not verify packaging. Reuse the project's canonical output directories and preserve running user sessions. Follow project-specific rules for screenshots and automation.

## References
- [Electron security guidance](https://www.electronjs.org/docs/latest/tutorial/security)
- [Electron process model](https://www.electronjs.org/docs/latest/tutorial/process-model)
## Evaluation scenario

For maintaining or explicitly evaluating this skill, read [references/evaluation.md](references/evaluation.md). It defines a concrete task, observable acceptance criteria and evidence limits. Do not load evaluation examples into ordinary task context or copy their fixture content into production.
