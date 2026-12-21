# ADR 0021: Postgres and MySQL dialects

## Status

Accepted. Date: 2026-12-22.

## Context

ADR 0017 shares one Postgres or MySQL driver per database URL. Package tests still ran only on SQLite. The canonical schema used `TEXT` primary keys and unique keys. Postgres accepts that. MySQL InnoDB does not index a `TEXT` key without a prefix. Catalog lookups also read `information_schema` by table name alone, and one inbound query used SQLite `||` concatenation. The inbound body column is named `text`, which MySQL treats as a reserved word unless it is quoted.

## Decision

1. SQLite and Postgres keep `TEXT` keys. MySQL migrate rewrites indexed keys to `VARCHAR`: identity, hash, feature, and status columns `VARCHAR(191)`, `idempotency_key` `VARCHAR(255)`, and `address` `VARCHAR(320)`. Payload columns stay `TEXT`. Composite unique keys stay inside InnoDB's 3072-byte utf8mb4 limit.
2. The inbound body column is quoted on every dialect: `"text"` on SQLite and Postgres, `` `text` `` on MySQL.
3. If a MySQL key column is still `TEXT`, migrate alters it to the matching `VARCHAR` type. SQLite and Postgres `TEXT` columns stay unchanged.
4. Dispatch indexes on MySQL use the full `status`, `next_attempt_at`, `id`, and `claimed_at` columns after those keys are `VARCHAR`.
5. Postgres catalog lookups use schema `public`. MySQL catalog lookups use `DATABASE()`.
6. Resend thread matching compares a stored provider message id with `length` and `substr`, so MySQL does not need `||` concatenation.
7. A live dialect suite runs when `NOTIVORA_POSTGRES_URL` or `NOTIVORA_MYSQL_URL` is set. `NOTIVORA_REQUIRE_EXTERNAL_DB=1` fails the run when either URL is missing. Each run uses a fresh database. `mariadb:` stays on the MySQL driver. The live suite proves MySQL 8.4.

## Consequences

- `pnpm test` still needs no database URL. `pnpm test:docker` starts Postgres and MySQL and requires both URLs.
- Pull-request CI stays typecheck and lint. The monthly verify job starts both engines and sets the require flag.
- Hosts that already created MySQL tables with `TEXT` keys can run `migrate()` again after upgrade.
