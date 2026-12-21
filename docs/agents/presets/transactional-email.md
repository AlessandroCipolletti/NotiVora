# Preset transactional-email

Status: `tested`.

This preset adds Resend mail, templates, and preferences to the inbox.

## Feature ids

- `in-app`
- `resend`
- `templates`
- `preferences`
- core (always on)

`notivora features list --json` is the catalog. Preset `transactional-email` selects those ids. It reports 9 tables and 9 routes.

## Tables migrate creates

Migrate creates these tables:

- `notivora_schema_migrations`
- `notivora_features`
- `notivora_feature_config`
- `notivora_provider_secrets`
- `notivora_notifications`
- `notivora_deliveries`
- `notivora_suppressions`
- `notivora_provider_events`
- `notivora_preferences`

## Host tables not to create

Do not create these host tables:

- `notifications`
- `deliveries`
- `inbox_items`
- `device_tokens`
- `push_subscriptions`

## Routes

- `GET /notivora/health`
- `GET /notivora/inbox`
- `POST /notivora/inbox/:deliveryId/read`
- `POST /notivora/inbox/read-all`
- `POST /notivora/webhooks/resend`
- `GET /notivora/preferences`
- `PUT /notivora/preferences`
- `GET /notivora/unsubscribe/:token`
- `POST /notivora/unsubscribe/:token`

## Env

- `NOTIVORA_DATABASE_URL`
- `NOTIVORA_FEATURES=transactional-email`
- `NOTIVORA_RESEND_API_KEY`
- `NOTIVORA_EMAIL_FROM`
- `NOTIVORA_RESEND_WEBHOOK_SECRET`
- `NOTIVORA_REPLY_DOMAIN`
- `NOTIVORA_UNSUBSCRIBE_SECRET`
- `NOTIVORA_UNSUBSCRIBE_BASE_URL`

## Send

```ts
await notifications.send({
  idempotencyKey: 'invoice-paid:inv_1',
  to: { subjectId: 'user-1', email: 'a@example.com' },
  category: 'transactional',
  channels: ['email'],
  template: 'invoice-paid',
  data: { invoiceId: 'inv_1' },
})
```

A host that already uses AuthVora assigns `sendMail` with `createAuthvoraSendMail`. See [AuthVora coexistence](../coexistence-authvora.md). AuthVora still issues the token. NotiVora only delivers.

## Tests

```ts
import { createNotivoraForTests } from 'notivora/testing'

const { notifications, handler, capture, resend } = await createNotivoraForTests({
  features: 'transactional-email',
})
```

Host tests use this helper. Do not mock a live Resend socket. The helper uses a fake `fetch`.

## Bridges

A host that already uses AuthVora may assign `sendMail` with `createAuthvoraSendMail`. AuthVora works without NotiVora. See [AuthVora coexistence](../coexistence-authvora.md).

## Stop list

- Do not add a host table for notifications, deliveries, inbox items, device tokens, or push subscriptions.
- Do not add a direct dependency on nodemailer, resend, the AWS SES client, twilio, vonage, or web-push in the host.
- Do not write provider webhook signature checks in the host.
- Do not build a settings UI inside this package.
- Do not publish the package.
- Do not import `authvora` from NotiVora.

## Configure

`transactional-email` is enabled by `NOTIVORA_FEATURES=transactional-email`. An admin may later change the install through the runtime config API. Env keys and webhook paths are in [configure](../configure.md) and `notivora features list --json`.
