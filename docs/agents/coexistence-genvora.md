# GenVora coexistence

GenVora is generation. NotiVora is delivery. NotiVora does not import `genvora` and does not subscribe to GenVora events. The host calls `send` from the GenVora job result handler it already has. GenVora does not depend on NotiVora.

The same database URL is allowed. Table prefixes differ. Env prefixes differ. HTTP mounts differ.

Subject id is the host user id. Tenant id is the host tenant id.

```ts
import { actorNotice } from 'notivora/types'

await notifications.send({
  ...actorNotice({ subjectId, tenantId, shared }),
  idempotencyKey: `genvora:generation-ready:${jobId}`,
  template: 'generation-ready',
  data: { jobId },
})
```

`actorNotice({ subjectId, tenantId, shared })` returns `{ to: { subjectId }, tenantId, category: 'product' }` when `shared` is false. When `shared` is true it returns `{ actorSubjectId: subjectId, tenantId, audience: { roles: ['owner', 'member'], exceptActor: true }, category: 'product' }`. `shared: false` works with preset `inbox`. `shared: true` needs `audiences` and `resolveTenantRecipients`.

Suggested template id, written by the host and not registered by this package: `generation-ready`.
