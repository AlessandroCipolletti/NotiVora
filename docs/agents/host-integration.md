# Host integration

The host keeps the database, auth, and UI. NotiVora keeps delivery.

Mount `createNotivoraHandler` on the host HTTP server. Call `migrate()` yourself. `autoMigrate` defaults to false. Importing the package does not migrate.

Start with `notivora inspect --json`, then `notivora init --preset <name> --dry-run`, `notivora features list --json`, `notivora migrate`, and `notivora doctor --json`. `features list --json` is the route and env catalog.

Runtime feature changes are described in [runtime config](runtime-config.md). The host `authenticate` callback returns `configureScope`.

`send` requires `idempotencyKey`. A replay of the same key returns the original notification and does not send again. An explicit channel whose feature is off throws `CHANNEL_NOT_ENABLED`. With no channels, send uses `in_app` when that feature is on, otherwise `NO_ROUTE`. Title, body, and the recipient snapshot live in `data_json` as `{ data, inline, to }`. `sendAt` stores `next_attempt_at`. `dispatch()` and `notivora dispatch` claim due queued rows with SQL and retry at 1m, 5m, 30m, then 2h. A production client with no adapter leaves those rows `queued`. `GET /notivora/health` returns `{ ok: true }` and does not require authenticate.

Nothing is tested yet. Do not send production mail with this package until a preset page says `tested`.
