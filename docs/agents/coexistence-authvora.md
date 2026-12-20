# AuthVora coexistence

AuthVora still issues the token. NotiVora only delivers. The host assigns `sendMail`. NotiVora does not import `authvora`. AuthVora does not depend on NotiVora.

```ts
import { createNotivora, createAuthvoraSendMail } from 'notivora/server'

export const notivora = createNotivora({
  databaseUrl: process.env.NOTIVORA_DATABASE_URL ?? '',
  features: 'transactional-email',
})

export const sendMail = createAuthvoraSendMail({
  notifications: notivora,
  publicBaseUrl: process.env.PUBLIC_BASE_URL ?? '',
  appName: process.env.APP_NAME ?? 'App',
})
```

Pass `sendMail` to AuthVora. A host with real user ids can pass `subjectIdFor`. When that option is omitted, the subject id is the email address.

The built-in templates are inline email copy. Use `resend` or `smtp`. `brevo` rejects inline copy with `TEMPLATE_DATA_INVALID`.

## Mail types

| Type | Category | Action URL |
|------|----------|------------|
| `email_verification` | `security` | `/verify-email?token=` |
| `email_verified` | `security` | none |
| `email_change` | `security` | `/confirm-email-change?token=` |
| `email_change_notice` | `security` | none |
| `password_reset` | `security` | `/reset-password?token=` |
| `email_otp` | `security` | none |
| `tenant_invite` | `transactional` | `/invites/<token>` |

Security mail has no `List-Unsubscribe` header. The idempotency key is `authvora:<type>:<sha256>`. A replay of the same token does not send a second email.

`toNotivoraRecipient({ id, email, phone })` returns `{ subjectId: id, email, phone }`. `resolveRecipient` and `resolveTenantRecipients` stay host hooks. NotiVora does not open AuthVora storage and does not import `authvora`.

```ts
import { createNotivora, bindAuthvoraMemberRemoved, toNotivoraRecipient } from 'notivora/server'

// Host AuthVora client and a tenant access token. NotiVora does not import authvora.
const auth = hostAuth
const accessToken = hostAccessToken

export const notivora = createNotivora({
  databaseUrl: process.env.NOTIVORA_DATABASE_URL ?? '',
  features: ['in-app', 'resend', 'templates', 'preferences', 'audiences'],
  async resolveRecipient(subjectId) {
    const user = await auth.users.get(subjectId)
    return user ? toNotivoraRecipient({ id: user.id, email: user.email }) : null
  },
  async resolveTenantRecipients(tenantId) {
    const response = await fetch(`${process.env.AUTHVORA_BASE_URL}/v1/tenants/${tenantId}/members`, {
      headers: { authorization: `Bearer ${accessToken}` },
    })
    const body = (await response.json()) as {
      members: Array<{ userId: string; role: string; email: string }>
    }
    return body.members.map((member) => ({
      subjectId: member.userId,
      role: member.role === 'founder' ? 'owner' : member.role,
      email: member.email,
    }))
  },
})

export const onMemberRemoved = bindAuthvoraMemberRemoved(notivora)
```

`auth.users.get` is the host user get. `GET /v1/tenants/:id/members` is the tenant member list. AuthVora already returns `owner` for the founder on that list. If the host reads a raw membership row, map founder to `owner`. NotiVora does not map founder to owner.

`bindAuthvoraMemberRemoved(notifications)` returns the `onMemberRemoved` body. It calls `revokeUndelivered({ tenantId, subjectId: userId })`. Queued work is cancelled. Mail already `sent` stays sent. `audiences` must be selected, otherwise revoke throws `FEATURE_NOT_ENABLED`. Preset `transactional-email` does not include `audiences`.
