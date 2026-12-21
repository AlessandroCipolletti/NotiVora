# Preset product

Status: `tested`.

This preset adds Resend mail, templates, preferences, web push, and routing to the inbox. Templates stay code objects from `defineTemplates`.

## Feature ids

- `in-app`
- `resend`
- `templates`
- `preferences`
- `web-push`
- `routing`
- core (always on)

`notivora features list --json` is the catalog. Preset `product` selects those ids. It reports 10 tables and 14 routes.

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
- `notivora_endpoints`
- `notivora_preferences`

`routing` adds no table.

## Host tables not to create

Do not create these host tables:

- `notifications`
- `deliveries`
- `inbox_items`
- `device_tokens`
- `push_subscriptions`

## Routes

- `GET /notivora/health`
- `GET /notivora/endpoints`
- `POST /notivora/endpoints`
- `DELETE /notivora/endpoints/:id`
- `GET /notivora/inbox`
- `POST /notivora/inbox/:deliveryId/read`
- `POST /notivora/inbox/read-all`
- `POST /notivora/webhooks/resend`
- `PUT /notivora/push-subscriptions`
- `DELETE /notivora/push-subscriptions/:id`
- `GET /notivora/preferences`
- `PUT /notivora/preferences`
- `GET /notivora/unsubscribe/:token`
- `POST /notivora/unsubscribe/:token`

## Env

- `NOTIVORA_DATABASE_URL`
- `NOTIVORA_FEATURES=product`
- `NOTIVORA_RESEND_API_KEY`
- `NOTIVORA_EMAIL_FROM`
- `NOTIVORA_RESEND_WEBHOOK_SECRET`
- `NOTIVORA_REPLY_DOMAIN`
- `NOTIVORA_VAPID_PUBLIC_KEY`
- `NOTIVORA_VAPID_PRIVATE_KEY`
- `NOTIVORA_VAPID_SUBJECT`
- `NOTIVORA_UNSUBSCRIBE_SECRET`
- `NOTIVORA_UNSUBSCRIBE_BASE_URL`

## Send

Pass a `routing` policy on `createNotivora`. See [routing](../routing.md). See [web push](../web-push.md). Store a browser subscription with `PUT /notivora/push-subscriptions` before a `web_push` send. A missing subscription skips that channel with `ADDRESS_MISSING`. Omitted `channels` follow the policy. Without a policy, send throws `NO_ROUTE`.

```ts
await notifications.send({
  idempotencyKey: 'invoice-paid:inv_1',
  to: { subjectId: 'user-1', email: 'a@example.com' },
  category: 'product',
  channels: ['in_app', 'email', 'web_push'],
  inline: { title: 'Invoice paid', body: 'Invoice inv_1 is paid.' },
})
```

## Tests

```ts
import { createNotivoraForTests } from 'notivora/testing'

const { notifications, handler } = await createNotivoraForTests({
  features: 'product',
  routing: {
    security: { mode: 'all', channels: ['email', 'in_app'] },
    transactional: { mode: 'fallback', channels: ['email', 'in_app'] },
    product: { mode: 'all', channels: ['in_app', 'email', 'web_push'] },
  },
})
```

Host tests use this helper. Do not mock a live Resend socket. The helper uses a fake `fetch`.

## Bridges

A host that already uses a sibling library may pass a notice helper from `notivora/types`. Sibling libraries work without NotiVora. See [coexistence](../coexistence.md).

## Stop list

- Do not add a host table for notifications, deliveries, inbox items, device tokens, or push subscriptions.
- Do not add a direct dependency on nodemailer, resend, the AWS SES client, twilio, vonage, or web-push in the host.
- Do not write provider webhook signature checks in the host.
- Do not build a settings UI inside this package.
- Do not publish the package.

## Configure

`product` is enabled by `NOTIVORA_FEATURES=product`. An admin may later change the install through the runtime config API. Env keys and webhook paths are in [configure](../configure.md) and `notivora features list --json`.
