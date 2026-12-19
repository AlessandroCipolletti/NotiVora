# AuthVora coexistence

AuthVora still issues the token. NotiVora only delivers. The host assigns `sendMail`. NotiVora does not import `authvora`.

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

`toNotivoraRecipient({ id, email, phone })` returns `{ subjectId: id, email, phone }`. `resolveRecipient` and `resolveTenantRecipients` stay host hooks.
