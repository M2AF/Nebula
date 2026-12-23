---
name: coding-javascript
description: Implement and debug JavaScript in browser or Node.js projects, especially asynchronous behavior, modules, events, and runtime errors. Use for JavaScript source changes; use a framework skill for framework-specific behavior.
---

# JavaScript development

## Establish the runtime
Read package.json, the lockfile, scripts, and nearby source. Determine browser versus Node, supported runtime versions, ESM versus CommonJS, and the existing test runner. Follow the repository's package manager; do not create a second lockfile.

## Implement
1. Trace the function's callers and asynchronous dependencies before changing its contract.
2. Await work whose completion matters. Return promises from wrappers. Use Promise.all for independent work only; keep dependent writes ordered.
3. Handle rejection at the boundary that can recover or report it. Preserve causes and useful context; do not convert failure into a misleading success or empty value.
4. Give listeners, timers, subscriptions, streams, and pending requests an owner and cleanup path. Handle repeated initialization and cancellation.
5. Validate external data before use. Distinguish null, undefined, empty strings, zero, and false according to the contract. Use nullish defaults when false and zero are valid.
6. Verify exported symbols and dependency versions in installed source or official documentation before using an unfamiliar API.

## Check common failures
- An async forEach callback is not awaited by forEach. Choose an awaited loop or a collected promise array.
- A timeout around a promise does not necessarily cancel its underlying work.
- Spread and Object.assign make shallow copies; nested mutation may still affect the original.
- Browser globals are unavailable in Node and may be unavailable during server rendering.
- An extension or package type change can alter module interpretation.

## Verify
Run the relevant existing test and lint scripts. For race fixes, exercise cancellation, out-of-order completion, or repeated initialization as applicable. Report the command, outcome, and any runtime path not exercised.

## References
- [JavaScript reference](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference)
- [Node.js documentation](https://nodejs.org/api/)
## Evaluation scenario

For maintaining or explicitly evaluating this skill, read [references/evaluation.md](references/evaluation.md). It defines a concrete task, observable acceptance criteria and evidence limits. Do not load evaluation examples into ordinary task context or copy their fixture content into production.
