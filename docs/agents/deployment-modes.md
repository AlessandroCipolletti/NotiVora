# Deployment modes

NotiVora delivers a message the host already decided to send. The host owns users, workspaces, events, and message content. This page is the wiring for the two common installs.

Read [host integration](host-integration.md) and [runtime config](runtime-config.md) with this page.

## Scope

| Owner | Responsibility |
|-------|----------------|
| Host | Users, admins, workspace membership, which event fires, recipient, title, body, template data, settings UI |
| NotiVora | Feature selection, provider credentials, send, inbox, preferences, inbound webhooks, delivery retries |

NotiVora does not subscribe to host events. The host calls `send` when its own code decides a notice is due.

`authenticate` maps the host session onto `{ subjectId, tenantId?, role?, configureScope? }`. NotiVora does not decide who is an admin.

## Personal install

One operator. Notifications go to that one subject.

1. Select features with `NOTIVORA_FEATURES` or constructor `features`.
2. Store provider keys in the environment or with `config.setSecret` and `configureScope: 'install'`.
3. Call `send` with `to.subjectId` set to that admin. Omit `tenantId`.
4. Mount the inbox. The same subject reads it.

```ts
await notifications.send({
  idempotencyKey: 'login:admin-1:2026-12-21',
  to: { subjectId: 'admin-1', email: 'admin@example.com' },
  category: 'security',
  channels: ['in_app', 'email'],
  inline: { title: 'New sign-in', body: 'A new session started.' },
})
```

Slack and Discord send only with a `tenantId`. A personal host that wants those channels picks one constant tenant id, returns it from `authenticate`, and passes it on `send` and `endpoints.register`.

A personal install does not need `config.setAvailableFeatures`. The selected features are the install.

## Multi-workspace platform

Several customer workspaces. A platform admin runs the install. A workspace admin runs one tenant.

### Platform admin

`authenticate` returns `configureScope: 'install'`.

1. `config.setAvailableFeatures` lists every feature and provider the platform offers. The catalog may include `resend` and `smtp` together, or `twilio-sms` and `vonage-sms` together.
2. `config.setFeatures` sets the default selection for workspaces with no override. That default still has at most one email provider and at most one SMS provider.
3. `config.setSecret` stores the platform provider keys.
4. Shared provider accounts use the install webhook paths in [runtime config](runtime-config.md).

`configureScope: 'install'` may also read and write `/notivora/config/tenants/:tenantId`. Use that when the platform admin repairs one workspace.

### Workspace admin

`authenticate` returns `configureScope: 'tenant'` and that workspace `tenantId`.

1. `config.get({ tenantId })` returns `features`, `availableFeatures`, `providers`, and `webhookUrls`.
2. `config.setFeatures({ tenantId, features })` chooses a subset of `availableFeatures`. The workspace still picks at most one email provider and at most one SMS provider.
3. `config.setSecret({ tenantId, provider, values })` stores a workspace key when that workspace brings its own provider account. Otherwise send uses the workspace secret, then the install secret, then the environment.
4. A workspace-owned provider account pastes `webhookUrls` into that provider. The workspace path uses only that workspace secret.
5. Slack and Discord webhooks are registered by an owner for that `tenantId`. See [connections](connections.md).

A workspace admin cannot change the catalog, install secrets, or another workspace.

### Send inside a workspace

Pass `tenantId` on every workspace send. Inbox HTTP uses the callback `tenantId`. A send that omits `tenantId` is an install send and can appear in that subject's inbox beside workspace rows.

```ts
await notifications.send({
  idempotencyKey: `invoice-paid:${invoiceId}`,
  tenantId: workspaceId,
  to: { subjectId: customerId, email: customerEmail },
  category: 'transactional',
  channels: workspaceChannelsFor('invoice-paid'),
  template: 'invoice-paid',
  data: { invoiceId },
})
```

`workspaceChannelsFor` is host code. The host stores which events notify which channels for that workspace. NotiVora has no event table. Category preferences can still opt a subject out of `transactional` or `product` on a channel. `security` stays locked.

Fan-out to workspace members uses `audience`, not a host loop. See [audiences](audiences.md).

## What the host still builds

- The settings pages that call the config routes
- The event list and the mapping from event to `send`
- Membership checks before `configureScope` is returned
- Any constant tenant id used by a personal Slack or Discord install
