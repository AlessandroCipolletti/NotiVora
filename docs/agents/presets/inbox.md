# Preset inbox

Status: `tested`.

This is a complete install. An agent can stop here and ship in-app notifications only.

## Feature ids

- `in-app`
- core (always on)

`notivora features list --json` is the catalog. Preset `inbox` selects `in-app`.

## Tables migrate creates

`notivora features list --json` reports 6 tables for preset `inbox`. Migrate creates the core tables:

- `notivora_schema_migrations`
- `notivora_features`
- `notivora_feature_config`
- `notivora_provider_secrets`
- `notivora_notifications`
- `notivora_deliveries`

`notivora_preferences` is not created.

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

Host tests use this helper. Do not mock `fetch`. The helper uses in-memory SQLite, calls `migrate()`, and needs no network and no env secrets. The handler reads `x-subject-id`.

## Stop list

- Do not add a host table for notifications, deliveries, inbox items, device tokens, or push subscriptions.
- Do not add a direct dependency on nodemailer, resend, the AWS SES client, twilio, vonage, or web-push in the host.
- Do not write provider webhook signature checks in the host.
- Do not build a settings UI inside this package.
- Do not publish the package.
- Do not add an email provider for this preset.

## Configure

`in-app` is enabled by `NOTIVORA_FEATURES=inbox`. An admin may later change a workspace through the runtime config API. This preset page does not require that API.
