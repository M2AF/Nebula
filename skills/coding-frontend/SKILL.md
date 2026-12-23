---
name: coding-frontend
description: Implement and debug frontend components, state, forms, accessibility, responsive layout, and loading/error behavior in an existing web application. Use for browser-facing features; follow the installed framework's conventions.
---

# Frontend development

## Inspect
Identify framework/version, routing, rendering mode, styling system, component patterns, state ownership, and browser support. Read adjacent components and the affected data flow. Use existing design primitives rather than introducing another component or state library by default.

## Implement
1. Express observable UI states: initial, loading, success, empty, error, and disabled when relevant. Preserve user input during recoverable failures.
2. Keep one source of truth for each state value. Derive values rather than duplicating synchronized state. Check effect dependencies, stale closures, cleanup, and request races using the framework's actual lifecycle.
3. Use semantic controls, explicit labels, keyboard operation, visible focus, and appropriate error association. Manage focus when opening or closing dialogs.
4. Validate inputs and show useful feedback; server validation remains authoritative. Prevent accidental duplicate submissions while allowing recovery.
5. Handle cancellation and stale responses when route, query, or component lifetime changes. Never render untrusted HTML without the application's sanitization contract.
6. Use content-driven layout and existing breakpoints. Check long text, zoom, narrow widths, overflow, and reduced-motion behavior where animation is introduced.
7. Respect server/client boundaries and hydration requirements. Avoid browser globals during server rendering and unstable initial markup.

## Verify
Run the affected typecheck/build/tests and exercise the actual user flow in a browser when available. Check a representative narrow and wide viewport, keyboard navigation, and relevant failure states. Use screenshots for meaningful visual changes. State when browser or assistive-technology behavior was not exercised.

## References
- [Web platform documentation](https://developer.mozilla.org/en-US/docs/Web)
- Read the installed framework's official documentation for version-sensitive lifecycle and rendering APIs.
## Evaluation scenario

For maintaining or explicitly evaluating this skill, read [references/evaluation.md](references/evaluation.md). It defines a concrete task, observable acceptance criteria and evidence limits. Do not load evaluation examples into ordinary task context or copy their fixture content into production.
