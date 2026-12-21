# Telegram

Feature `telegram` connects a person by opening the bot. NotiVora stores the chat id. Sends go to that chat. The host does not collect a phone number. This package still has no settings UI. When `replies` is also selected, a later message from that chat can attach to an open reply window.

`POST /notivora/links/telegram` is authenticated. The same call is `notifications.links.create({ subjectId, channel: 'telegram' })`. The response is `{ url, expiresAt }`. The URL is `https://t.me/<bot>?start=<code>`. The bot username is `NOTIVORA_TELEGRAM_BOT_USERNAME`. Show that URL. Never ask for a phone number. The code expires after 15 minutes. The table stores only the SHA-256 of the code. The hash is not returned. Do not log the code.

The bot token is `NOTIVORA_TELEGRAM_BOT_TOKEN`. The webhook secret is `NOTIVORA_TELEGRAM_WEBHOOK_SECRET`. Read each value from the install secret, then the environment. Never log the bot token. Doctor reports `telegramConfigured` only when both the bot token and the webhook secret are non-empty, and never includes them.

If `telegram` is selected and the bot token or webhook secret is empty, doctor `ok` is false. Doctor `ok` is also false when `NOTIVORA_TELEGRAM_BOT_USERNAME` is empty, because the connect URL cannot be built. `telegramConfigured` still reports only the token and the webhook secret. `send` to Telegram throws `PROVIDER_NOT_CONFIGURED`. Construction does not throw. A missing install credential does not fall back to another provider.

`POST /notivora/webhooks/telegram` and `POST /notivora/webhooks/telegram/:tenantId` check header `X-Telegram-Bot-Api-Secret-Token` against the install webhook secret, then the environment. A mismatch is 401 and writes nothing.

On `/start <code>`, NotiVora hashes the code, finds an unconsumed unexpired row, sets `consumed_at`, and inserts a subject-scoped `telegram` endpoint whose address is the chat id from the update. The chat id is read from `message.chat` in the raw JSON so a large integer keeps every digit and a nested `reply_to_message.chat` is ignored. A second `/start` with the same code does not create a second endpoint. A later `/start` with a new code revokes the previous chat for that subject. `/start` does not create an inbound reply.

Any other message with text, audio, or voice looks up the unrevoked endpoint by chat id. No endpoint returns 200 and writes nothing. Dedup uses provider `telegram` and the update id. If `reply_to_message.message_id` matches a Telegram `provider_message_id`, correlation is `provider_thread`. Else if that subject has exactly one open window that accepts the reply, correlation is `latest_open_window`. Else correlation is `ambiguous`. A text-only window does not close on a voice note. Text is truncated to 8192. A voice or audio message stores `{ kind: 'audio', contentType, providerMediaId: file_id, byteLength }` and does not store bytes. NotiVora does not download the file. `media.fetch` is not implemented for Telegram. The host can call Telegram's file API itself if it needs the bytes. Policy `first` closes the chosen window before `onReply`. Ambiguous replies do not close windows and do not call `onAction`. If `replies` is off, other updates return 200 and write nothing. See [Replies](replies.md).

Channel `telegram` loads the unrevoked endpoint for that subject. No row skips that channel with `ADDRESS_MISSING` and continues other channels. The POST is `https://api.telegram.org/bot<token>/sendMessage` with `chat_id` and `text`. HTTP 2xx with `ok: true` marks the delivery `sent` and stores `message_id` as `provider_message_id`. HTTP 4xx other than 429 marks `failed`. HTTP 429, HTTP 5xx, or a thrown fetch retries with the dispatch backoff. A replay of the same idempotency key does not POST again. A revoked endpoint skips Telegram.

```ts
const link = await notifications.links.create({
  subjectId: 'user-1',
  channel: 'telegram',
})
// Show link.url. Do not ask for a phone number.

await notifications.send({
  idempotencyKey: 'invoice-paid:inv_1',
  to: { subjectId: 'user-1' },
  category: 'transactional',
  channels: ['telegram'],
  inline: { body: 'Invoice inv_1 is paid.' },
})
```

Tests pass a fake `fetch` to `createNotivora`. They never open a socket. The maintainer live suite is separate. It calls `getMe` to prove the dedicated test bot token, stores the known chat id on a subject endpoint the same way a successful `/start` would, sends through NotiVora `sendMessage`, and asserts delivery `sent`. The suite refuses any other chat id. List JSON omits the full chat id. Doctor JSON, reports, and logs omit the bot token. That live path covers outbound only. It does not prove inbound `/start` or replies, which need a public webhook or a one-time human message. `providerLive` stays `skipped` until a real run exists. Preset `inbox` does not mount the Telegram link or webhook routes.

## Configure

- Feature id: `telegram`
- tested: true
- Env keys: `NOTIVORA_TELEGRAM_BOT_TOKEN`, `NOTIVORA_TELEGRAM_WEBHOOK_SECRET`, `NOTIVORA_TELEGRAM_BOT_USERNAME`
- Secret field names: `NOTIVORA_TELEGRAM_BOT_TOKEN`, `NOTIVORA_TELEGRAM_WEBHOOK_SECRET`, `NOTIVORA_TELEGRAM_BOT_USERNAME`
- Enable with `NOTIVORA_FEATURES`.
- Enable for the install with `config.setFeatures`.
- Webhook path: `POST /notivora/webhooks/telegram`
- Workspace webhook path: `POST /notivora/webhooks/telegram/:tenantId`
- Do not add a second client for this provider.
