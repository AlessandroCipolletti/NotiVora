# Runtime config

The host does not let NotiVora decide who is an admin. `authenticate(request)` returns `{ subjectId, tenantId?, role?, configureScope?: 'install' | 'tenant' } | null`. Map the host admin role onto `configureScope`.

NotiVora does not ship the admin page. The host may build one that calls this API.

## Resolution

Install row, else `NOTIVORA_FEATURES` or constructor `features`. A call with a `tenantId` still returns that install selection. Leftover workspace feature rows and workspace secret rows are ignored. The next read sees the new row. No process restart.

One install selects at most one email provider and at most one SMS provider. Zero of either is valid. A workspace does not pick its own email or SMS provider. See [deployment modes](deployment-modes.md).

## Server

```ts
await notivora.config.get()
await notivora.config.setFeatures({ features: 'inbox', actorSubjectId: 'admin-1' })
await notivora.config.get({ tenantId: 'acme' })
```

`config.get` returns `{ features, source: 'install' | 'env', providers: [{ id, configured, source }] }`. Provider `source` is `'install'`, `'env'`, or `null`. `config.get({ tenantId })` also returns `webhookUrls` for the inbound providers the install has enabled. Those URLs contain the tenant id and no secret.

`config.setFeatures` and `config.setSecret` with a `tenantId` throw `INVALID_INPUT`. Feature selection and provider keys are install-wide.

## HTTP

- `GET /notivora/config`
- `GET /notivora/config/tenants/:tenantId`
- `PUT /notivora/config/features`
- `PUT /notivora/config/secrets/:provider`
- `DELETE /notivora/config/secrets/:provider`

Install routes require `configureScope: 'install'`. `GET /notivora/config/tenants/:tenantId` accepts `configureScope: 'install'`, or `configureScope: 'tenant'` with a callback `tenantId` equal to the workspace. The body cannot name another workspace. A tenant admin cannot change features or secrets.

## Enable and disable

Enable migrates that feature's tables if missing. Disable does not drop tables. Queued deliveries for a channel that is no longer enabled become `cancelled`. `sent` rows stay `sent`.

## Secrets

The parent project supplies one key set per provider for the whole install. Prefer the environment, for example `NOTIVORA_RESEND_API_KEY` or `NOTIVORA_TWILIO_AUTH_TOKEN`. `config.setSecret` and `config.clearSecret` store or delete one install provider record as an optional encrypted override of the environment.

```ts
await notivora.config.setSecret({
  provider: 'resend',
  values: {
    NOTIVORA_RESEND_API_KEY: '<host-value>',
    NOTIVORA_EMAIL_FROM: 'noreply@example.com',
    NOTIVORA_RESEND_WEBHOOK_SECRET: '<host-value>',
  },
  actorSubjectId: 'admin-1',
})
await notivora.config.clearSecret({ provider: 'resend', actorSubjectId: 'admin-1' })
```

A later `setSecret` merges the new keys into the stored install record for that provider.

`values` accepts only the registry env keys for that provider:

- `smtp`: `NOTIVORA_SMTP_URL`, `NOTIVORA_EMAIL_FROM`
- `resend`: `NOTIVORA_RESEND_API_KEY`, `NOTIVORA_EMAIL_FROM`, `NOTIVORA_RESEND_WEBHOOK_SECRET`, `NOTIVORA_REPLY_DOMAIN`
- `ses`: `NOTIVORA_SES_REGION`, `NOTIVORA_SES_ACCESS_KEY_ID`, `NOTIVORA_SES_SECRET_ACCESS_KEY`, `NOTIVORA_EMAIL_FROM`, `NOTIVORA_REPLY_DOMAIN`
- `brevo`: `NOTIVORA_BREVO_API_KEY`, `NOTIVORA_EMAIL_FROM`, `NOTIVORA_EMAIL_FROM_NAME`
- `twilio-sms`: `NOTIVORA_TWILIO_ACCOUNT_SID`, `NOTIVORA_TWILIO_AUTH_TOKEN`, `NOTIVORA_TWILIO_SMS_FROM`
- `vonage-sms`: `NOTIVORA_VONAGE_API_KEY`, `NOTIVORA_VONAGE_API_SECRET`, `NOTIVORA_VONAGE_SMS_FROM`
- `twilio-whatsapp`: `NOTIVORA_TWILIO_ACCOUNT_SID`, `NOTIVORA_TWILIO_AUTH_TOKEN`, `NOTIVORA_TWILIO_WHATSAPP_FROM`
- `web-push`: `NOTIVORA_VAPID_PUBLIC_KEY`, `NOTIVORA_VAPID_PRIVATE_KEY`, `NOTIVORA_VAPID_SUBJECT`
- `telegram`: `NOTIVORA_TELEGRAM_BOT_TOKEN`, `NOTIVORA_TELEGRAM_WEBHOOK_SECRET`, `NOTIVORA_TELEGRAM_BOT_USERNAME`
- `slack`: `NOTIVORA_SLACK_SIGNING_SECRET` (required only when `actions` or `replies` is also selected)
- `discord`: `NOTIVORA_DISCORD_PUBLIC_KEY` (required only when `actions` or `replies` is also selected)
- `actions`: `NOTIVORA_ACTION_SECRET`. `NOTIVORA_PUBLIC_BASE_URL` is the host origin for action links and is not a stored secret.

Fallback order: install secret, then the environment. `config.get` returns `configured: true` or `false` and never the value. `NOTIVORA_CONFIG_SECRET` is required only when a secret is stored through the API. An install that only uses environment credentials does not need this key. `send` resolves features without reading stored secrets.

Slack and Discord incoming webhook URLs are destinations, not provider API keys. An owner registers that URL. See [connections](connections.md).

## Webhooks

Install callback paths stay unchanged:

- `POST /notivora/webhooks/resend`
- `POST /notivora/webhooks/ses`
- `POST /notivora/webhooks/twilio`
- `POST /notivora/webhooks/telegram`
- `POST /notivora/webhooks/vonage`
- `POST /notivora/webhooks/slack`
- `POST /notivora/webhooks/discord`

Workspace callback paths add the tenant id for delivery correlation:

- `POST /notivora/webhooks/resend/:tenantId`
- `POST /notivora/webhooks/ses/:tenantId`
- `POST /notivora/webhooks/twilio/:tenantId`
- `POST /notivora/webhooks/telegram/:tenantId`
- `POST /notivora/webhooks/vonage/:tenantId`
- `POST /notivora/webhooks/slack/:tenantId`
- `POST /notivora/webhooks/discord/:tenantId`

Both paths verify with the install secret, then the environment. A missing secret is 401 `INBOUND_SIGNATURE_INVALID` and writes nothing.

A valid workspace event applies only to that workspace's deliveries and reply windows. An event whose provider message id belongs to another workspace is stored as unmatched and does not change the other workspace.

`config.get({ tenantId })` returns `webhookUrls` and no secret. Those URLs use `publicBaseUrl` and `httpPrefix`. The host pastes those URLs into the provider dashboard when it wants tenant correlation. NotiVora does not open the provider dashboard.

## Errors

- `401` `UNAUTHENTICATED` when `authenticate` returns `null`
- `403` `FORBIDDEN` when the caller lacks the required `configureScope` or names another workspace
- `INVALID_INPUT` when `setFeatures` or `setSecret` names a workspace
- `PROVIDER_GROUP_CONFLICT` when the install selects two email or two SMS providers
- `UNSUPPORTED_FEATURE` when the set contains an unsupported id
- `CONFIG_SECRET_MISSING` when `setSecret` runs without `NOTIVORA_CONFIG_SECRET`
