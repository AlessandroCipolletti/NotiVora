# Preset all

Status: `untested`.

Preset `all` is present and not tested. It is not the suggested install. At most one email provider and at most one SMS provider for the install. This preset selects Resend and Twilio SMS, and it leaves SMTP, SES, Brevo, and Vonage SMS unselected.

## Feature ids

- `in-app`
- `resend`
- `twilio-sms`
- `twilio-whatsapp`
- `web-push`
- `telegram`
- `slack`
- `discord`
- `templates`
- `preferences`
- `routing`
- `audiences`
- `actions`
- `replies`
- core (always on)

`notivora features list --json` is the catalog. Preset `all` selects those ids. It reports 14 tables and 22 routes.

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
- `notivora_link_tokens`
- `notivora_preferences`
- `notivora_actions`
- `notivora_reply_windows`
- `notivora_inbound_messages`

`routing` adds no table. `audiences` adds no table.

## Delivery tables NotiVora already stores

NotiVora already stores these delivery tables. Other host tables are fine:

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
- `POST /notivora/webhooks/twilio`
- `PUT /notivora/push-subscriptions`
- `DELETE /notivora/push-subscriptions/:id`
- `POST /notivora/webhooks/telegram`
- `POST /notivora/links/telegram`
- `POST /notivora/webhooks/slack`
- `POST /notivora/webhooks/discord`
- `GET /notivora/preferences`
- `PUT /notivora/preferences`
- `GET /notivora/unsubscribe/:token`
- `POST /notivora/unsubscribe/:token`
- `GET /notivora/actions/:token`
- `POST /notivora/actions/:token`
- `POST /notivora/inbox/:deliveryId/reply`

## Env

- `NOTIVORA_DATABASE_URL`
- `NOTIVORA_FEATURES=all`
- `NOTIVORA_RESEND_API_KEY`
- `NOTIVORA_EMAIL_FROM`
- `NOTIVORA_RESEND_WEBHOOK_SECRET`
- `NOTIVORA_REPLY_DOMAIN`
- `NOTIVORA_TWILIO_ACCOUNT_SID`
- `NOTIVORA_TWILIO_AUTH_TOKEN`
- `NOTIVORA_TWILIO_SMS_FROM`
- `NOTIVORA_TWILIO_WHATSAPP_FROM`
- `NOTIVORA_VAPID_PUBLIC_KEY`
- `NOTIVORA_VAPID_PRIVATE_KEY`
- `NOTIVORA_VAPID_SUBJECT`
- `NOTIVORA_TELEGRAM_BOT_TOKEN`
- `NOTIVORA_TELEGRAM_WEBHOOK_SECRET`
- `NOTIVORA_TELEGRAM_BOT_USERNAME`
- `NOTIVORA_SLACK_SIGNING_SECRET`
- `NOTIVORA_DISCORD_PUBLIC_KEY`
- `NOTIVORA_UNSUBSCRIBE_SECRET`
- `NOTIVORA_UNSUBSCRIBE_BASE_URL`
- `NOTIVORA_ACTION_SECRET`
- `NOTIVORA_PUBLIC_BASE_URL`
- `NOTIVORA_INBOUND_BASE_URL`

## Send

Pass a `routing` policy, `resolveTenantRecipients`, `onAction`, and `onReply` on `createNotivora`. This page is not a tested install.

```ts
await notifications.send({
  idempotencyKey: 'invoice-paid:inv_1',
  to: { subjectId: 'user-1', email: 'a@example.com' },
  category: 'product',
  channels: ['in_app', 'email'],
  inline: { title: 'Invoice paid', body: 'Invoice inv_1 is paid.' },
})
```

## Tests

```ts
import { createNotivoraForTests } from 'notivora/testing'

const { notifications, handler } = await createNotivoraForTests({
  features: 'all',
})
```

Host tests use this helper. Preset `all` is present and not tested.

## Host helpers

A host may pass a notice helper from `notivora/types`. See [host notices](../host-notices.md).

## Host boundary

- NotiVora already stores notifications, deliveries, inbox items, device tokens, and push subscriptions. The host may add its own tables, routes, and UI.
- Notification delivery and provider webhook signatures go through NotiVora. The host may still depend on a provider SDK for work outside that delivery.
- The host may build a settings page, inbox UI, and its own routes. NotiVora does not ship those.

## Configure

`all` is enabled by `NOTIVORA_FEATURES=all`. An admin may later change the install through the runtime config API. Env keys and webhook paths are in [configure](../configure.md) and `notivora features list --json`.
