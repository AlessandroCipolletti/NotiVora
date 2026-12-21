# ADR 0020: Bounded cluster dispatch

## Status

Accepted. Date: 2026-12-22.

## Context

ADR 0004 keeps dispatch as durable rows, host cron, and a one-shot command. A due `SELECT` with no `LIMIT` and no due-row index is enough for one process and a small queue. Overlapping workers already claim a row once. A large queue or a crashed worker still needs a bounded page, a reclaim path, and a send timeout.

## Decision

1. One `dispatch()` call, and one `notivora dispatch` run, claims at most 100 due rows, then returns. The host cron runs the command again for the rest.
2. Due reads use `ORDER BY next_attempt_at, id LIMIT 100`. A single `deliveryId` read stays one row. `send()` pages that notification until a page claims nothing.
3. `notivora_deliveries` has index `notivora_deliveries_due` on `(status, next_attempt_at, id)` and index `notivora_deliveries_sending` on `(status, claimed_at)`. `claimed_at` is set when a row moves to `sending` and cleared when the row leaves `sending`.
4. Claim stays an optimistic `UPDATE ... WHERE status = 'queued'`. SQLite has no `SKIP LOCKED`.
5. At the start of dispatch, a `sending` row whose `claimed_at` is null or at least 15 minutes old returns to `queued`. The reclaim is itself an optimistic `UPDATE`.
6. Each transport send times out after 60 seconds. A timeout is retryable `TRANSPORT_ERROR`.
7. `migrate()` adds `claimed_at` and both indexes on new and existing databases.
8. This ADR does not replace ADR 0004. Redis and a long-running worker stay out of scope.

## Consequences

- Host cron can run `notivora dispatch` on a large queue without loading every due row.
- Overlapping workers still send a claimed row once.
- A crashed worker does not leave a row in `sending` forever.
- If the provider accepted the message and the process died before `sent`, reclaim can send again. Provider idempotency keys stay out of this decision.
