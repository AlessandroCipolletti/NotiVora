# Runtime config

The host does not let NotiVora decide who is an admin. `authenticate(request)` returns `{ subjectId, tenantId?, role?, configureScope?: 'install' | 'tenant' } | null`. Map the host admin, including an AuthVora role, onto `configureScope`.

NotiVora does not ship the admin page.

## Resolution

For a workspace: tenant row, else install row, else `NOTIVORA_FEATURES` or constructor `features`. A call with no tenant uses the install resolution. The next read sees the new row. No process restart.

After `config.setAvailableFeatures`, a workspace selection and the install default must be a subset of that catalog. The catalog may list more than one email provider and more than one SMS provider. One workspace still selects at most one of each. Until a catalog is stored, a workspace may select any valid feature set. See [deployment modes](deployment-modes.md).

## Server

```ts
await notivora.config.get()
await notivora.config.setAvailableFeatures({
  features: ['in-app', 'resend', 'smtp', 'templates', 'preferences'],
  actorSubjectId: 'admin-1',
})
await notivora.config.setFeatures({ features: 'inbox', actorSubjectId: 'admin-1' })

await notivora.config.get({ tenantId: 'acme' })
await notivora.config.setFeatures({
  tenantId: 'acme',
  features: ['in-app', 'replies'],
  actorSubjectId: 'admin-1',
})
```

`config.get` returns `{ features, availableFeatures, source: 'tenant' | 'install' | 'env', providers: [{ id, configured }] }`. `availableFeatures` is the stored catalog, or every supported feature id when no catalog is stored. `config.get({ tenantId })` also returns `webhookUrls` for the inbound providers that workspace has enabled. Those URLs contain the tenant id and no secret.

## HTTP

- `GET /notivora/config`
- `GET /notivora/config/tenants/:tenantId`
- `PUT /notivora/config/features`
- `PUT /notivora/config/available`
- `PUT /notivora/config/tenants/:tenantId/features`
- `PUT /notivora/config/secrets/:provider`
- `PUT /notivora/config/tenants/:tenantId/secrets/:provider`
- `DELETE /notivora/config/secrets/:provider`
- `DELETE /notivora/config/tenants/:tenantId/secrets/:provider`

Install routes, including `PUT /notivora/config/available`, require `configureScope: 'install'`. Workspace routes accept `configureScope: 'install'`, or `configureScope: 'tenant'` with a callback `tenantId` equal to the workspace. The body cannot name another workspace. A tenant admin cannot change the catalog.

## Enable and disable

Enable migrates that feature's tables if missing. Disable does not drop tables. Queued deliveries for a channel that is no longer enabled become `cancelled`. `sent` rows stay `sent`.

## Secrets

`config.setSecret` and `config.clearSecret` store or delete one provider record for the install or for one workspace.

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

await notivora.config.setSecret({
  tenantId: 'acme',
  provider: 'smtp',
  values: {
    NOTIVORA_SMTP_URL: 'smtp://<host-value>',
    NOTIVORA_EMAIL_FROM: 'noreply@example.com',
  },
  actorSubjectId: 'admin-1',
})
await notivora.config.clearSecret({ tenantId: 'acme', provider: 'smtp', actorSubjectId: 'admin-1' })
```

A later `setSecret` merges the new keys into the stored record for that provider.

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

Fallback order: workspace secret, install secret, environment. `config.get` returns `configured: true` or `false` and never the value. `NOTIVORA_CONFIG_SECRET` is required only when a secret is stored through the API. An install that only uses environment credentials does not need this key. `send` resolves features without reading stored secrets.

## Webhooks

Install callback paths stay unchanged:

- `POST /notivora/webhooks/resend`
- `POST /notivora/webhooks/ses`
- `POST /notivora/webhooks/twilio`
- `POST /notivora/webhooks/telegram`
- `POST /notivora/webhooks/vonage`
- `POST /notivora/webhooks/slack`
- `POST /notivora/webhooks/discord`

Workspace callback paths add the tenant id:

- `POST /notivora/webhooks/resend/:tenantId`
- `POST /notivora/webhooks/ses/:tenantId`
- `POST /notivora/webhooks/twilio/:tenantId`
- `POST /notivora/webhooks/telegram/:tenantId`
- `POST /notivora/webhooks/vonage/:tenantId`
- `POST /notivora/webhooks/slack/:tenantId`
- `POST /notivora/webhooks/discord/:tenantId`

A workspace path uses only that workspace's secret. It does not fall back to the install secret or the environment. A missing workspace secret is 401 `INBOUND_SIGNATURE_INVALID` and writes nothing. The install path still reads the install secret, then the environment.

A valid workspace event applies only to that workspace's deliveries and reply windows. An event whose provider message id belongs to another workspace is stored as unmatched and does not change the other workspace.

`config.get({ tenantId })` returns `webhookUrls` and no secret. Those URLs use `publicBaseUrl` and `httpPrefix`. The host pastes those URLs into the provider dashboard. NotiVora does not open the provider dashboard.

## Errors

- `401` `UNAUTHENTICATED` when `authenticate` returns `null`
- `403` `FORBIDDEN` when the caller lacks the required `configureScope` or names another workspace
- `PROVIDER_GROUP_CONFLICT` when one workspace selects two email or two SMS providers
- `FEATURE_NOT_AVAILABLE` when a selection or secret names a feature outside the stored catalog
- `UNSUPPORTED_FEATURE` when the set contains an unsupported id
- `CONFIG_SECRET_MISSING` when `setSecret` runs without `NOTIVORA_CONFIG_SECRET`
