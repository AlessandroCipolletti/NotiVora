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

## Delivery tables NotiVora already stores

NotiVora already stores these delivery tables. Other host tables are fine:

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

A host identity flow may assign `sendMail` with `createIdentitySendMail`. See [identity mail](../identity-mail.md). The host still issues the token. NotiVora only delivers.

## Tests

```ts
import { createNotivoraForTests } from 'notivora/testing'

const { notifications, handler, capture, resend } = await createNotivoraForTests({
  features: 'transactional-email',
})
```

Host tests use this helper. The helper uses a fake `fetch`.

## Host helpers

A host identity flow may assign `sendMail` with `createIdentitySendMail`. See [identity mail](../identity-mail.md).

## Host boundary

- NotiVora already stores notifications, deliveries, inbox items, device tokens, and push subscriptions. The host may add its own tables, routes, and UI.
- Notification delivery and provider webhook signatures go through NotiVora. The host may still depend on a provider SDK for work outside that delivery.
- The host may build a settings page, inbox UI, and its own routes. NotiVora does not ship those.
- Notification mail for this preset goes through NotiVora. The host may still send other mail outside that path.

## Configure

`transactional-email` is enabled by `NOTIVORA_FEATURES=transactional-email`. An admin may later change the install through the runtime config API. Env keys and webhook paths are in [configure](../configure.md) and `notivora features list --json`.
