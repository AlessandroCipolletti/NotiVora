# ADR 0018: Shared SQLite file connection

## Status

Accepted. Date: 2026-12-21.

## Context

ADR 0017 reused one Postgres or MySQL pool per database URL. SQLite still opened and closed a connection for every operation. A file database pays that cost on every `send`, inbox read, and webhook. `send` also nests `withDriver`, so a lock around SQLite work must allow the inner call to reuse the outer connection.

## Decision

1. ADR 0017 stays accepted, except decision 1, which this ADR replaces.
2. A SQLite file URL and a named in-memory URL reuse one connection per database URL.
3. Anonymous `sqlite::memory:` still opens and closes a connection for each operation. Each anonymous memory connection is a separate empty database.
4. SQLite work for one URL runs one operation at a time. A nested `withDriver` on the same URL reuses the connection already held by the outer call.
5. `createNotivora().close()` releases a held SQLite connection as well as a Postgres or MySQL pool.

## Consequences

- File SQLite no longer reopens the database for every query.
- Overlapping SQLite operations wait for the current connection user instead of opening a second handle.
- Hosts call `notifications.close()` on shutdown for SQLite files, Postgres, and MySQL.
