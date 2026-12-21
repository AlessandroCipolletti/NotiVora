# Agents working in this repository

NotiVora is a headless notification SDK. There is no NotiVora account and no hosted control plane.

An agent integrating NotiVora into another application starts at [llms.txt](llms.txt) and [skills/notivora/SKILL.md](skills/notivora/SKILL.md). This file is for changing the SDK.

## Commands

From the repository root, with pnpm and Node `>=22.13`:

```bash
pnpm install
pnpm run ci
pnpm run verify
pnpm test:docker
node packages/notivora/bin/notivora.js --help
```

| Script | Purpose |
|--------|---------|
| `pnpm run ci` | Typecheck, ESLint, branding check, `manifest:check`. **No tests.** Husky pre-commit runs this. |
| `pnpm run verify` | `ci` + package tests + `test:release` + `recipes`. Run before opening a PR. |
| `pnpm test` | Package tests under `packages/notivora/test/`. Dialect tests skip unless `NOTIVORA_POSTGRES_URL` or `NOTIVORA_MYSQL_URL` is set. |
| `pnpm test:docker` | Starts Postgres and MySQL, runs `pnpm test` with both URLs and `NOTIVORA_REQUIRE_EXTERNAL_DB=1`, then tears the stack down. |
| `pnpm run test:providers` | Maintainer live suite. **Not part of `ci` or `verify`.** Missing secrets skip. |
| `pnpm run recipes` | Runs `core-send`, `inbox-send`, `transactional-email`, `resend-send`, `resend-bounce`, `identity-send-mail`, `preference-opt-out`, `fallback-route`, `smtp-send`, `brevo-template-send`, `ses-send`, `workspace-fanout`, `owner-notice`, `actor-notice`, `twilio-sms-send`, `vonage-sms-send`, `telegram-bind`, `slack-send`, `discord-send`, `action-link`, `web-push-send`, `reply-in-app`, `reply-resend-fake`, `reply-twilio-fake`, `reply-vonage-fake`, `reply-telegram-fake`, `whatsapp-session`, `ses-inbound-fake`, `product-send`, `workspace-preset`, `interactive-preset`, `personal-send`, `platform-workspace-send`, and the express-minimal example check. |
| `pnpm release` / `pnpm release:dry` | Maintainer publish flow (see [docs/releasing.md](docs/releasing.md)). |

GitHub Actions: **`.github/workflows/ci.yml`** runs `pnpm run ci` on push/PR to `main` or `master`. **`.github/workflows/monthly.yml`** runs `pnpm run verify` on a schedule, with Postgres and MySQL services and `NOTIVORA_REQUIRE_EXTERNAL_DB=1`. **`.github/workflows/provider-live.yml`** runs `pnpm run test:providers` on push to `main` or `master` and on a monthly schedule. It does not run on pull requests. Missing secrets skip that provider job.

## Layout

- `packages/notivora` is the publishable package (`notivora`). Public imports are `notivora/server`, `notivora/http`, `notivora/types`, `notivora/testing`, `notivora/manifest`, and `notivora/mcp`.
- Env prefix is `NOTIVORA_`. Table prefix is `notivora_`.
- Architecture choices are accepted in `adr/` (0000–0023). Change a decision with a new ADR. Do not silently edit an accepted decision.
- Postgres and MySQL reuse one pool per database URL. Pool sockets stay referenced during an operation and are unref'd when idle, so a forgotten `close()` does not pin the process. A SQLite file write uses one connection. A SQLite file read uses a separate WAL connection, and a file URL keeps at most 4 of those readers. A named in-memory URL reuses one connection. `createNotivora().close()` releases those drivers. Anonymous `sqlite::memory:` still opens and closes a connection per operation. See `adr/0022-driver-lifecycle-and-reclaim.md` and `adr/0023-dispatch-unlock-and-accepted-at.md`.
- MySQL migrate rewrites indexed `TEXT` keys to `VARCHAR`, quotes the inbound `text` column, and scopes catalog lookups to the current database. SQLite and Postgres keep `TEXT` keys. See `adr/0021-postgres-mysql-dialects.md`.
- `tested` is the fake suite. `providerLive` is the real API path. `pnpm run test:providers` is the maintainer live suite. See `docs/agents/provider-live-suite.md`. WhatsApp live send, Twilio live SMS delivery, and production inboxes or phones stay skipped.
- A personal install may omit `tenantId`. The parent project sets one environment API key per provider. Feature selection is install-wide. The host owns events, workspace on or off choices, and `send` content. See `docs/agents/deployment-modes.md`.
- `packages/notivora/src/features/registry.ts` is the only list of feature ids, presets, tables, routes, and env keys. `resolveFeatureSelection` is the only way a feature set becomes real.
- `migrate()` creates core tables plus only the tables listed by the selected features. Importing `notivora/server` does not open a database. `autoMigrate` defaults to false. There is no drop-tables API.
- `notivora inspect`, `init`, `doctor`, `manifest`, `features list`, and `mcp` are the agent setup path. `features list --json` is the route and env catalog, including `webhookPath` and `tenantWebhookPath` for each mounted inbound feature. The same catalog is `docs/agents/configure.md`. Feature pages keep unique behavior and point there. `llms-full.txt` is generated from those pages and includes the unique text. `notivora/mcp` exposes `manifest_lookup`, `doctor`, and `feature_lookup`. It does not send. `notivora mcp` exits `MCP_PEER_MISSING` when the optional MCP peer is absent. Do not add `@modelcontextprotocol/server` as a required dependency.
- Runtime feature overrides live in `notivora_feature_config`. Resolution is the install row, then environment. Workspace feature rows are ignored. Disable does not drop tables.
- Runtime provider secrets live encrypted in `notivora_provider_secrets`. Resolution is the install secret, then the environment. Workspace secrets are ignored. Reads return only `configured` and `source`. Never log secret values.
- `send` stores one notification per idempotency key. Replay returns the original notification and does not send again.
- An `in_app` delivery is sent immediately unless `sendAt` is in the future. Inbox HTTP lists that subject's sent rows and marks them read. The body cannot choose the subject.
- Preset `inbox` is tested. Host tests use `createNotivoraForTests` from `notivora/testing`. The inbox preset page is `docs/agents/presets/inbox.md`.
- Templates are code objects from `defineTemplates`. `send({ template, data })` renders them. There is no template table.
- Preferences opt out `transactional` and `product` per channel. `security` stays locked. Unsubscribe tokens use `NOTIVORA_UNSUBSCRIBE_SECRET`.
- Feature `resend` posts to Resend with `fetch`. Tests use a fake `fetch`. A verified Resend webhook marks delivered or bounced and suppresses the address. When `replies` is also selected, `email.received` correlates to an open window or is stored as ambiguous. A metadata-only webhook loads the received email with the install key.
- Feature `smtp` sends through an injected socket factory. Tests use a fake socket. SMTP is send-only and cannot be selected with Resend.
- Feature `brevo` posts a numeric template id and params with `fetch`. Tests use a fake `fetch`. Brevo is send-only and cannot be selected with Resend, SMTP, or SES.
- Feature `ses` sends with the optional `@aws-sdk/client-sesv2` peer. Only the SES adapter dynamic-imports that package. Tests inject a fake client. A missing peer throws `PEER_MISSING`. `POST /notivora/webhooks/ses` verifies the SNS signature, updates delivery state, and correlates inbound mail when `replies` is selected. A missing peer returns `PEER_MISSING` on that route. Never log the secret access key.
- Feature `routing` picks channels when `send` omits them. Fallback stops after the first accepted send. Routing adds no table. Preset `product` is tested.
- Feature `audiences` fans one event out to many people. `subjectIds` skips the member hook. `roles` calls `resolveTenantRecipients`. The default cap is 100. `revokeUndelivered` cancels queued work and hides unread in-app. Audiences adds no table. Preset `workspace` is tested. Preset `interactive` adds `actions` and `replies` and is tested.
- `createIdentitySendMail` maps a host identity-mail callback onto `send`. Preset `transactional-email` is tested.
- `bindMemberRemoved`, `ownerNotice`, and `actorNotice` are pure helpers exported from `notivora/types`. Suggested template ids are documented, not built in.
- Feature `twilio-sms` posts to Twilio with `fetch`. Tests use a fake `fetch`. A missing phone skips SMS with `ADDRESS_MISSING`. A signed Twilio webhook stores an SMS reply or marks it ambiguous.
- Feature `twilio-whatsapp` posts to Twilio WhatsApp with `fetch`. It is not an SMS alias and may be the only channel. Business-initiated sends need an approved template. A signed inbound opens a 24 hour session. Audio is a pointer. `media.fetch` returns bytes to the host. `vonage-whatsapp` and `meta-whatsapp` stay unsupported.
- Feature `vonage-sms` posts to the Vonage SMS JSON API with `fetch`. Tests use a fake `fetch`. It cannot be selected with `twilio-sms`. A signed Vonage webhook stores an SMS reply or marks it ambiguous. Vonage WhatsApp is unsupported.
- Connection routes list, register, and revoke endpoints when `telegram`, `slack`, `discord`, or `web-push` is selected. Slack and Discord addresses stay out of list JSON. Preset `inbox` does not mount those routes.
- Feature `telegram` returns a `t.me` start URL, stores only the SHA-256 of the code, and writes a subject chat id on a signed `/start`. Send uses that chat. A missing chat skips with `ADDRESS_MISSING`. Never log the bot token. When `replies` is also selected, a later Telegram message stores a reply or marks it ambiguous.
- Feature `slack` posts `{ text }` to the tenant incoming webhook an owner registered, or to the install webhook when `send` has no `tenantId`. A missing webhook skips with `ADDRESS_MISSING`. Send-only Slack does not require `NOTIVORA_SLACK_SIGNING_SECRET`. When `actions` is also selected, the post includes URL buttons. When `replies` is also selected, a signed Slack webhook stores a reply or marks it ambiguous. Never log the webhook URL.
- Feature `discord` posts `{ content }` to the tenant incoming webhook an owner registered, or to the install webhook when `send` has no `tenantId`. A missing webhook skips with `ADDRESS_MISSING`. A Slack endpoint is not used for Discord. Send-only Discord does not require `NOTIVORA_DISCORD_PUBLIC_KEY`. There is no bot token. When `actions` is also selected, the post includes URL buttons. When `replies` is also selected, a signed Discord webhook stores a reply or marks it ambiguous. Never log the webhook URL.
- Feature `actions` stores the SHA-256 of a random token and puts the raw token only in `https://<host>/notivora/actions/<token>`. The first successful consume calls `onAction` once. Sibling tokens for the same action close too. SMS says `reply 1` when `replies` is also on. `NOTIVORA_ACTION_SECRET` is required when the feature is on. Never log the token.
- Feature `web-push` stores a subject subscription from `PUT /notivora/push-subscriptions` and sends `{ title, body }` with in-tree VAPID. A second PUT revokes the previous row. A missing subscription skips with `ADDRESS_MISSING`. List JSON omits the endpoint and keys. Never log the VAPID private key.
- Feature `replies` opens a window when `send` includes `expectsReply`. `POST /notivora/inbox/:deliveryId/reply` stores text for that subject's sent delivery and calls `onReply`. Policy `first` closes the window before the callback. Resend inbound uses the existing webhook. Twilio SMS inbound uses `POST /notivora/webhooks/twilio`. Telegram replies use `POST /notivora/webhooks/telegram`. WhatsApp replies use `POST /notivora/webhooks/twilio`. SES inbound uses `POST /notivora/webhooks/ses`. Vonage SMS inbound uses `POST /notivora/webhooks/vonage`. Slack replies use `POST /notivora/webhooks/slack`. Discord replies use `POST /notivora/webhooks/discord`. Audio bytes are not stored.
- `dispatch` claims at most 100 due queued rows with SQL, retries on a fixed backoff, and `notivora dispatch` runs one batch. Host cron runs the command again. Overlapping workers are safe. Dispatch claims a row, then releases the database connection before the provider send. After a provider accepts a send, dispatch stores `accepted_at` and `provider_message_id` when the provider returned one, then marks `sent`. A stale `sending` row with `accepted_at` or `provider_message_id` is marked `sent`. A stale `sending` row with neither value returns to `queued` after 15 minutes. A hung send times out after 60 seconds.
- `docs/agents/capabilities.json` must match `packages/notivora/capabilities.json` (`pnpm manifest:check`).
- `scripts/release-lib.ts` holds `VERSION_FILES`, `NPM_PACKAGE_NAME`, and tarball rules.
- `scripts/check-branding.js` fails if a leftover boilerplate package name appears in tracked files.

## Git and collaboration

- Direct pushes to `main` or `master` are for the repository owner only. Other contributors use pull requests.
- On GitHub, protect the default branch: require a PR before merge and restrict who can push (owner only).

## Safety

- Never log secrets.
- Never print a live-suite key, webhook URL, SMTP URL, bot token, or VAPID private key.
- Never read or write `.env.release.local`.
- Agents may run `pnpm release` or `pnpm release:dry` only when the user explicitly asks for a release in that request.
