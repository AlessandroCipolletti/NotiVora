# Payvora coexistence

Payvora is money. NotiVora is delivery. NotiVora does not import `payvora` and does not read Payvora events. The host calls `send` from the Payvora handler it already has. Payvora does not depend on NotiVora.

The same database URL is allowed. Table prefixes differ. Env prefixes differ. HTTP mounts differ.

Subject id is the host user id. Tenant id is the host tenant id. Payvora `accountId` is that tenant id when the host chooses that mapping.

```ts
import { payvoraOwnerNotice } from 'notivora/types'

await notifications.send({
  ...payvoraOwnerNotice(accountId),
  idempotencyKey: `payvora:invoice-paid:${invoiceId}`,
  template: 'invoice-paid',
  data: { invoiceId },
})
```

`payvoraOwnerNotice(accountId)` returns `{ tenantId: accountId, audience: { roles: ['owner'], exceptActor: true }, category: 'transactional' }`. It does not call `send`. The host adds `idempotencyKey` and `template`. `audiences` must be selected, and `resolveTenantRecipients` must be set. Pass `actorSubjectId` when the person who started the payment should be skipped. `resolveTenantRecipients` must return `owner` for a founder if that person should receive owner mail. NotiVora does not map founder to owner.

Suggested template ids, written by the host and not registered by this package: `invoice-paid`, `payment-failed`, `trial-ending`.

A host that wants one specific user, not every owner, does not use `payvoraOwnerNotice`. They pass `to`. Billing mail to the person who started a trial stays a single recipient.
