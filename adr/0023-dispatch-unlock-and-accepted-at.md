# ADR 0023: Dispatch unlock, accepted sends, and SQLite reader cap

## Status

Accepted. Date: 2026-12-22.

## Context

ADR 0022 lets a SQLite file read use a separate WAL connection, and it marks a stale `sending` row `sent` when `provider_message_id` is already stored. Dispatch still held the write connection for the whole page, including provider HTTP. A successful Slack or Web Push send often returns no provider id, so that reclaim path did not cover it. Concurrent SQLite readers also had no upper bound.

## Decision

1. ADR 0020 and ADR 0022 stay accepted, except the consequences this ADR replaces.
2. Dispatch claims a row, then releases the database connection before the provider send. It writes `accepted_at`, `provider_message_id` when the provider returned one, and `sent` after the send returns.
3. After a provider accepts a send, dispatch stores `accepted_at` while the row is still `sending`, even when the provider returns no id. Stale reclaim marks a `sending` row that already has `accepted_at` or `provider_message_id` as `sent` and does not send again.
4. A SQLite file URL keeps at most 4 WAL reader connections. Extra concurrent reads wait for a free reader.
5. A crash after the provider accepts and before `accepted_at` is stored can still send again. Provider idempotency keys stay out of scope.

## Consequences

- A SQLite write can finish while dispatch is waiting on a provider.
- A reclaim after `accepted_at` is stored does not deliver the same accepted message twice, including channels that return no provider id.
- Concurrent SQLite file reads share a bounded set of WAL connections.
