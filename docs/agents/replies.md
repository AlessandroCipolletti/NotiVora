# Replies

Feature `replies` opens a reply window when `send` includes `expectsReply`. The in-app inbox accepts text. The host receives `onReply` once per stored inbound row. External channels are not correlated yet. Resend inbound, Twilio inbound, Telegram replies, WhatsApp, and Slack or Discord thread replies wait for later steps.

Selecting `replies` migrates `notivora_reply_windows` and `notivora_inbound_messages`. Audio bytes are not stored. `media` is the pointer `{ contentType, providerMediaId, byteLength }` only.

## Send

`expectsReply` is accepted only when `replies` is selected. Otherwise `send` throws `FEATURE_NOT_ENABLED`.

```ts
expectsReply?: { ttlSeconds?: number, policy?: 'first' | 'until_expiry', accept?: Array<'text' | 'audio'> }
```

Defaults: `ttlSeconds` 7 days, policy `first`, accept `['text']`. `expectsReply: true` uses those defaults.

If the resolved recipient list has more than one subject, `send` throws `REPLY_REQUIRES_SINGLE_RECIPIENT` before insert. A single `to` is valid.

## Inbox

`POST /notivora/inbox/:deliveryId/reply` is authenticated. The body cannot choose `subjectId`.

- The delivery must be `in_app`, `sent`, belong to the callback subject, and match the callback tenant when one is set. A null-tenant row stays visible. Otherwise 404. A queued or cancelled delivery is 404.
- A missing, expired, or answered `first` window returns 409 `REPLY_WINDOW_EXPIRED`. An open window past `expires_at` is marked `expired`.
- Body `{ text?: string, audio?: { contentType, providerMediaId, byteLength } }`. The body cannot choose `subjectId`.
- Text longer than 8192 is 400 and writes nothing. 8192 characters is accepted.
- Audio is rejected when `accept` does not include `audio`. An accepted audio reply stores the pointer only.
- The inbound row uses correlation `in_app`.
- Policy `first` sets the window to `answered` in the same transaction, before `onReply`.
- `onReply({ notificationId, subjectId, correlation: 'in_app', text, media })` runs after the row is stored.
- If `onReply` throws, the inbound row stays. The host callback must be idempotent. A second POST with policy `first` returns `REPLY_WINDOW_EXPIRED` and does not call again.

Policy `until_expiry` keeps the window `open` until `expires_at` and calls `onReply` for each accepted post.

## Doctor

When `replies` is selected, `in-app` is not selected, and no inbound channel (`resend`, `ses`, `twilio-sms`, `telegram`, `whatsapp`) is selected, doctor adds `INBOUND_CHANNEL_MISSING` and `ok` is false. Inbox plus replies does not warn.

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
