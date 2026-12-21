# Preset workspace

Status: `tested`.

This preset adds `audiences` to `product`. Templates stay code objects from `defineTemplates`.

## Feature ids

- `in-app`
- `resend`
- `templates`
- `preferences`
- `web-push`
- `routing`
- `audiences`
- core (always on)

`notivora features list --json` is the catalog. Preset `workspace` selects those ids. It reports 10 tables and 14 routes.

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

## Env

- `NOTIVORA_DATABASE_URL`
- `NOTIVORA_FEATURES=workspace`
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

Pass `resolveTenantRecipients` and a `routing` policy on `createNotivora`. See [audiences](../audiences.md). See [routing](../routing.md). Store a browser subscription with `PUT /notivora/push-subscriptions` before a `web_push` send. A missing subscription skips that channel with `ADDRESS_MISSING`.

```ts
await notifications.send({
  idempotencyKey: 'file-ready:file_1',
  actorSubjectId: 'user-owner',
  tenantId: 'acme',
  audience: { roles: ['owner', 'member'], exceptActor: true },
  category: 'product',
  channels: ['in_app', 'email', 'web_push'],
  inline: { title: 'File ready', body: 'file_1 is ready.' },
})
```

## Tests

```ts
import { createNotivoraForTests } from 'notivora/testing'

const { notifications, handler } = await createNotivoraForTests({
  features: 'workspace',
  routing: {
    security: { mode: 'all', channels: ['email', 'in_app'] },
    transactional: { mode: 'fallback', channels: ['email', 'in_app'] },
    product: { mode: 'all', channels: ['in_app', 'email', 'web_push'] },
  },
  resolveTenantRecipients: async () => [
    { subjectId: 'user-owner', role: 'owner', email: 'owner@example.com' },
    { subjectId: 'user-member-1', role: 'member', email: 'member1@example.com' },
  ],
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

## Configure

`workspace` is enabled by `NOTIVORA_FEATURES=workspace`. An admin may later change the install through the runtime config API. Env keys and webhook paths are in [configure](../configure.md) and `notivora features list --json`.
