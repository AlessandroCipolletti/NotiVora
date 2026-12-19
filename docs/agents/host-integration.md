# Host integration

The host keeps the database, auth, and UI. NotiVora keeps delivery.

Mount `createNotivoraHandler({ notifications, authenticate, prefix })` on the host HTTP server. Default `prefix` is `/notivora`. Pass the same prefix as `httpPrefix` on `createNotivora` so List-Unsubscribe URLs match. Call `migrate()` yourself. `autoMigrate` defaults to false. Importing the package does not migrate.

Start with `notivora inspect --json`, then `notivora init --preset <name> --dry-run`, `notivora features list --json`, `notivora migrate`, and `notivora doctor --json`. `features list --json` is the route and env catalog.

Runtime feature changes are described in [runtime config](runtime-config.md). The host `authenticate` callback returns `configureScope`.

`send` accepts `inline` or `template` plus `data`. Templates are described in [templates](templates.md). Preferences and unsubscribe are described in [preferences](preferences.md).

`send` requires `idempotencyKey`. A replay of the same key returns the original notification and does not send again. Pass `to` for one person or `audience` for a tenant fan-out. See [audiences](audiences.md). An explicit channel whose feature is off throws `CHANNEL_NOT_ENABLED`. An empty `channels` list throws `NO_ROUTE`. With no channels and `routing` off, send uses `in_app` when that feature is on, otherwise `NO_ROUTE`. When `routing` is on, omitted channels follow the constructor policy. See [routing](routing.md). Title, body, and the recipient snapshot live in `data_json` as `{ data, inline, to, recipients }`. An `in_app` delivery is `sent` immediately because there is no provider, unless `sendAt` is in the future. `read_at` stays null. `sendAt` stores `next_attempt_at`. `dispatch()` and `notivora dispatch` claim due queued rows with SQL and retry at 1m, 5m, 30m, then 2h. When `resend` is selected, email goes to Resend and `POST /notivora/webhooks/resend` accepts signed delivery events. When `replies` is also selected, that webhook correlates inbound mail. See [Resend](resend.md) and [Replies](replies.md). When `smtp` is selected, email goes to the host mail server. See [SMTP](smtp.md). SMTP is send-only. When `brevo` is selected, email goes to Brevo as a template id and params. See [Brevo](brevo.md). Brevo is send-only. When `ses` is selected, email goes to Amazon SES. See [SES](ses.md). Inbound is not in this step. When `twilio-sms` is selected, SMS goes to Twilio and `POST /notivora/webhooks/twilio` accepts signed inbound SMS. The signature uses the public URL Twilio posted to. See [Twilio SMS](twilio-sms.md). When `vonage-sms` is selected, SMS goes to Vonage. See [Vonage SMS](vonage-sms.md). The Vonage webhook is not mounted yet. When `telegram` is selected, a person connects by opening the bot. See [Telegram](telegram.md). Show the start URL. Never ask for a phone number. When `replies` is also selected, that webhook stores Telegram replies. When `slack` is selected, a send with `tenantId` posts to the owner-registered incoming webhook. See [Slack](slack.md). Buttons and thread replies are not in this step. When `discord` is selected, a send with `tenantId` posts to the owner-registered webhook. See [Discord](discord.md). Interaction payloads and replies are not in this step. When `actions` is selected, `send` may include single-use action links. See [Actions](actions.md). `GET` and `POST /notivora/actions/:token` do not use authenticate. When `web-push` is selected, the host posts a browser subscription and NotiVora sends with VAPID. See [Web Push](web-push.md). `GET /notivora/health` returns `{ ok: true }` and does not require authenticate.

`authenticate(request)` returns `{ subjectId, tenantId?, role?, configureScope? }` or `null`. `null` or a throw is 401 `UNAUTHENTICATED`. Inbox routes ignore `configureScope`, and they ignore `subjectId` and `tenantId` in the query or body.

- `GET /notivora/inbox` lists that subject's `sent` `in_app` deliveries, newest first. A callback `tenantId` keeps that tenant and rows with a null tenant.
- `POST /notivora/inbox/:deliveryId/read` sets `read_at`. Another subject's id is 404. A second call keeps the first timestamp.
- `POST /notivora/inbox/read-all` marks the same visible unread rows.

Inbox routes are not mounted when `in-app` is not selected for that workspace. A scheduled `in_app` delivery stays out of the inbox until it is `sent`. When `replies` is selected, `POST /notivora/inbox/:deliveryId/reply` accepts text for that subject's sent delivery. A callback tenant hides another tenant's row. See [Replies](replies.md). SES, Vonage SMS, WhatsApp, Slack, and Discord replies are not correlated yet.

- `GET /notivora/preferences` returns that subject's default rows and, when the callback has a tenant, that tenant's override rows.
- `PUT /notivora/preferences` writes `{ category, channel, state, tenantScoped?: boolean }`. The body cannot set `subjectId`. `security` returns `PREFERENCE_LOCKED`.
- `GET` and `POST /notivora/unsubscribe/:token` do not use the session. A valid token writes `opted_out` at tenant `''`.

Preference routes are not mounted when `preferences` is not selected for that workspace.

Connection routes mount when `telegram`, `slack`, `discord`, or `web-push` is selected. See [connections](connections.md). `GET /notivora/endpoints` lists the callback subject's rows and, for an owner, that tenant's rows. Slack, Discord, and push addresses are omitted. `POST /notivora/endpoints` registers a tenant Slack or Discord webhook and requires `role: 'owner'`. Members get 403. `DELETE /notivora/endpoints/:id` sets `revoked_at`. Preset `inbox` does not mount these routes.

Presets `inbox`, `transactional-email`, `product`, and `workspace` are tested. See [inbox preset](presets/inbox.md), [transactional-email preset](presets/transactional-email.md), [product preset](presets/product.md), and [workspace preset](presets/workspace.md). Other channels are not tested. Do not send production mail with this package until a preset page says `tested`. AuthVora `sendMail` is described in [AuthVora coexistence](coexistence-authvora.md). Sibling notice helpers are described in [coexistence](coexistence.md).
