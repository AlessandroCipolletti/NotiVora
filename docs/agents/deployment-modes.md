# Deployment modes

NotiVora delivers a message the host already decided to send. The host owns users, workspaces, events, and message content. This page is the wiring for the two common installs.

Read [host integration](host-integration.md) and [runtime config](runtime-config.md) with this page.

## Scope

| Owner | Responsibility |
|-------|----------------|
| Host | Users, admins, workspace membership, event ids, which events a workspace has enabled, recipient, title, body, template data, settings UI |
| NotiVora | Install feature selection, env provider keys, send, inbox, preferences, inbound webhooks, delivery retries, tenant isolation for delivery |

NotiVora does not subscribe to host events. The host calls `send` when its own code decides a notice is due. Workspace notification on or off per event lives in host code.

`authenticate` maps the host session onto `{ subjectId, tenantId?, role?, configureScope? }`. NotiVora does not decide who is an admin.

## Personal install

One operator. Notifications go to that one subject.

1. Select features with `NOTIVORA_FEATURES` or constructor `features`.
2. Set one environment key set per selected provider. `config.setSecret` with `configureScope: 'install'` is an optional encrypted override of those env keys.
3. Call `send` with `to.subjectId` set to that admin. Omit `tenantId`.
4. Mount the inbox. The same subject reads it.
5. Slack and Discord: an install owner with no `tenantId` registers the install destination webhook. Personal `send` with no `tenantId` uses that webhook. See [connections](connections.md).

```ts
await notifications.send({
  idempotencyKey: 'login:admin-1:2026-12-21',
  to: { subjectId: 'admin-1', email: 'admin@example.com' },
  category: 'security',
  channels: ['in_app', 'email'],
  inline: { title: 'New sign-in', body: 'A new session started.' },
})
```

The host decides which of its own events notify that admin.

## Multi-workspace platform

Several customer workspaces. The parent project uses the same env keys for the whole install. Workspace admins never set a provider API key.

### Platform admin

`authenticate` returns `configureScope: 'install'`.

1. `config.setFeatures` selects the install channels and providers once.
2. Set one environment key set per selected provider for the whole parent project.
3. Shared provider accounts use the install webhook paths, or a workspace path when the host wants tenant correlation. Both paths verify with the install secret, then the environment. See [runtime config](runtime-config.md).

`configureScope: 'install'` may also read `/notivora/config/tenants/:tenantId` for that workspace's `webhookUrls`.

### Workspace admin

`authenticate` returns `configureScope: 'tenant'` and that workspace `tenantId`.

1. `config.get({ tenantId })` returns `features`, `providers`, and `webhookUrls`.
2. Slack and Discord destination webhooks are registered by an owner for that `tenantId`. See [connections](connections.md).
3. The workspace admin does not set a provider API key, does not change the install feature set, and does not change another workspace.

### Send inside a workspace

Pass `tenantId` on every workspace send. Inbox HTTP uses the callback `tenantId` and lists only that tenant. A send that omits `tenantId` is an install send and does not appear in a workspace inbox.

The host stores the event list and each workspace's on or off choices. The host calls `send` with `tenantId` only when that workspace has the event enabled.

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

`workspaceChannelsFor` is host code. The host stores which events notify which channels for that workspace. NotiVora has no event table. Constructor `routing` may stay as an install-wide default when the host omits `channels`. Per-event channel choice stays in the host. Category preferences can still opt a subject out of `transactional` or `product` on a channel. `security` stays locked.

Fan-out to workspace members uses `audience`, not a host loop. See [audiences](audiences.md).

## What the host still builds

- The settings pages for host events and workspace on or off choices
- The event list and the mapping from event to `send`
- Membership checks before `configureScope` is returned
- The env keys for each selected provider
