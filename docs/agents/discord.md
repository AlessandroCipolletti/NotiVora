# Discord

Feature `discord` posts to the incoming webhook an owner registered for that tenant, or for the install when there is no `tenantId`. There is no bot token and no per-member channel list. `POST /notivora/webhooks/discord` is mounted when `discord` is selected. `POST /notivora/webhooks/discord/:tenantId` is the workspace path. The routes do not use `authenticate`. The signature uses `NOTIVORA_DISCORD_PUBLIC_KEY`. A missing or invalid signature is 401 `INBOUND_SIGNATURE_INVALID` and writes nothing. A Discord PING returns `{ type: 1 }`. When `replies` is also selected, a signed Discord payload correlates first by `message_reference.message_id` against the stored Discord message id, then to the single open Discord reply window for that workspace. When `actions` is also selected, the POST includes URL buttons for those action links. This package still has no settings UI.

An owner registers the URL with `POST /notivora/endpoints` or `notifications.endpoints.register`. Members get 403 `FORBIDDEN`. See [connections](connections.md). List JSON omits the URL. Do not log the URL.

Migrate creates `notivora_endpoints` and `notivora_provider_events`. It does not create Telegram link tokens.

Channel `discord` looks up the unrevoked tenant endpoint for that `tenantId`. A send without `tenantId` looks up the install endpoint. No row skips that channel with `ADDRESS_MISSING` and continues other channels. An audience send posts Discord once for that tenant, not once per person. A Slack endpoint is not used for a Discord send. The POST body is JSON `{ content }` and uses `wait=true` so the message id can be stored. When action links are present, the body also includes URL buttons. HTTP 2xx marks the delivery `sent`. HTTP 4xx marks `failed`. HTTP 5xx or a thrown fetch retries with the dispatch backoff. A replay of the same idempotency key does not POST again. A revoked endpoint skips Discord. A different tenant does not use another tenant's URL. Re-registering replaces the stored URL, and the next send uses the new one.

Send-only Discord does not read `NOTIVORA_DISCORD_PUBLIC_KEY`. Doctor `ok` stays true when that key is absent and `actions` and `replies` are off. When `discord` is selected together with `actions` or `replies`, doctor `ok` is false until the public key is set. Read the public key from the install secret, then the environment. Never log the value and never return it from config or doctor. There is no Discord bot token.

Errors and doctor JSON redact the webhook as `https://discord.com/api/webhooks/...`. They must not contain the webhook path secret.

```ts
await notifications.endpoints.register({
  tenantId: 'acme',
  channel: 'discord',
  url: 'https://discord.com/api/webhooks/1/example',
})

await notifications.send({
  idempotencyKey: 'invoice-paid:inv_1',
  tenantId: 'acme',
  to: { subjectId: 'user-1' },
  category: 'transactional',
  channels: ['discord'],
  inline: { body: 'Invoice inv_1 is paid.' },
})
```

Tests pass a fake `fetch` to `createNotivora`. They never open a socket. The maintainer live suite is separate. It registers a dedicated test webhook on an `https` Discord webhook host, posts `{ content }` with `wait=true`, sends with no `tenantId`, and asserts HTTP 200 plus a stored message id. That live path proves the install webhook accepted the post. List JSON, doctor JSON, reports, and logs omit the webhook URL. The live path does not prove Discord replies or action buttons. `providerLive` stays `skipped` until a real run exists. Preset `inbox` does not mount the connection routes.

## Configure

- Feature id: `discord`
- tested: true
- Env keys: `NOTIVORA_DISCORD_PUBLIC_KEY`
- Secret field names: `NOTIVORA_DISCORD_PUBLIC_KEY`
- Enable with `NOTIVORA_FEATURES`.
- Enable for the install with `config.setFeatures`.
- Webhook path: `POST /notivora/webhooks/discord`
- Workspace webhook path: `POST /notivora/webhooks/discord/:tenantId`
- Do not add a second client for this provider.
