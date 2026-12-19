# Preset product

Status: `untested`.

This preset adds Resend mail, templates, preferences, web push, and routing to the inbox. Channel `web-push` is tested. This preset is not tested. Do not send production mail with this preset until this page says `tested`.

## Feature ids

- `in-app`
- `resend`
- `templates`
- `preferences`
- `web-push`
- `routing`
- core (always on)

`notivora features list --json` is the catalog. Preset `product` selects those ids.

## Tables migrate creates

Migrate creates the inbox core tables plus:

- `notivora_preferences`
- `notivora_suppressions`
- `notivora_provider_events`
- `notivora_endpoints`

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
- `GET /notivora/inbox`
- `POST /notivora/inbox/:deliveryId/read`
- `POST /notivora/inbox/read-all`
- `GET /notivora/preferences`
- `PUT /notivora/preferences`
- `GET /notivora/unsubscribe/:token`
- `POST /notivora/unsubscribe/:token`
- `POST /notivora/webhooks/resend`
- `GET /notivora/endpoints`
- `POST /notivora/endpoints`
- `DELETE /notivora/endpoints/:id`
- `PUT /notivora/push-subscriptions`
- `DELETE /notivora/push-subscriptions/:id`

## Env

- `NOTIVORA_DATABASE_URL`
- `NOTIVORA_FEATURES=product`
- `NOTIVORA_RESEND_API_KEY`
- `NOTIVORA_EMAIL_FROM`
- `NOTIVORA_RESEND_WEBHOOK_SECRET`
- `NOTIVORA_UNSUBSCRIBE_SECRET`
- `NOTIVORA_UNSUBSCRIBE_BASE_URL`
- `NOTIVORA_VAPID_PUBLIC_KEY`
- `NOTIVORA_VAPID_PRIVATE_KEY`
- `NOTIVORA_VAPID_SUBJECT`

## Send

Pass a `routing` policy on `createNotivora`. See [routing](../routing.md). See [web push](../web-push.md).

## Tests

```ts
import { createNotivoraForTests } from 'notivora/testing'

const { notifications } = await createNotivoraForTests({
  features: 'product',
})
```

Host tests use this helper. Do not mock a live Resend socket. The helper uses a fake `fetch`.

## Stop list

- Do not add a host table for notifications, deliveries, inbox items, device tokens, or push subscriptions.
- Do not add a direct dependency on nodemailer, resend, the AWS SES client, twilio, vonage, or web-push in the host.
- Do not write provider webhook signature checks in the host.
- Do not build a settings UI inside this package.
- Do not publish the package.

## Configure

`product` is enabled by `NOTIVORA_FEATURES=product`. An admin may later change a workspace through the runtime config API. This preset stays untested.
