# Replies

Feature `replies` opens a reply window when `send` includes `expectsReply`. The in-app inbox accepts text. A Resend `email.received` event, a verified SES SNS notification, a signed Twilio SMS, a signed Vonage SMS, a signed Twilio WhatsApp message, a Telegram message, a signed Slack message, or a signed Discord payload can attach to that window. The host receives `onReply` once per stored inbound row.

Selecting `replies` migrates `notivora_reply_windows` and `notivora_inbound_messages`. Audio bytes are not stored. `media` is the pointer `{ kind, contentType, providerMediaId, byteLength }` only.

## Send

`expectsReply` is accepted only when `replies` is selected. Otherwise `send` throws `FEATURE_NOT_ENABLED`.

```ts
expectsReply?: { ttl?: string, ttlSeconds?: number, policy?: 'first' | 'until_expiry', accept?: Array<'text' | 'audio'> }
```

Defaults: `ttlSeconds` 7 days, policy `first`, accept `['text']`. `expectsReply: true` uses those defaults. `ttl` accepts `24h`, `30m`, `7d`, or `60s`. Pass `ttl` or `ttlSeconds`, not both.

If the resolved recipient list has more than one subject, `send` throws `REPLY_REQUIRES_SINGLE_RECIPIENT` before insert. A single `to` is valid.

When `resend` or `ses` is also selected and the send includes email, NotiVora generates a token, stores its SHA-256 on the window, and sets `Reply-To` to `n-<token>@<NOTIVORA_REPLY_DOMAIN>`. The raw token is not stored. Read the domain from the install secret, then the environment. A missing domain throws `PROVIDER_NOT_CONFIGURED`.

## Inbox

`POST /notivora/inbox/:deliveryId/reply` is authenticated. The body cannot choose `subjectId`.

- The delivery must be `in_app`, `sent`, belong to the callback subject, and match the callback tenant when one is set. A callback tenant hides another tenant's row and a null-tenant row. Otherwise 404. A queued or cancelled delivery is 404.
- A missing, expired, or answered `first` window returns 409 `REPLY_WINDOW_EXPIRED`. An open window past `expires_at` is marked `expired`.
- Body `{ text?: string, audio?: { contentType, providerMediaId, byteLength } }`. The body cannot choose `subjectId`.
- Text longer than 8192 is 400 and writes nothing. 8192 characters is accepted.
- Audio is rejected when `accept` does not include `audio`. An accepted audio reply stores the pointer only.
- The inbound row uses correlation `in_app`.
- Policy `first` sets the window to `answered` in the same transaction, before `onReply`.
- `onReply({ notificationId, subjectId, correlation: 'in_app', text, media })` runs after the row is stored. When `media` is present, `media.fetch()` returns the bytes to the host.
- If `onReply` throws, the inbound row stays. The host callback must be idempotent. A second POST with policy `first` returns `REPLY_WINDOW_EXPIRED` and does not call again.

Policy `until_expiry` keeps the window `open` until `expires_at` and calls `onReply` for each accepted post.

## Resend inbound

`POST /notivora/webhooks/resend` correlates inbound mail only when both `resend` and `replies` are selected. The workspace path is `POST /notivora/webhooks/resend/:tenantId`. If `replies` is off, inbound events are ignored and delivery events still apply.

A Resend `email.received` webhook carries metadata. When the text or thread headers are missing, NotiVora loads the received email with the install Resend key. Tests pass those fields on the fixture and do not open a socket.

After the Svix check, insert `notivora_provider_events` first. A duplicate event id returns 200 and stops.

Correlation order:

1. `In-Reply-To` or `References` matches a stored `provider_message_id` → `provider_thread`
2. The recipient local part is `n-<token>` and the hash matches one open window → `reply_address`
3. Exactly one open window exists for that sender address → `latest_open_window`
4. Otherwise `ambiguous`, `window_id` is null, and the row is still stored

Text is truncated to 8192. The body is not logged. Policy `first` closes the chosen window only. Ambiguous mail does not close every window and does not call `onAction`.

## SES inbound

`POST /notivora/webhooks/ses` correlates inbound mail only when both `ses` and `replies` are selected. The workspace path is `POST /notivora/webhooks/ses/:tenantId`. If `replies` is off, inbound events are ignored and delivery events still apply. Verify the SNS signature first. Correlation matches Resend. See [SES](ses.md).

## Twilio inbound

`POST /notivora/webhooks/twilio` correlates inbound SMS only when both `twilio-sms` and `replies` are selected. The workspace path is `POST /notivora/webhooks/twilio/:tenantId`. If `replies` is off, the webhook returns 200 after the signature check and writes only the provider event.

Find open windows whose notification has an SMS delivery to this `From` phone. Match the digits, so spaces, dashes, and a missing leading `+` still match.

- One window: correlation `latest_open_window`, attach it, and close it when policy is `first`
- Zero or more than one: correlation `ambiguous`, `window_id` is null, and windows stay open

A later SMS with a new `MessageSid` after the window is closed stores `ambiguous` and does not call `onReply`. Ambiguous SMS with more than one open window still calls `onReply` and does not call `onAction`. `Body` is truncated to 8192 and is not logged. A `From` that starts with `whatsapp:` is a WhatsApp event when `twilio-whatsapp` is selected. See [WhatsApp](whatsapp.md).

## Telegram inbound

`POST /notivora/webhooks/telegram` still binds `/start`. The workspace path is `POST /notivora/webhooks/telegram/:tenantId`. Any other text, audio, or voice message looks up the chat endpoint. No endpoint returns 200 and writes nothing.

- `reply_to_message.message_id` matches a Telegram `provider_message_id` → `provider_thread`
- Else exactly one open window for that subject → `latest_open_window`
- Else `ambiguous`, `window_id` is null, and windows stay open

A voice or audio message stores the `file_id` pointer and does not store bytes. A window accepts that pointer only when `accept` includes `audio`. The host can call Telegram's file API itself if it needs the audio. See [Telegram](telegram.md).

## Doctor

When `replies` is selected, `in-app` is not selected, and no inbound channel (`resend`, `ses`, `twilio-sms`, `vonage-sms`, `telegram`, `twilio-whatsapp`, `slack`, `discord`) is selected, doctor adds `INBOUND_CHANNEL_MISSING` and `ok` is false. Inbox plus replies does not warn.

When `resend` or `ses` and `replies` are on and `NOTIVORA_REPLY_DOMAIN` is empty, doctor `ok` is false. Doctor may print the domain. It does not print the webhook secret.

```ts
await notifications.send({
  idempotencyKey: 'ask:inv_1',
  to: { subjectId: 'user-1' },
  category: 'transactional',
  channels: ['in_app'],
  inline: { title: 'Confirm', body: 'Can you confirm invoice inv_1?' },
  expectsReply: true,
})
```

## Configure

- Feature id: `replies`
- tested: true
- Env keys: `NOTIVORA_INBOUND_BASE_URL`
- Secret field names: none
- Enable with `NOTIVORA_FEATURES`.
- Enable for the install with `config.setFeatures`.
- Webhook path: none
- Workspace webhook path: none
- Do not add a second client for this provider.
