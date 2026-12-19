# SES

Feature `ses` sends email through Amazon SES. The optional peer is `@aws-sdk/client-sesv2`. `packages/notivora/src/channels/ses.ts` is the only file that imports that package, and it does so with a dynamic import. The server barrel does not import `@aws-sdk`. An inbox install does not load the AWS SDK.

Inbound is not in this step. `POST /notivora/webhooks/ses` is not mounted and returns 404. SNS signature verification and reply correlation wait for a later step. Selecting `ses` still creates `notivora_suppressions` and `notivora_provider_events`.

`from` is `NOTIVORA_EMAIL_FROM`. Region, access key, and secret are `NOTIVORA_SES_REGION`, `NOTIVORA_SES_ACCESS_KEY_ID`, and `NOTIVORA_SES_SECRET_ACCESS_KEY`. Read each value from the workspace secret, then the install secret, then the environment. Never log the secret access key. Doctor reports `sesConfigured` and `sesPeerInstalled` and never includes the secret.

If `ses` is selected and the peer or the keys are missing, doctor `ok` is false. `send` to email throws `PEER_MISSING` when the peer is absent, and `PROVIDER_NOT_CONFIGURED` when the keys are missing. An in-app send does not need the peer. When `routing` is on and the mode is `fallback`, a missing peer continues to the next channel. Construction does not throw. Preset `inbox` does not require the peer or the SES keys. `NOTIVORA_REPLY_DOMAIN` is listed for a later inbound step and is not required for outbound SES.

Send uses the SDK send-email command with inline subject, text, and html. A template that only has `providerTemplateId` is rejected. A 4xx-equivalent error marks the delivery `failed`. Throttling and 5xx-equivalent errors retry with the dispatch backoff. A 4xx body that echoes the secret access key is stored as `PROVIDER_REJECTED`.

`ses` cannot be selected with `resend`, `smtp`, or `brevo`. `createNotivora({ features: 'ses,resend' })` throws `PROVIDER_GROUP_CONFLICT` before the database opens.

```ts
await notifications.send({
  idempotencyKey: 'invoice-paid:inv_1',
  to: { subjectId: 'user-1', email: 'a@example.com' },
  category: 'transactional',
  channels: ['email'],
  inline: { title: 'Invoice paid', body: 'Invoice inv_1 is paid.' },
})
```

Tests inject a fake client. They never call AWS.

## Configure

`ses` is enabled by `NOTIVORA_FEATURES` that includes `ses`. Install `@aws-sdk/client-sesv2` in the host. An admin may later store the SES keys and `NOTIVORA_EMAIL_FROM` through the runtime secret API. Reads return only `configured`.
