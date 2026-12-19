# Changelog

## Unreleased

- Scaffold the NotiVora repository, package exports, CLI help, and agent pages. Nothing is tested yet.
- Accept ADRs 0000 through 0012 for package layout, presets, channels, and the agent surface.
- Add the feature registry, presets, and selection errors. No tables yet.
- Migrate creates core tables plus only the tables for the selected features. Disable never drops tables.
- Add inspect, init, doctor, and features list. No send yet.
- Add runtime feature overrides per workspace. Provider secrets are not stored yet.
- Store provider secrets encrypted. Reads return only whether a provider is configured.
- Add idempotent `send`, the log capture helper, and `GET /notivora/health`.
- Keep notification and delivery inserts on one database connection for Postgres and MySQL.
- Claim due deliveries, retry with backoff, and honor `sendAt`.
- Bind stored provider secrets to their row and reject blank secret values.
- Keep `send` independent of stored provider secrets and keep the recipient snapshot for dispatch.
- Add the authenticated in-app inbox and mark `in_app` deliveries sent immediately.
- Mount inbox routes from the workspace feature set and ignore a spoofed inbox body.
- Mark preset inbox tested. Add the inbox preset page, `createNotivoraForTests` handler, the express-minimal example, and the `inbox-send` recipe.
- Keep the inbox test helper independent of env features and secrets, and fail `manifest:check` when the in-app allowlist or preset page drifts.
- Render code templates with escaped HTML placeholders. Templates add no table.
- Merge locale template channels over the default locale, validate templates at create time, and dispatch the rendered channel copy.
- Add preference opt-out, signed unsubscribe tokens, and List-Unsubscribe headers on transactional and product email.
- Honor a custom HTTP prefix in unsubscribe URLs, keep security mail on after a product opt-out, and fail doctor when unsubscribe env is missing.
- Keep scheduled in-app rows out of the inbox until they are sent, accept GET unsubscribe links, and allow `{{` in template data.
- Send email through Resend with `fetch`, store the provider message id, and mark `resend` tested.
- Keep the Resend test helper independent of a host API key, post the full email body, and reject a provider template id.
- Add `createAuthvoraSendMail`, seven AuthVora mail fixtures, and mark preset `transactional-email` tested.
- Cover AuthVora action URLs, subject ids, and token-less mail replay.
- Send email through SMTP with an injected socket factory, redact the SMTP URL, and mark `smtp` tested.
- Honor STARTTLS, strip SMTP header injection, retry a 450 after backoff, and keep a failed SMTP URL out of delivery errors.
- Send email through Brevo with a numeric template id and params, and mark `brevo` tested.
- Keep Brevo List-Unsubscribe headers, optional sender name, and a 4xx body that echoes the API key out of stored errors.
- Pick channels from a routing policy when send omits them, stop fallback after the first accepted send, and mark `routing` tested. Preset `product` stays untested.
- Keep fallback walking when email is unconfigured or opted out, store the first fallback delivery with the notification, and treat a due `sendAt` as ready to dispatch.
- Fail doctor when Resend or SMTP is missing `NOTIVORA_EMAIL_FROM`, keep a Resend 4xx body from storing the API key, and document that AuthVora mail needs inline email.
- Verify Resend webhooks, mark deliveries delivered or bounced, and suppress a bounced address.
- Reject Resend webhook timestamps more than 5 minutes away, keep a workspace webhook secret from validating the install path, and drop a suppressed email while still sending in-app.
- Fan one event out to a tenant audience, skip the actor by default, cap recipients at 100, and mark `audiences` tested. Preset `workspace` stays untested.
- Record `ADDRESS_MISSING` per audience recipient, keep per-person unsubscribe headers, and consume the idempotency key when actor exclusion leaves nobody.
- Add sibling notice helpers for AuthVora member removal, Payvora owner fan-out, and Filevora or GenVora actor notices.
- Cover shared actor fan-out, keep sent mail after member removal, and document founder-to-owner mapping on the host.
- Show AuthVora host hooks on the coexistence page, require `audiences` for owner and shared notices, and suggest `bindAuthvoraMemberRemoved` when inspect sees AuthVora.
- Send SMS through Twilio with `fetch`, skip a missing phone with `ADDRESS_MISSING`, and mark `twilio-sms` tested.
- Treat a blank phone as missing, keep a Twilio token out of stored 4xx codes, and keep `From` locked to credentials.
- Send SMS through Vonage with `fetch`, keep Twilio and Vonage from being selected together, and mark `vonage-sms` tested.
- Keep a Vonage secret out of stored error codes, retry throttle status `1`, and post unicode SMS with `type=unicode`.
- Post Vonage destinations without a leading `+`, keep GSM text on the default type, and keep the API key out of stored error codes.
- Keep the Resend webhook mounted when a workspace enables `resend`, and cancel queued security mail on bounce or complaint.
- Cover Twilio install secrets, a missing SID, and the absence of a `twilio` dependency.
- List, register, and revoke connection endpoints. Slack and Discord webhook URLs stay out of list JSON.
- Replace a tenant webhook on re-register, mount connection routes from the workspace feature set, and keep doctor JSON free of webhook URLs.
- Connect Telegram by opening the bot, send to the stored chat id, and mark `telegram` tested.
- Keep Telegram bind writes in one transaction, retry HTTP 429, and fail doctor when the bot username is missing.
- Post Slack sends to the tenant incoming webhook, redact the URL, and mark `slack` tested for outbound.
- Post Slack once per tenant audience, redact a custom webhook URL, and keep the Slack inbound route unmounted.
- Cover connection auth edge cases, Telegram reconnect and 5xx retry, and Slack retry after backoff.
- Store Telegram chat ids from the raw webhook JSON and replace a tenant webhook in one transaction.
- Post Discord sends to the tenant incoming webhook, redact the URL, and mark `discord` tested for outbound.
- Post Discord once per tenant audience, retry HTTP 5xx after backoff, and keep a Discord webhook out of Slack sends.
- Issue single-use action tokens, consume the first successful link, and mark `actions` tested.
- Consume action tokens from the notification workspace, keep a second action open, and keep replay from minting a new token.
- Store browser push subscriptions, send with in-tree VAPID, and mark `web-push` tested. Preset `product` stays untested.
- Revoke a gone push subscription, keep VAPID secrets out of config JSON, and keep push redaction off other channels.
- Mark presets `product` and `workspace` tested after every member feature is tested. Generate the preset pages from the registry.
- Write a routing policy on product and workspace init, document the member hook, and cover those presets with recipes.

## 0.0.0 - 2026-12-19

- Initial NotiVora scaffold.
