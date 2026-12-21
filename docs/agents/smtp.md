# SMTP

Feature `smtp` sends email through a host mail server. It is send-only. SMTP cannot receive mail. Replies on email require `resend` or `ses`. There is no SMTP webhook route.

`from` is `NOTIVORA_EMAIL_FROM`. The server URL is `NOTIVORA_SMTP_URL`, for example `smtp://user:password@host:587`. Read each value from the install secret, then the environment. Never log the URL. Doctor reports `smtpConfigured` and never includes the URL.

If `smtp` is selected and the URL or `NOTIVORA_EMAIL_FROM` is empty, doctor `ok` is false. `send` to email throws `PROVIDER_NOT_CONFIGURED`. Construction does not throw.

Selecting `smtp` migrates `notivora_suppressions`. It does not migrate `notivora_provider_events`. If a previous Resend migrate already created `notivora_suppressions`, the SMTP baseline sees that table and does not create a second one.

`smtp` cannot be selected with `resend`. `createNotivora({ features: 'resend,smtp' })` throws `PROVIDER_GROUP_CONFLICT` before the database opens.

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

SMTP 4xx replies retry with the dispatch backoff. SMTP 5xx replies mark the delivery `failed`. A template that only has `providerTemplateId` is rejected. When the server advertises STARTTLS, the adapter upgrades before AUTH.

Tests pass a fake socket factory to `createNotivora`. They never connect to a real server. The maintainer live suite is separate. It connects to a capture SMTP server, proves STARTTLS or the `smtps` URL scheme, AUTH, and accept, and asserts delivery `sent`. A capture server on `smtp://` must advertise STARTTLS. The suite refuses a host or recipient that is not the configured capture destination, and a capture URL without a password. Doctor JSON, reports, and logs omit the SMTP URL. That live path does not prove bounce handling or SMTP inbound, because SMTP is send-only. `providerLive` stays `skipped` until a real run exists. The inbox preset does not require `NOTIVORA_SMTP_URL`.

## Configure

- Feature id: `smtp`
- tested: true
- Env keys: `NOTIVORA_SMTP_URL`, `NOTIVORA_EMAIL_FROM`
- Secret field names: `NOTIVORA_SMTP_URL`, `NOTIVORA_EMAIL_FROM`
- Enable with `NOTIVORA_FEATURES`.
- Enable for the install with `config.setFeatures`.
- Webhook path: none
- Workspace webhook path: none
- Do not add a second client for this provider.
