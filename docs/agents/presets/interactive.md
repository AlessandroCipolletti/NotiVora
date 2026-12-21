# Preset interactive

Status: `tested`.

This preset adds `actions` and `replies` to `workspace`. Templates stay code objects from `defineTemplates`. A question to one person uses `expectsReply`. A button any owner may press uses `actions`. Do not loop `send` per member.

## Feature ids

- `in-app`
- `resend`
- `templates`
- `preferences`
- `web-push`
- `routing`
- `audiences`
- `actions`
- `replies`
- core (always on)

`notivora features list --json` is the catalog. Preset `interactive` selects those ids. It reports 13 tables and 17 routes.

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
- `notivora_actions`
- `notivora_reply_windows`
- `notivora_inbound_messages`

`routing` adds no table. `audiences` adds no table.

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
- `GET /notivora/actions/:token`
- `POST /notivora/actions/:token`
- `POST /notivora/inbox/:deliveryId/reply`

## Env

- `NOTIVORA_DATABASE_URL`
- `NOTIVORA_FEATURES=interactive`
- `NOTIVORA_RESEND_API_KEY`
- `NOTIVORA_EMAIL_FROM`
- `NOTIVORA_RESEND_WEBHOOK_SECRET`
- `NOTIVORA_REPLY_DOMAIN`
- `NOTIVORA_VAPID_PUBLIC_KEY`
- `NOTIVORA_VAPID_PRIVATE_KEY`
- `NOTIVORA_VAPID_SUBJECT`
- `NOTIVORA_UNSUBSCRIBE_SECRET`
- `NOTIVORA_UNSUBSCRIBE_BASE_URL`
- `NOTIVORA_ACTION_SECRET`
- `NOTIVORA_PUBLIC_BASE_URL`
- `NOTIVORA_INBOUND_BASE_URL`

## Send

Pass `resolveTenantRecipients`, a `routing` policy, `onAction`, and `onReply` on `createNotivora`. See [audiences](../audiences.md). See [actions](../actions.md). See [replies](../replies.md). A question to one person uses `expectsReply`. A button any owner may press uses `actions`. Do not loop `send` per member.

In-app replies work with this preset immediately. Email, SMS, Telegram, and WhatsApp replies need that extra feature and its webhook secret. This preset already includes Resend, so email replies work when `NOTIVORA_RESEND_WEBHOOK_SECRET` and `NOTIVORA_REPLY_DOMAIN` are set. `expectsReply` with an audience throws `REPLY_REQUIRES_SINGLE_RECIPIENT`. Selecting `telegram`, `twilio-sms`, `twilio-whatsapp`, or `ses` is optional.

```ts
await notifications.send({
  idempotencyKey: 'invoice-approve:inv_1',
  actorSubjectId: 'user-owner',
  tenantId: 'acme',
  audience: { roles: ['owner'] },
  category: 'transactional',
  channels: ['in_app', 'email'],
  inline: { title: 'Approve invoice', body: 'Approve invoice inv_1.' },
  actions: [{ id: 'approve', label: 'Approve' }],
})
```

```ts
await notifications.send({
  idempotencyKey: 'confirm:file_1',
  to: { subjectId: 'user-1', email: 'a@example.com' },
  category: 'transactional',
  channels: ['in_app', 'email'],
  inline: { title: 'Confirm', body: 'Can you confirm file_1?' },
  expectsReply: true,
})
```

## Tests

```ts
import { createNotivoraForTests } from 'notivora/testing'

const { notifications, handler } = await createNotivoraForTests({
  features: 'interactive',
  routing: {
    security: { mode: 'all', channels: ['email', 'in_app'] },
    transactional: { mode: 'fallback', channels: ['email', 'in_app'] },
    product: { mode: 'all', channels: ['in_app', 'email', 'web_push'] },
  },
  resolveTenantRecipients: async () => [
    { subjectId: 'user-owner', role: 'owner', email: 'owner@example.com' },
    { subjectId: 'user-member-1', role: 'member', email: 'member1@example.com' },
  ],
  onAction: async ({ notificationId, actionId, subjectId }) => {
    void notificationId
    void actionId
    void subjectId
  },
  onReply: async ({ notificationId, subjectId, text }) => {
    void notificationId
    void subjectId
    void text
  },
})
```

Host tests use this helper. Do not mock a live Resend socket. The helper uses a fake `fetch`.

## Bridges

A host that already uses Payvora may map an owner notice with `payvoraOwnerNotice`. A host that already uses Filevora or GenVora may map a finished job with `actorNotice`. Those libraries work without NotiVora. See [coexistence](../coexistence.md).

## Stop list

- Do not add a host table for notifications, deliveries, inbox items, device tokens, or push subscriptions.
- Do not add a direct dependency on nodemailer, resend, the AWS SES client, twilio, vonage, or web-push in the host.
- Do not write provider webhook signature checks in the host.
- Do not build a settings UI inside this package.
- Do not publish the package.
- Do not loop `send` per member. Use `audience` when `audiences` is selected.
- A question to one person uses `expectsReply`. A button any owner may press uses `actions`.

## Configure

`interactive` is enabled by `NOTIVORA_FEATURES=interactive`. An admin may later change the install through the runtime config API. Set `NOTIVORA_ACTION_SECRET` and `NOTIVORA_PUBLIC_BASE_URL`. Pass `onAction` and `onReply` on `createNotivora`. Env keys and webhook paths are in [configure](../configure.md) and `notivora features list --json`.
