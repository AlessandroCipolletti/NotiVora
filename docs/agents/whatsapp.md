# WhatsApp

Feature `twilio-whatsapp` sends WhatsApp through Twilio's Messages API with `fetch`. It is not an SMS alias and it is not in the SMS provider group. It may be the only channel, or it may sit beside `twilio-sms`. `vonage-whatsapp` and `meta-whatsapp` stay unsupported. Selecting either throws `UNSUPPORTED_FEATURE`.

The account SID is `NOTIVORA_TWILIO_ACCOUNT_SID`. The auth token is `NOTIVORA_TWILIO_AUTH_TOKEN`. `From` is `NOTIVORA_TWILIO_WHATSAPP_FROM` and looks like `whatsapp:+...`. Read each value from the install secret, then the environment. Never log the token. Doctor reports `whatsappConfigured` and never includes the token. `NOTIVORA_TWILIO_SMS_FROM` is not required.

Selecting `twilio-whatsapp` migrates `notivora_suppressions`, `notivora_provider_events`, and `notivora_endpoints`. `POST /notivora/webhooks/twilio` is mounted when `twilio-sms` or `twilio-whatsapp` is selected. `POST /notivora/webhooks/twilio/:tenantId` is the workspace path and verifies with the install token, then the environment.

## Outbound

The channel wire name is `whatsapp`. The address is `to.phone`, or the phone stored on that subject's WhatsApp endpoint. No endpoint and no phone skips this channel with `ADDRESS_MISSING`.

If that endpoint has `session_expires_at` in the future, send free text. `From` and `To` are prefixed `whatsapp:`. After 24 hours the session is closed and a template is required again. A session send with no free text still needs `channels.whatsapp.providerTemplate` and `language`. Otherwise the template must include those two fields. Missing either throws `WHATSAPP_TEMPLATE_REQUIRED` before insert when WhatsApp is the only channel. When other channels exist, WhatsApp is skipped with that code and the other channels continue.

HTTP 2xx marks the delivery `sent` and stores Twilio's `sid` as `provider_message_id`. The first successful outbound upserts a subject endpoint with channel `whatsapp` and the phone as the address.

```ts
await notifications.send({
  idempotencyKey: 'invoice-paid:inv_1',
  to: { subjectId: 'user-1', phone: '+15555550199' },
  category: 'transactional',
  channels: ['whatsapp'],
  template: 'invoice-paid',
  data: { invoiceId: 'inv_1' },
})
```

## Inbound

Verify `X-Twilio-Signature` the same way as Twilio SMS. The install path and the workspace path read the install token, then the environment. A `From` that starts with `whatsapp:` is a WhatsApp event when `twilio-whatsapp` is selected. Dedup on `notivora_provider_events` with provider `twilio-whatsapp` and `event_id` = `MessageSid`.

A signed inbound sets `session_expires_at` to now plus 24 hours on that subject's WhatsApp endpoint, even when `replies` is off. When `replies` is also selected, `OriginalRepliedMessageSid` matching a stored WhatsApp `provider_message_id` correlates as `provider_thread`. Else one open window attaches as `latest_open_window`, otherwise the row is `ambiguous`. A window accepts audio only when `accept` includes `audio`. Text is capped at 8192. If `NumMedia` is 1 and the content type is audio, store `media_json` as `{ kind: 'audio', contentType, providerMediaId, byteLength }`. Do not download during the webhook. Audio bytes are not stored.

`notifications.media.fetch(inboundId)` loads the pointer, requests the bytes from Twilio with the workspace auth token when the notification has a tenant, and returns them to the host. The media URL must be an `https` Twilio host. The database, logs, doctor JSON, and MCP output must not contain those bytes.

Tests pass a fake `fetch` to `createNotivora`. They never open a socket. The maintainer live suite is separate. There is no WhatsApp live-send scenario. `twilio-whatsapp` `providerLive` is `skipped` because the WhatsApp sandbox needs a phone join, a 3-day session, and approved templates.

## Configure

- Feature id: `twilio-whatsapp`
- tested: true
- Env keys: `NOTIVORA_TWILIO_ACCOUNT_SID`, `NOTIVORA_TWILIO_AUTH_TOKEN`, `NOTIVORA_TWILIO_WHATSAPP_FROM`
- Secret field names: `NOTIVORA_TWILIO_ACCOUNT_SID`, `NOTIVORA_TWILIO_AUTH_TOKEN`, `NOTIVORA_TWILIO_WHATSAPP_FROM`
- Enable with `NOTIVORA_FEATURES`.
- Enable for the install with `config.setFeatures`.
- Webhook path: `POST /notivora/webhooks/twilio`
- Workspace webhook path: `POST /notivora/webhooks/twilio/:tenantId`
- Do not add a second client for this provider.
