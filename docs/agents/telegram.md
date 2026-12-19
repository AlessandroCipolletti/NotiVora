# Telegram

Feature `telegram` connects a person by opening the bot. NotiVora stores the chat id. Sends go to that chat. The host does not collect a phone number. This package still has no settings UI. Reply messages wait for a later step.

`POST /notivora/links/telegram` is authenticated. The same call is `notifications.links.create({ subjectId, channel: 'telegram' })`. The response is `{ url, expiresAt }`. The URL is `https://t.me/<bot>?start=<code>`. The bot username is `NOTIVORA_TELEGRAM_BOT_USERNAME`. Show that URL. Never ask for a phone number. The code expires after 15 minutes. The table stores only the SHA-256 of the code. The hash is not returned. Do not log the code.

The bot token is `NOTIVORA_TELEGRAM_BOT_TOKEN`. The webhook secret is `NOTIVORA_TELEGRAM_WEBHOOK_SECRET`. Read each value from the workspace secret, then the install secret, then the environment. Never log the bot token. Doctor reports `telegramConfigured` only when both the bot token and the webhook secret are non-empty, and never includes them.

If `telegram` is selected and the bot token or webhook secret is empty, doctor `ok` is false. Doctor `ok` is also false when `NOTIVORA_TELEGRAM_BOT_USERNAME` is empty, because the connect URL cannot be built. `telegramConfigured` still reports only the token and the webhook secret. `send` to Telegram throws `PROVIDER_NOT_CONFIGURED`. Construction does not throw. A missing workspace credential does not use another workspace's key.

`POST /notivora/webhooks/telegram` checks header `X-Telegram-Bot-Api-Secret-Token` against the install webhook secret, then the environment. A mismatch is 401 and writes nothing. A workspace webhook secret does not validate the install path. Workspace callback paths with a tenant id wait for a later step.

On `/start <code>`, NotiVora hashes the code, finds an unconsumed unexpired row, sets `consumed_at`, and inserts a subject-scoped `telegram` endpoint whose address is the chat id from the update. The chat id is read from the raw JSON so a large integer keeps every digit. A second `/start` with the same code does not create a second endpoint. A later `/start` with a new code revokes the previous chat for that subject. Other updates return 200 and are ignored.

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

Tests pass a fake `fetch` to `createNotivora`. They never open a socket. Preset `inbox` does not mount the Telegram link or webhook routes.

## Configure

`telegram` is enabled by `NOTIVORA_FEATURES` that includes `telegram`. An admin may later store `NOTIVORA_TELEGRAM_BOT_TOKEN`, `NOTIVORA_TELEGRAM_WEBHOOK_SECRET`, and `NOTIVORA_TELEGRAM_BOT_USERNAME` through the runtime secret API. Reads return only `configured`.
