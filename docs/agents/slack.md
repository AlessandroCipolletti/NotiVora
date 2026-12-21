# Slack

Feature `slack` posts to the incoming webhook an owner registered for that tenant, or for the install when there is no `tenantId`. There is no per-user Slack OAuth and no channel picker API. `POST /notivora/webhooks/slack` is mounted when `slack` is selected. `POST /notivora/webhooks/slack/:tenantId` is the workspace path. The routes do not use `authenticate`. The signature uses `NOTIVORA_SLACK_SIGNING_SECRET`. A missing or invalid signature is 401 `INBOUND_SIGNATURE_INVALID` and writes nothing. When `replies` is also selected, a signed Slack message correlates to the single open Slack reply window for that workspace. When `actions` is also selected, the POST includes URL buttons for those action links. This package still has no settings UI.

An owner registers the URL with `POST /notivora/endpoints` or `notifications.endpoints.register`. Members get 403 `FORBIDDEN`. See [connections](connections.md). List JSON omits the URL. Do not log the URL.

Channel `slack` looks up the unrevoked tenant endpoint for that `tenantId`. A send without `tenantId` looks up the install endpoint. No row skips that channel with `ADDRESS_MISSING` and continues other channels. An audience send posts Slack once for that tenant, not once per person. The POST body is JSON `{ text }`. When action links are present, the body also includes Block Kit URL buttons. HTTP 2xx marks the delivery `sent`. HTTP 4xx marks `failed`. HTTP 5xx or a thrown fetch retries with the dispatch backoff. A replay of the same idempotency key does not POST again. A revoked endpoint skips Slack. A different tenant does not use another tenant's URL. Re-registering replaces the stored URL, and the next send uses the new one.

Send-only Slack does not read `NOTIVORA_SLACK_SIGNING_SECRET`. Doctor `ok` stays true when that secret is absent and `actions` and `replies` are off. When `slack` is selected together with `actions` or `replies`, doctor `ok` is false until the signing secret is set. Read the signing secret from the install secret, then the environment. Never log the value and never return it from config or doctor.

Errors and doctor JSON redact the webhook as `https://hooks.slack.com/...`. They must not contain `hooks.slack.com/services/T/B/secret`.

```ts
await notifications.endpoints.register({
  tenantId: 'acme',
  channel: 'slack',
  url: 'https://hooks.slack.com/services/T000/B000/example',
})

await notifications.send({
  idempotencyKey: 'invoice-paid:inv_1',
  tenantId: 'acme',
  to: { subjectId: 'user-1' },
  category: 'transactional',
  channels: ['slack'],
  inline: { body: 'Invoice inv_1 is paid.' },
})
```

Tests pass a fake `fetch` to `createNotivora`. They never open a socket. The maintainer live suite is separate. It registers a dedicated test webhook on `https://hooks.slack.com/services/`, sends with no `tenantId`, and asserts HTTP 200 `ok`. Incoming webhooks do not return a message timestamp. That live path proves the install webhook accepted `{ text }`. List JSON, doctor JSON, reports, and logs omit the webhook URL. The live path does not prove Slack replies or action buttons. `providerLive` stays `skipped` until a real run exists. Preset `inbox` does not mount the connection routes.

## Configure

- Feature id: `slack`
- tested: true
- Env keys: `NOTIVORA_SLACK_SIGNING_SECRET`
- Secret field names: `NOTIVORA_SLACK_SIGNING_SECRET`
- Enable with `NOTIVORA_FEATURES`.
- Enable for the install with `config.setFeatures`.
- Webhook path: `POST /notivora/webhooks/slack`
- Workspace webhook path: `POST /notivora/webhooks/slack/:tenantId`
- Do not add a second client for this provider.
