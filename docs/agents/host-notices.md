# Host notices

The host decides when a notice is due and then calls `send`. Optional helpers from `notivora/types` only shape that call. They do not send.

Subject id is the host user id. Tenant id is the host tenant id.

## Recipients

```ts
import { createNotivora, bindMemberRemoved, toRecipient } from 'notivora/server'

const hostUsers = {
  async get(subjectId: string) {
    return { id: subjectId, email: 'ada@example.com' }
  },
}

export const notivora = createNotivora({
  databaseUrl: process.env.NOTIVORA_DATABASE_URL ?? '',
  features: ['in-app', 'resend', 'templates', 'preferences', 'audiences'],
  async resolveRecipient(subjectId) {
    const user = await hostUsers.get(subjectId)
    return user ? toRecipient({ id: user.id, email: user.email }) : null
  },
  async resolveTenantRecipients(_tenantId) {
    return [
      { subjectId: 'user-owner', role: 'owner', email: 'owner@example.com' },
      { subjectId: 'user-member', role: 'member', email: 'member@example.com' },
    ]
  },
})

export const onMemberRemoved = bindMemberRemoved(notivora)
```

If the host membership row uses `founder`, map that person to `owner` before returning the role. NotiVora does not map founder to owner.

`bindMemberRemoved(notifications)` returns the `onMemberRemoved` body. It calls `revokeUndelivered({ tenantId, subjectId: userId })`. Queued work is cancelled. Mail already `sent` stays sent. `audiences` must be selected, otherwise revoke throws `FEATURE_NOT_ENABLED`. Preset `transactional-email` does not include `audiences`.

## Owner notice

```ts
import { ownerNotice } from 'notivora/types'

await notifications.send({
  ...ownerNotice(tenantId),
  idempotencyKey: `invoice-paid:${invoiceId}`,
  template: 'invoice-paid',
  data: { invoiceId },
})
```

`ownerNotice(tenantId)` returns `{ tenantId, audience: { roles: ['owner'], exceptActor: true }, category: 'transactional' }`. It does not call `send`. The host adds `idempotencyKey` and `template`. `audiences` must be selected, and `resolveTenantRecipients` must be set. Pass `actorSubjectId` when the person who started the event should be skipped. `resolveTenantRecipients` must return `owner` for a founder if that person should receive owner mail.

Suggested template ids, written by the host and not registered by this package: `invoice-paid`, `payment-failed`, `trial-ending`.

A host that wants one specific user, not every owner, does not use `ownerNotice`. They pass `to`. Mail to the person who started a trial stays a single recipient.

## Actor notice

```ts
import { actorNotice } from 'notivora/types'

await notifications.send({
  ...actorNotice({ subjectId, tenantId, shared }),
  idempotencyKey: `file-ready:${fileId}`,
  template: 'file-ready',
  data: { fileId },
})
```

`actorNotice({ subjectId, tenantId, shared })` returns `{ to: { subjectId }, tenantId, category: 'product' }` when `shared` is false. When `shared` is true it returns `{ actorSubjectId: subjectId, tenantId, audience: { roles: ['owner', 'member'], exceptActor: true }, category: 'product' }`. `shared: false` works with preset `inbox`. `shared: true` needs `audiences` and `resolveTenantRecipients`.

Suggested template ids, written by the host and not registered by this package: `file-ready`, `generation-ready`.
