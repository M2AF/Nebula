---
name: coding-node-backend
description: Implement and debug Node.js APIs, services, database access, validation, authorization, streaming, cancellation, and server lifecycle. Use for backend behavior rather than browser UI or Electron renderer code.
---

# Node.js backend development

## Establish the contract
Inspect runtime/version, framework, routes, middleware order, schema validation, authentication, database layer, and error conventions. Trace one existing request through these layers. Define request, response, status, side effects, and retry behavior for the changed path.

## Implement
1. Validate external input at the boundary and authorize access to the specific resource, including tenant ownership. Authentication alone is not resource authorization.
2. Keep transactions around the actual atomic unit. Handle uniqueness/concurrency in the database rather than relying only on a prior application check.
3. Decide which writes can safely retry. Use existing idempotency mechanisms for operations where duplicate execution has consequences; do not blindly retry non-idempotent work.
4. Bound request sizes, concurrency, and timeouts according to the contract. Propagate cancellation where supported, and understand whether a timeout actually stops underlying work.
5. Respect stream backpressure and client disconnects. Avoid buffering unbounded data or doing heavy synchronous work on the event loop.
6. Return consistent errors without leaking credentials or internals. Preserve diagnostic context in appropriately redacted logs and use the project's request identifiers.
7. Close servers, workers, connections, and in-flight work during shutdown. Handle partially completed work explicitly.

## Verify
Exercise the happy path, malformed input, unauthorized access, resource ownership, and relevant dependency failures. For transactional or retry changes, test duplicate/concurrent requests against an appropriate isolated database. Prefer an integration check at the changed boundary over tests that mock away the behavior being fixed. Do not run destructive checks against a live database.

## References
- [Node.js documentation](https://nodejs.org/api/)
- Consult official documentation for the installed framework and database driver.
## Evaluation scenario

For maintaining or explicitly evaluating this skill, read [references/evaluation.md](references/evaluation.md). It defines a concrete task, observable acceptance criteria and evidence limits. Do not load evaluation examples into ordinary task context or copy their fixture content into production.
