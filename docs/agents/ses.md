# SES

Feature `ses` sends email through Amazon SES. The optional peer is `@aws-sdk/client-sesv2`. `packages/notivora/src/channels/ses.ts` is the only file that imports that package, and it does so with a dynamic import. The server barrel does not import `@aws-sdk`. An inbox install does not load the AWS SDK.

`POST /notivora/webhooks/ses` is mounted only when `ses` is selected. `POST /notivora/webhooks/ses/:tenantId` is the workspace path and verifies with the install SES secret, then the environment. The routes have no session auth. Point the SES receipt rule and the delivery or bounce SNS topic at this route. Include the original headers on the receipt rule so `In-Reply-To` is present. When those headers are omitted, inbound correlation reads `In-Reply-To` from the raw message content when it is present. Configuring those AWS receipt rules is outside this package.

Verify the SNS signature before parsing the inner SES message. The signing certificate URL is accepted only when the scheme is `https`, the host is `sns.<region>.amazonaws.com`, and the port is the default HTTPS port. Any other certificate URL is 401 `INBOUND_SIGNATURE_INVALID` and writes nothing. Tests inject a verifier and do not fetch the certificate. A verified `SubscriptionConfirmation` is confirmed only when `SubscribeURL` uses that same host rule. Do not log the body or the certificate.

If the peer `@aws-sdk/client-sesv2` is missing, the route returns 501 `PEER_MISSING` and does not write a partial row. Outbound uses the same error code.

Dedup on the SNS `MessageId` in `notivora_provider_events` with provider `ses`. A duplicate id returns 200 and does not apply the event again.

A `Delivery` notification marks the matching email delivery `delivered`. A `Bounce` marks it `bounced`, inserts an email suppression, and cancels queued siblings to that address. The same bounce path applies to `Complaint`.

When `replies` is also selected, a `Received` notification correlates like Resend: `provider_thread` from `In-Reply-To`, then `reply_address` from `n-<token>@domain`, then one open window, else `ambiguous`. If `replies` is off, inbound mail is ignored and delivery events still apply.

`from` is `NOTIVORA_EMAIL_FROM`. Region, access key, and secret are `NOTIVORA_SES_REGION`, `NOTIVORA_SES_ACCESS_KEY_ID`, and `NOTIVORA_SES_SECRET_ACCESS_KEY`. `NOTIVORA_REPLY_DOMAIN` applies to SES the same way it applies to Resend. Read each value from the install secret, then the environment. Never log the secret access key. Doctor reports `sesConfigured` and `sesPeerInstalled` and never includes the secret. Doctor `ok` is false when `ses` and `replies` are on and the domain is empty.

If `ses` is selected and the peer or the keys are missing, doctor `ok` is false. `send` to email throws `PEER_MISSING` when the peer is absent, and `PROVIDER_NOT_CONFIGURED` when the keys are missing. An in-app send does not need the peer. When `routing` is on and the mode is `fallback`, a missing peer continues to the next channel. Construction does not throw. Preset `inbox` does not require the peer or the SES keys.

Send uses the SDK send-email command with inline subject, text, and html. A template that only has `providerTemplateId` is rejected. A 4xx-equivalent error marks the delivery `failed`. Throttling and 5xx-equivalent errors retry with the dispatch backoff. A 4xx body that echoes the secret access key is stored as `PROVIDER_REJECTED`. When `expectsReply` is set, SES sets `Reply-To` to `n-<token>@<NOTIVORA_REPLY_DOMAIN>`.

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

Tests inject a fake client. They never call AWS. The maintainer live suite is separate. It sends through SES to `success@simulator.amazonses.com` and `bounce@simulator.amazonses.com` and asserts that the simulator accepted the request and returned a `MessageId`. A missing `@aws-sdk/client-sesv2` peer skips that live path. Simulator `providerLive` stays `skipped` until a real run exists. The simulator live path does not wait for SNS and does not prove delivery to `POST /notivora/webhooks/ses`. The SNS live path is separate. It sends to `bounce@simulator.amazonses.com`, waits up to 3 minutes for the real SNS bounce notification on `POST /notivora/webhooks/ses`, matches that bounce to the stored SES `MessageId`, and verifies the signature with the real verifier, including the `sns.<region>.amazonaws.com` certificate host check. `snsVerifier: () => true` is not a live claim. The public URL must be an HTTPS origin that reaches this suite process on port 8787, and the SNS HTTPS subscription must post to that origin. Reports and logs omit AWS secrets. SNS `providerLive` stays `skipped` until a real signed bounce run exists.

## Configure

- Feature id: `ses`
- tested: true
- Env keys: `NOTIVORA_SES_REGION`, `NOTIVORA_SES_ACCESS_KEY_ID`, `NOTIVORA_SES_SECRET_ACCESS_KEY`, `NOTIVORA_EMAIL_FROM`, `NOTIVORA_REPLY_DOMAIN`
- Secret field names: `NOTIVORA_SES_REGION`, `NOTIVORA_SES_ACCESS_KEY_ID`, `NOTIVORA_SES_SECRET_ACCESS_KEY`, `NOTIVORA_EMAIL_FROM`, `NOTIVORA_REPLY_DOMAIN`
- Enable with `NOTIVORA_FEATURES`.
- Enable for the install with `config.setFeatures`.
- Webhook path: `POST /notivora/webhooks/ses`
- Workspace webhook path: `POST /notivora/webhooks/ses/:tenantId`
- Do not add a second client for this provider.
