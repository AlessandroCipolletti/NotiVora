# Runtime config

The host does not let NotiVora decide who is an admin. `authenticate(request)` returns `{ subjectId, tenantId?, role?, configureScope?: 'install' | 'tenant' } | null`. Map the host admin, including an AuthVora role, onto `configureScope`.

NotiVora does not ship the admin page.

## Resolution

For a workspace: tenant row, else install row, else `NOTIVORA_FEATURES` or constructor `features`. A call with no tenant uses the install resolution. The next read sees the new row. No process restart.

## Server

```ts
await notivora.config.get()
await notivora.config.setFeatures({ features: 'inbox', actorSubjectId: 'admin-1' })

await notivora.config.get({ tenantId: 'acme' })
await notivora.config.setFeatures({
  tenantId: 'acme',
  features: ['in-app', 'replies'],
  actorSubjectId: 'admin-1',
})
```

`config.get` returns `{ features, source: 'tenant' | 'install' | 'env' }`.

## HTTP

- `GET /notivora/config`
- `GET /notivora/config/tenants/:tenantId`
- `PUT /notivora/config/features`
- `PUT /notivora/config/tenants/:tenantId/features`

Install routes require `configureScope: 'install'`. Workspace routes require `configureScope: 'tenant'` and a callback `tenantId` equal to the workspace. The body cannot name another workspace.

## Enable and disable

Enable migrates that feature's tables if missing. Disable does not drop tables. Queued deliveries for a channel that is no longer enabled become `cancelled`. `sent` rows stay `sent`.

## Errors

- `401` `UNAUTHENTICATED` when `authenticate` returns `null`
- `403` `FORBIDDEN` when the caller lacks the required `configureScope` or names another workspace
- `PROVIDER_GROUP_CONFLICT` when one workspace selects two email or two SMS providers
- `UNSUPPORTED_FEATURE` when the set contains an unsupported id
