# Vonage SMS

Feature `vonage-sms` sends SMS with `fetch` to `POST https://rest.nexmo.com/sms/json`. Do not add the `vonage` npm package. `POST /notivora/webhooks/vonage` is mounted when `vonage-sms` is selected. `POST /notivora/webhooks/vonage/:tenantId` is the workspace path. The routes do not use `authenticate`. The signature is a Bearer JWT signed with the API secret. A missing or invalid signature is 401 `INBOUND_SIGNATURE_INVALID` and writes nothing. When `replies` is also selected, a signed inbound SMS correlates to the open reply window for that phone.

The API key is `NOTIVORA_VONAGE_API_KEY`. The API secret is `NOTIVORA_VONAGE_API_SECRET`. `From` is `NOTIVORA_VONAGE_SMS_FROM`. Read each value from the install secret, then the environment. The send input cannot override `From`. Never log the secret. Doctor reports `vonageConfigured` and never includes the secret.

If `vonage-sms` is selected and the key, secret, or `From` is empty, doctor `ok` is false. `send` to SMS throws `PROVIDER_NOT_CONFIGURED`. Construction does not throw. A missing install credential does not fall back to another provider. A Vonage-only selection does not require `NOTIVORA_TWILIO_ACCOUNT_SID`.

The address is `to.phone`, or the phone returned by `resolveRecipient`. A blank phone counts as missing. If both are missing, the SMS delivery is not inserted. The return value includes `{ channel: 'sms', status: 'skipped', code: 'ADDRESS_MISSING' }`. Other channels still send. An SMS-only send with no phone stores the notification, inserts no SMS delivery, and returns `suppressed`. A replay of that key returns the same skipped SMS result and does not POST. The POST destination is digits only, without a leading `+`. A numeric `From` is posted the same way. An alphanumeric sender id is posted unchanged.

HTTP 2xx with Vonage `status` `0` marks the delivery `sent` and stores `message-id` as `provider_message_id`. HTTP 2xx with no message, HTTP 4xx, or a non-zero Vonage status other than throttle or internal error marks `failed`. HTTP 5xx, a thrown fetch, or Vonage status `1`, `5`, `9`, or `10` retries with the dispatch backoff. The POST uses HTTP basic auth and form fields `from`, `to`, and `text`. The API secret stays in the Authorization header and is not posted as `api_secret`. A body that stays inside the GSM basic and extended tables omits `type`. A body outside those tables sets `type` to `unicode`.

Selecting `vonage-sms` migrates `notivora_suppressions` and `notivora_provider_events`. Phone suppressions are used later.

`vonage-sms` cannot be selected with `twilio-sms`. `createNotivora({ features: ['twilio-sms', 'vonage-sms'] })` throws `PROVIDER_GROUP_CONFLICT`. Selecting `vonage-sms` does not select `twilio-whatsapp`. Vonage WhatsApp is unsupported. `vonage-whatsapp` throws `UNSUPPORTED_FEATURE`.

```ts
await notifications.send({
  idempotencyKey: 'invoice-paid:inv_1',
  to: { subjectId: 'user-1', phone: '+15555550199' },
  category: 'transactional',
  channels: ['sms'],
  inline: { body: 'Invoice inv_1 is paid.' },
})
```

Tests pass a fake `fetch` to `createNotivora`. They never open a socket. The maintainer live suite is separate. It posts to `https://rest.nexmo.com/sms/json` on the Vonage fake and on live Vonage to one verified E.164 number, and asserts delivery `sent` plus a stored provider message id. The suite refuses any other `To`. Doctor JSON, reports, and logs omit the API secret. That live path does not prove delivery receipts or inbound SMS. `providerLive` stays `skipped` until a real run exists. Preset `inbox` does not require Vonage env.

## Configure

- Feature id: `vonage-sms`
- tested: true
- Env keys: `NOTIVORA_VONAGE_API_KEY`, `NOTIVORA_VONAGE_API_SECRET`, `NOTIVORA_VONAGE_SMS_FROM`
- Secret field names: `NOTIVORA_VONAGE_API_KEY`, `NOTIVORA_VONAGE_API_SECRET`, `NOTIVORA_VONAGE_SMS_FROM`
- Enable with `NOTIVORA_FEATURES`.
- Enable for the install with `config.setFeatures`.
- Webhook path: `POST /notivora/webhooks/vonage`
- Workspace webhook path: `POST /notivora/webhooks/vonage/:tenantId`
- Do not add a second client for this provider.
