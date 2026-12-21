# Connection endpoints

The handler lists, registers, and revokes channel endpoints. This package still has no settings UI. Slack outbound is described in [slack](slack.md). Discord outbound is described in [discord](discord.md). Telegram connect, outbound, and replies are described in [telegram](telegram.md). Web Push subscriptions are described in [web push](web-push.md).

`GET /notivora/endpoints`, `POST /notivora/endpoints`, and `DELETE /notivora/endpoints/:id` mount when at least one of `telegram`, `slack`, `discord`, or `web-push` is selected. Preset `inbox` does not mount them. `POST /notivora/endpoints` is 404 for that preset.

These routes use the host `authenticate` callback. The callback may return `role: 'owner' | 'member'`. A missing subject is 401 `UNAUTHENTICATED`. The body cannot choose `subjectId` or `tenantId`.

`GET /notivora/endpoints` returns `{ items }`. Each item is `{ id, scope, channel, tenantId, revokedAt, connected: true }`. The list includes subject-scoped rows for the callback subject. When `role` is `owner` and the callback has a `tenantId`, it also includes that tenant's rows. When `role` is `owner` and the callback has no `tenantId`, it also includes install rows. Members do not receive tenant or install webhook rows. Slack, Discord, and web push addresses are omitted. Telegram may include `chat` with the last two digits only.

`POST /notivora/endpoints` body is `{ channel: 'slack' | 'discord', url }`. The caller must have `role: 'owner'`. A workspace owner with a `tenantId` registers that workspace destination. An install owner with no `tenantId` and `configureScope: 'install'` registers the install webhook. Members, and an owner with no `tenantId` and no install scope, get 403 `FORBIDDEN` and nothing is inserted. A non-https URL is 400. The stored row uses scope `tenant` or `install` and the URL as `address`. A second register for the same scope and channel revokes the previous unrevoked row, then inserts the new URL. Do not log the URL. Doctor JSON does not include webhook URLs.

`DELETE /notivora/endpoints/:id` sets `revoked_at`. The row must belong to the callback subject, or be a tenant row and the role must be `owner` for that tenant, or be an install row and the role must be `owner` with no `tenantId`. Otherwise the response is 404. A later list still returns that row with `revokedAt` set.

The same functions are `notifications.endpoints.list`, `notifications.endpoints.revoke`, and `notifications.endpoints.register`. `register` is what a host server uses after its own admin check. A host that only mounts the handler does not reimplement these routes.

```ts
await notifications.endpoints.register({
  tenantId: 'acme',
  channel: 'slack',
  url: 'https://hooks.slack.com/services/T000/B000/example',
})

await notifications.endpoints.register({
  channel: 'slack',
  url: 'https://hooks.slack.com/services/T000/B000/personal',
})
```

Preset `inbox` does not create `notivora_endpoints`. Selecting `slack`, `discord`, `telegram`, or `web-push` does.

## Configure

Connection routes follow the install feature set. An admin may later enable `slack`, `discord`, `telegram`, or `web-push` for the install through the runtime config API.
