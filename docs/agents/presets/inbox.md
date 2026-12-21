# Preset inbox

Status: `tested`.

This is a complete install. An agent can stop here and ship in-app notifications only.

## Feature ids

- `in-app`
- core (always on)

`notivora features list --json` is the catalog. Preset `inbox` selects those ids. It reports 6 tables and 4 routes.

## Tables migrate creates

Migrate creates these tables:

- `notivora_schema_migrations`
- `notivora_features`
- `notivora_feature_config`
- `notivora_provider_secrets`
- `notivora_notifications`
- `notivora_deliveries`

`notivora_preferences` is not created.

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

Health does not require authenticate. Inbox routes use the host `authenticate` callback.

## Env

- `NOTIVORA_DATABASE_URL`
- `NOTIVORA_FEATURES=inbox`

## Send

```ts
await notifications.send({
  idempotencyKey: 'invoice-paid:inv_1',
  to: { subjectId: 'user-1' },
  category: 'product',
  channels: ['in_app'],
  inline: { title: 'Invoice paid', body: 'Thanks' },
})
```

An `in_app` delivery is `sent` immediately unless `sendAt` is in the future. The inbox lists only `sent` rows. `read_at` stays null until the subject marks it read.

## Tests

```ts
import { createNotivoraForTests } from 'notivora/testing'

const { notifications, handler, capture } = await createNotivoraForTests({ features: 'inbox' })
```

Host tests use this helper. The helper already covers `fetch`. It uses in-memory SQLite, calls `migrate()`, and needs no network and no env secrets. The handler reads `x-subject-id`.

## Host helpers

A host may call `send` from its own code.

## Host boundary

- NotiVora already stores notifications, deliveries, inbox items, device tokens, and push subscriptions. The host may add its own tables, routes, and UI.
- Notification delivery and provider webhook signatures go through NotiVora. The host may still depend on a provider SDK for work outside that delivery.
- The host may build a settings page, inbox UI, and its own routes. NotiVora does not ship those.
- Preset `inbox` is in-app only. Choose another preset to add email.

## Configure

`inbox` is enabled by `NOTIVORA_FEATURES=inbox`. An admin may later change the install through the runtime config API. Env keys and webhook paths are in [configure](../configure.md) and `notivora features list --json`.
