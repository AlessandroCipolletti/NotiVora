# Twilio SMS

Feature `twilio-sms` sends SMS with `fetch` to `POST https://api.twilio.com/2010-04-01/Accounts/<sid>/Messages.json`. Do not add the `twilio` npm package. `POST /notivora/webhooks/twilio` is mounted when `twilio-sms` is selected. `POST /notivora/webhooks/twilio/:tenantId` is the workspace path. The routes do not use `authenticate`.

The account SID is `NOTIVORA_TWILIO_ACCOUNT_SID`. The auth token is `NOTIVORA_TWILIO_AUTH_TOKEN`. `From` is `NOTIVORA_TWILIO_SMS_FROM`. Read each value from the install secret, then the environment. The send input cannot override `From`. Never log the token. Doctor reports `twilioConfigured` and never includes the token.

If `twilio-sms` is selected and the SID, token, or `From` is empty, doctor `ok` is false. `send` to SMS throws `PROVIDER_NOT_CONFIGURED`. Construction does not throw. A missing install credential does not fall back to another provider.

The address is `to.phone`, or the phone returned by `resolveRecipient`. A blank phone counts as missing. If both are missing, the SMS delivery is not inserted. The return value includes `{ channel: 'sms', status: 'skipped', code: 'ADDRESS_MISSING' }`. Other channels still send. An SMS-only send with no phone stores the notification, inserts no SMS delivery, and returns `suppressed`. A replay of that key returns the same skipped SMS result and does not POST. An audience recipient without a phone skips SMS for that person only.

HTTP 2xx marks the delivery `sent` and stores Twilio's `sid` as `provider_message_id`. HTTP 4xx marks `failed`. HTTP 5xx or a thrown fetch retries with the dispatch backoff. The POST body is form fields `To`, `From`, and `Body`.

Selecting `twilio-sms` migrates `notivora_suppressions` and `notivora_provider_events`. Phone suppressions are used later.

## Webhooks

Verify `X-Twilio-Signature` over the full URL plus the form parameters with `NOTIVORA_TWILIO_AUTH_TOKEN`. The URL is the public URL Twilio posted to, including the query string. The install path and the workspace path read that token from the install secret, then the environment. A missing or bad signature returns 401 `{ code: 'INBOUND_SIGNATURE_INVALID' }` and writes no row. Never log the token or `Body`.

Read `MessageSid`, `From`, `To`, and `Body`. Dedup on `notivora_provider_events` with provider `twilio` and `event_id` = `MessageSid`. A duplicate returns 200 and does not call `onReply` again.

When `replies` is also selected, one open SMS window for that `From` phone attaches as `latest_open_window`. Phone match uses the digits, so spaces, dashes, and a missing leading `+` still match. Zero or more than one open window stores `ambiguous`. See [Replies](replies.md). If `replies` is off, the webhook returns 200 after the signature check and writes only the provider event. Replies are dropped until the feature is on.

A `From` that starts with `whatsapp:` is handled by `twilio-whatsapp` when that feature is selected. If WhatsApp is off, the webhook returns 200 and writes nothing. See [WhatsApp](whatsapp.md).

`twilio-sms` cannot be selected with `vonage-sms`. `createNotivora({ features: 'twilio-sms,vonage-sms' })` throws `PROVIDER_GROUP_CONFLICT`.

```ts
await notifications.send({
  idempotencyKey: 'invoice-paid:inv_1',
  to: { subjectId: 'user-1', phone: '+15555550199' },
  category: 'transactional',
  channels: ['sms'],
  inline: { body: 'Invoice inv_1 is paid.' },
})
```

Tests pass a fake `fetch` to `createNotivora`. They never open a socket. The maintainer live suite is separate. It calls the Messages API with Twilio test credentials, `NOTIVORA_PROVIDER_LIVE_TWILIO_TEST=1`, `From` `+15005550006`, success `To` `+15005550006`, and invalid `To` `+15005550001`. That live path proves auth, request shape, and the documented invalid-to error `21211`. It does not send a real SMS, fire a status callback, or prove WhatsApp. A missing test flag skips the live path. A live `From` number is refused. `providerLive` stays `skipped` until a real run exists. `twilio-sms-live-delivery` stays skipped because it needs a real handset and a public webhook. Test credentials cannot stand in for live handset delivery or inbound SMS. Preset `inbox` and feature `telegram` do not require Twilio env.

## Configure

- Feature id: `twilio-sms`
- tested: true
- Env keys: `NOTIVORA_TWILIO_ACCOUNT_SID`, `NOTIVORA_TWILIO_AUTH_TOKEN`, `NOTIVORA_TWILIO_SMS_FROM`
- Secret field names: `NOTIVORA_TWILIO_ACCOUNT_SID`, `NOTIVORA_TWILIO_AUTH_TOKEN`, `NOTIVORA_TWILIO_SMS_FROM`
- Enable with `NOTIVORA_FEATURES`.
- Enable for the install with `config.setFeatures`.
- Webhook path: `POST /notivora/webhooks/twilio`
- Workspace webhook path: `POST /notivora/webhooks/twilio/:tenantId`
- Do not add a second client for this provider.
