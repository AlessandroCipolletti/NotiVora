# Identity mail

`createIdentitySendMail` maps a host mail callback onto `send`. The host owns tokens and action pages. NotiVora only delivers.

The callback shape is `{ type, to, locale, data }`. Any identity library can map onto that shape.

```ts
import { createNotivora, createIdentitySendMail } from 'notivora/server'

export const notivora = createNotivora({
  databaseUrl: process.env.NOTIVORA_DATABASE_URL ?? '',
  features: 'transactional-email',
})

export const sendMail = createIdentitySendMail({
  notifications: notivora,
  publicBaseUrl: process.env.PUBLIC_BASE_URL ?? '',
  appName: process.env.APP_NAME ?? 'App',
})
```

Pass `sendMail` to the host identity flow. `notivora init` does not write this adapter. The host adds `createIdentitySendMail` if it wants it. A host with real user ids can pass `subjectIdFor`. When that option is omitted, the subject id is the email address. The host may also pass `actionPathFor(type, token)` when the default paths do not match the app.

The built-in templates are inline email copy. Use `resend`, `smtp`, or `ses`. `brevo` rejects inline copy with `TEMPLATE_DATA_INVALID`.

## Mail types

| Type | Category | Default action path |
|------|----------|---------------------|
| `email_verification` | `security` | `/verify-email?token=` |
| `email_verified` | `security` | none |
| `email_change` | `security` | `/confirm-email-change?token=` |
| `email_change_notice` | `security` | none |
| `password_reset` | `security` | `/reset-password?token=` |
| `email_otp` | `security` | none |
| `tenant_invite` | `transactional` | `/invites/<token>` |

Security mail has no `List-Unsubscribe` header. The idempotency key is `identity:<type>:<sha256>`. A replay of the same token does not send a second email.

`toRecipient({ id, email, phone })` returns `{ subjectId: id, email, phone }`. `resolveRecipient` and `resolveTenantRecipients` stay host hooks.
