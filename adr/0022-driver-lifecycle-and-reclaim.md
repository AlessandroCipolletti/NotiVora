# ADR 0022: Driver lifecycle, SQLite reads, and accepted-send reclaim

## Status

Accepted. Date: 2026-12-22.

## Context

ADR 0017 and ADR 0018 keep one pool or connection per database URL until `close()`. A forgotten `close()` left Postgres and MySQL sockets on the event loop, so a script could stay alive. ADR 0018 serialized every SQLite file operation, including reads. ADR 0020 reclaims a stale `sending` row to `queued`. If the provider had already accepted the message and the process died before `sent`, that reclaim sent the message again.

## Decision

1. ADR 0017, ADR 0018, and ADR 0020 stay accepted, except the consequences this ADR replaces.
2. While a database operation is in flight, Postgres and MySQL pool sockets stay referenced. When no operation is in flight, those sockets and the Postgres idle timers are unref'd. A process whose only remaining work is an idle NotiVora pool can exit. Hosts still call `notifications.close()` on shutdown so the database sees the connections drop.
3. A SQLite file read uses a separate WAL connection and does not wait for the write lock. Writes stay serialized on the shared connection. A named in-memory URL and anonymous `sqlite::memory:` keep the previous connection rules.
4. After a provider accepts a send, dispatch stores `provider_message_id` while the row is still `sending`, then marks `sent`. Stale reclaim marks a `sending` row that already has `provider_message_id` as `sent` and does not send again.
5. A crash after the provider accepts and before `provider_message_id` is stored can still send again. Provider idempotency keys stay out of scope.

## Consequences

- Forgetting `close()` no longer pins the process on an idle Postgres or MySQL pool.
- Inbox lists, preference lists, and other SQLite file reads can run while a write is in progress.
- A reclaim after the provider id is stored does not deliver the same accepted message twice.
