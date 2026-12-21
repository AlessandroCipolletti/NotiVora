# ADR 0017: Shared Postgres and MySQL driver

## Status

Accepted. Date: 2026-12-21.

## Context

`withDriver`, `migrate`, and `doctor` opened a driver and closed it after every operation. SQLite can afford that. Postgres and MySQL cannot: each `openDriver` creates a new pool, and closing it ends that pool. Under load that is slow and can exhaust database connections.

## Decision

1. SQLite still opens and closes a driver for each operation.
2. Postgres and MySQL reuse one process-wide driver, and therefore one pool, per database URL.
3. `createNotivora` holds that shared driver from the first database call until `close()`.
4. Standalone `migrate`, `migrateStatus`, and `doctor` release the driver when no client holds it and no operation is in flight.
5. The CLI closes any remaining shared driver before exit.
6. Hosts that use Postgres or MySQL call `notifications.close()` on shutdown.

## Consequences

- A host no longer needs an external pool in front of NotiVora for Postgres or MySQL.
- A script that creates a client against Postgres or MySQL must call `close()`, or the process can stay alive on the open pool.
- SQLite tests keep the previous open-and-close behavior.
