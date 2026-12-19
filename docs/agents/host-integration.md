# Host integration

The host keeps the database, auth, and UI. NotiVora keeps delivery.

Mount `createNotivoraHandler({ notifications, authenticate, prefix })` on the host HTTP server. Default `prefix` is `/notivora`. Call `migrate()` yourself. `autoMigrate` defaults to false. Importing the package does not migrate.

Start with `notivora inspect --json`, then `notivora init --preset <name> --dry-run`, `notivora features list --json`, `notivora migrate`, and `notivora doctor --json`. `features list --json` is the route and env catalog.

Runtime feature changes are described in [runtime config](runtime-config.md). The host `authenticate` callback returns `configureScope`.

`send` accepts `inline` or `template` plus `data`. Templates are described in [templates](templates.md). Preferences and unsubscribe are described in [preferences](preferences.md).

`send` requires `idempotencyKey`. A replay of the same key returns the original notification and does not send again. An explicit channel whose feature is off throws `CHANNEL_NOT_ENABLED`. With no channels, send uses `in_app` when that feature is on, otherwise `NO_ROUTE`. Title, body, and the recipient snapshot live in `data_json` as `{ data, inline, to }`. An `in_app` delivery is `sent` immediately because there is no provider. `read_at` stays null. `sendAt` stores `next_attempt_at`. `dispatch()` and `notivora dispatch` claim due queued rows with SQL and retry at 1m, 5m, 30m, then 2h. A production client with no adapter leaves provider rows `queued`. `GET /notivora/health` returns `{ ok: true }` and does not require authenticate.

`authenticate(request)` returns `{ subjectId, tenantId?, role?, configureScope? }` or `null`. `null` or a throw is 401 `UNAUTHENTICATED`. Inbox routes ignore `configureScope`, and they ignore `subjectId` and `tenantId` in the query or body.

- `GET /notivora/inbox` lists that subject's `in_app` deliveries that are not `cancelled`, newest first. A callback `tenantId` keeps that tenant and rows with a null tenant.
- `POST /notivora/inbox/:deliveryId/read` sets `read_at`. Another subject's id is 404. A second call keeps the first timestamp.
- `POST /notivora/inbox/read-all` marks the same visible unread rows.

Inbox routes are not mounted when `in-app` is not selected for that workspace.

Preset `inbox` is tested. See [inbox preset](presets/inbox.md). Other channels are not tested. Do not send production mail with this package until a preset page says `tested`.
