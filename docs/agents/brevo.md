# Brevo

Feature `brevo` sends email with `fetch` to `POST https://api.brevo.com/v3/smtp/email`. Do not add a Brevo SDK. It is send-only. There is no Brevo webhook route in this step.

`from` is `NOTIVORA_EMAIL_FROM`. Optional sender name is `NOTIVORA_EMAIL_FROM_NAME`. The API key is `NOTIVORA_BREVO_API_KEY`. Read each value from the install secret, then the environment. Never log the key. Doctor reports `brevoConfigured` and never includes the key.

If `brevo` is selected and the key is empty, doctor `ok` is false. `send` to email throws `PROVIDER_NOT_CONFIGURED`. Construction does not throw.

The POST body is `{ sender, to: [{ email }], templateId, params }`. `templateId` is the number in the template's email `providerTemplateId`. `params` is the send `data` object. The body has no `htmlContent` and no `textContent` when `templateId` is set. Inline email copy throws `TEMPLATE_DATA_INVALID` before the request. Transactional and product email also post `List-Unsubscribe` headers when preferences are selected.

HTTP 2xx marks the delivery `sent` and stores the returned `messageId` as `provider_message_id`. HTTP 4xx marks `failed`. HTTP 5xx or a thrown fetch retries with the dispatch backoff.

Selecting `brevo` migrates `notivora_suppressions`. It does not migrate `notivora_provider_events`.

`brevo` cannot be selected with `resend`, `smtp`, or `ses`. `createNotivora({ features: 'brevo,resend' })` throws `PROVIDER_GROUP_CONFLICT` before the database opens.

```ts
const templates = defineTemplates({
  'invoice-paid': {
    defaultLocale: 'en',
    data: {} as { invoiceId: string },
    channels: {
      email: { providerTemplateId: '12' },
    },
  },
})

await notifications.send({
  idempotencyKey: 'invoice-paid:inv_1',
  to: { subjectId: 'user-1', email: 'a@example.com' },
  category: 'transactional',
  channels: ['email'],
  template: 'invoice-paid',
  data: { invoiceId: 'inv_1' },
})
```

Tests pass a fake `fetch` to `createNotivora`. They never open a socket. The maintainer live suite is separate. It posts a template id and params with `X-Sib-Sandbox: drop` on the request and in the JSON `headers` object to `notivora-live+<run>@example.com`. That live path proves auth and payload accept and stores the returned `messageId`. The production adapter does not send that header. The live path does not deliver mail and does not prove inbound. `providerLive` stays `skipped` until a real run exists. The inbox preset does not require `NOTIVORA_BREVO_API_KEY`.

## Configure

- Feature id: `brevo`
- tested: true
- Env keys: `NOTIVORA_BREVO_API_KEY`, `NOTIVORA_EMAIL_FROM`, `NOTIVORA_EMAIL_FROM_NAME`
- Secret field names: `NOTIVORA_BREVO_API_KEY`, `NOTIVORA_EMAIL_FROM`, `NOTIVORA_EMAIL_FROM_NAME`
- Enable with `NOTIVORA_FEATURES`.
- Enable for the install with `config.setFeatures`.
- Webhook path: none
- Workspace webhook path: none
- Do not add a second client for this provider.
