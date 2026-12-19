# Resend

Feature `resend` sends email with `fetch` to `POST https://api.resend.com/emails`. Do not add the `resend` npm package. Preset `transactional-email` is tested.

`from` is `NOTIVORA_EMAIL_FROM`. The API key is `NOTIVORA_RESEND_API_KEY`. Read each value from the workspace secret, then the install secret, then the environment. Never log the key. Doctor reports `resendConfigured` and never includes the key.

If `resend` is selected and the key or `NOTIVORA_EMAIL_FROM` is empty, doctor `ok` is false. `send` to email throws `PROVIDER_NOT_CONFIGURED`. Construction does not throw. A 4xx body that echoes the API key is stored as `PROVIDER_REJECTED`.

HTTP 2xx marks the delivery `sent` and stores the returned id as `provider_message_id`. HTTP 4xx marks `failed`. HTTP 5xx or a thrown fetch retries with the dispatch backoff. The POST body is `{ from, to, subject, text, html }`. A template that only has `providerTemplateId` is rejected.

Selecting `resend` migrates `notivora_suppressions` and `notivora_provider_events`. This page does not cover webhook posts.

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

Tests pass a fake `fetch` to `createNotivora`. They never open a socket.
