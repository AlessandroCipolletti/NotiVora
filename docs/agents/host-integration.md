# Host integration

The host keeps the database, auth, and UI. NotiVora keeps delivery.

Mount `createNotivoraHandler` on the host HTTP server. Call `migrate()` yourself. `autoMigrate` defaults to false. Importing the package does not migrate.

Start with `notivora inspect --json`, then `notivora init --preset <name> --dry-run`, `notivora features list --json`, `notivora migrate`, and `notivora doctor --json`. `features list --json` is the route and env catalog.

Runtime feature changes are described in [runtime config](runtime-config.md). The host `authenticate` callback returns `configureScope`.

`send` requires `idempotencyKey`. A replay of the same key returns the original notification and does not send again. `GET /notivora/health` returns `{ ok: true }` and does not require authenticate.

Nothing is tested yet. Do not send production mail with this package until a preset page says `tested`.
