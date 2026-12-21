# Resend

Feature `resend` sends email with `fetch` to `POST https://api.resend.com/emails`. Do not add the `resend` npm package. Preset `transactional-email` is tested.

`from` is `NOTIVORA_EMAIL_FROM`. The API key is `NOTIVORA_RESEND_API_KEY`. Read each send credential from the install secret, then the environment. The webhook secret is `NOTIVORA_RESEND_WEBHOOK_SECRET`. The install callback path reads that secret from the install secret, then the environment. Never log the key or the webhook secret. Doctor reports `resendConfigured` and never includes the key.

If `resend` is selected and the key or `NOTIVORA_EMAIL_FROM` is empty, doctor `ok` is false. `send` to email throws `PROVIDER_NOT_CONFIGURED`. Construction does not throw. A 4xx body that echoes the API key is stored as `PROVIDER_REJECTED`.

HTTP 2xx marks the delivery `sent` and stores the returned id as `provider_message_id`. HTTP 4xx marks `failed`. HTTP 5xx or a thrown fetch retries with the dispatch backoff. The POST body is `{ from, to, subject, text, html }`. A template that only has `providerTemplateId` is rejected.

Selecting `resend` migrates `notivora_suppressions` and `notivora_provider_events`.

## Webhooks

`POST /notivora/webhooks/resend` is mounted when `resend` is selected for the install. `POST /notivora/webhooks/resend/:tenantId` is the workspace path. The routes do not use `authenticate`. Verify `svix-id`, `svix-timestamp`, and `svix-signature` against `NOTIVORA_RESEND_WEBHOOK_SECRET`. The install path and the workspace path read that secret from the install secret, then the environment. A missing or bad signature returns 401 `{ code: 'INBOUND_SIGNATURE_INVALID' }` and writes no row. A timestamp more than 5 minutes away from now is rejected.

The event id is `svix-id`, or the payload id when that header is absent. Insert `notivora_provider_events` with `provider = 'resend'`. A duplicate event id returns 200 and does not apply the event again.

Find the delivery by `provider_message_id`:

- `email.delivered` sets status `delivered`.
- `email.bounced` or `email.complained` sets status `bounced`, inserts `notivora_suppressions` with kind `email` and reason `bounce` or `complaint`, and cancels every other `queued` email delivery to that address.

A later `send` to a suppressed email drops that channel even for `security`. If no channel remains, the notification is still stored and the result status is `suppressed`. Unhandled event types return 200.

When `replies` is also selected, `email.received` is correlated as described in [Replies](replies.md). If the webhook omits the body or thread headers, NotiVora loads the received email with `fetch`. If `replies` is off, inbound events are ignored and delivery events still apply. SMTP stays send-only and has no inbound route.

Doctor reports whether Resend is configured and never prints the webhook secret. If `resend` is selected and the webhook secret is empty, doctor `ok` is false. If `resend` and `replies` are both on and `NOTIVORA_REPLY_DOMAIN` is empty, doctor `ok` is false. Doctor may print the domain.

```ts
await notifications.send({
  idempotencyKey: 'invoice-paid:inv_1',
  to: { subjectId: 'user-1', email: 'a@example.com' },
  category: 'transactional',
  channels: ['email'],
  template: 'invoice-paid',
  data: { invoiceId: 'inv_1' },
})
```

Tests pass a fake `fetch` to `createNotivora`. They never open a socket. The maintainer live suite is separate. It sends through Resend to `delivered+<run>@resend.dev`, `bounced+<run>@resend.dev`, and `complained+<run>@resend.dev`, then polls `GET /emails/:id` until `last_event` matches. A delivered poll also accepts a later `opened` or `clicked` event. That live path proves send accept and those three outcomes. It does not prove Svix delivery to `POST /notivora/webhooks/resend`. Outbound `providerLive` stays `skipped` until a real run exists. The inbound live path is separate. It sends to `notivora-live+<run>@<NOTIVORA_REPLY_DOMAIN>`, waits for the real `email.received` webhook on `POST /notivora/webhooks/resend`, and verifies `svix-id`, `svix-timestamp`, and `svix-signature` with the real webhook secret. A locally signed fixture is not a live claim. The public URL must be an HTTPS origin that reaches this suite process on port 8787, and the Resend webhook must post to that origin. Reports and logs omit the webhook secret. Inbound `providerLive` stays `skipped` until a real signed webhook run exists.

## Configure

- Feature id: `resend`
- tested: true
- Env keys: `NOTIVORA_RESEND_API_KEY`, `NOTIVORA_EMAIL_FROM`, `NOTIVORA_RESEND_WEBHOOK_SECRET`, `NOTIVORA_REPLY_DOMAIN`
- Secret field names: `NOTIVORA_RESEND_API_KEY`, `NOTIVORA_EMAIL_FROM`, `NOTIVORA_RESEND_WEBHOOK_SECRET`, `NOTIVORA_REPLY_DOMAIN`
- Enable with `NOTIVORA_FEATURES`.
- Enable for the install with `config.setFeatures`.
- Webhook path: `POST /notivora/webhooks/resend`
- Workspace webhook path: `POST /notivora/webhooks/resend/:tenantId`
- Do not add a second client for this provider.
