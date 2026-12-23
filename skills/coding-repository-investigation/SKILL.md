---
name: coding-repository-investigation
description: Locate and explain the code responsible for a software behavior before implementing a feature or fix. Use when entering an unfamiliar repository or tracing an unknown execution path; produce a focused map rather than a whole-repository summary.
---

# Repository investigation

## Find the owning path
1. Read applicable project instructions and shared handoff state when present. Inspect working-tree changes before editing so existing work stays intact.
2. Identify manifests, runtime/toolchain versions, build/test scripts, entry points, and generated files. Use rg --files and focused text searches; exclude dependencies and build output unless they are the evidence being investigated.
3. Start from an observable anchor: route, UI label, error, exported function, event, command, or test. Trace callers and callees through the specific behavior.
4. Read the owning implementation and a nearby test. Follow configuration and feature flags that can change the active path. Check whether runtime uses source, generated code, a packaged build, or a deployed version.
5. Identify the data contract and side effects across boundaries. Record which module owns state and which resources require cleanup.
6. Locate the smallest meaningful verification command. Separate observed facts from hypotheses and recorded historical claims.

## Deliver or proceed
For an investigation request, report the responsible files/symbols, the relevant execution path, and any evidence gap. For an implementation request, use the findings to proceed with the authorized change rather than stopping at a map.

Do not read every file, dump entire dependency trees, or rewrite architecture merely because it looks unfamiliar. Search expandingly from evidence. An absent search match can mean an alternate spelling, generated source, configuration, or a different active checkout.

## Verification evidence
Record the inspected checkout and command when they matter to the conclusion. A package script's existence does not mean it passed. Distinguish source behavior from observed running behavior.
## Evaluation scenario

For maintaining or explicitly evaluating this skill, read [references/evaluation.md](references/evaluation.md). It defines a concrete task, observable acceptance criteria and evidence limits. Do not load evaluation examples into ordinary task context or copy their fixture content into production.
