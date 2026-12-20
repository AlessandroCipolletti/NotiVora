# Audiences

Feature `audiences` fans one event out to many people in a tenant. It adds no table. The library does not store the member list.

Pass `audience` or `to`, not both. Both throws `AUDIENCE_AND_TO`.

```ts
await notifications.send({
  idempotencyKey,
  actorSubjectId,
  tenantId,
  audience: { roles: ['owner', 'member'], exceptActor: true },
  category: 'product',
  template: 'file-ready',
  data: { fileId },
})
```

`exceptActor` defaults to true. The actor is removed after the recipient list is built.

`audience.subjectIds` is the list. That path does not call `resolveTenantRecipients`. If both `subjectIds` and `roles` are set, `subjectIds` wins.

`audience.roles` calls `resolveTenantRecipients(tenantId)`, which returns `{ subjectId, role, email?, phone? }[]`. Keep rows whose `role` is in the list. NotiVora does not treat a founder as an owner. The host mapper does that before returning the role.

If `roles` is set and the hook is missing, send throws `RECIPIENT_RESOLVER_MISSING` before insert.

Cap: `audiences: { maxRecipients?: number }` on the client, default 100. Count after actor exclusion. Over the cap throws `AUDIENCE_TOO_LARGE` and inserts nothing.

`expectsReply` with a list that still has two people after filtering throws `REPLY_REQUIRES_SINGLE_RECIPIENT`.

Preferences apply per person. One opted-out person does not drop the others.

The idempotency key stays on the notification. Unique deliveries are `(notification_id, subject_id, channel)`. A replay does not add deliveries.

`resolveRecipient(subjectId)` can fill a missing email, phone, or locale. If an audience recipient still has no address for a channel, that delivery is `failed` with `ADDRESS_MISSING` for that person only. The other recipients still proceed.

If actor exclusion leaves nobody, send stores the notification with no deliveries and returns `suppressed`. The idempotency key is consumed.

Do not loop `send` per member.

## Revoke

`revokeUndelivered({ tenantId, subjectId })` is on the client when `audiences` is selected. Otherwise it throws `FEATURE_NOT_ENABLED`.

It sets `queued` deliveries for that tenant and subject to `cancelled`. Unread `in_app` rows for that pair also become `cancelled`, so the default inbox list hides them. Rows already `sent` on email stay `sent`. A read `in_app` row stays `sent`.

## Configure

- Feature id: `audiences`
- tested: true
- Env keys: none
- Secret field names: none
- Enable with `NOTIVORA_FEATURES`.
- Enable for one workspace with `config.setFeatures`.
- Webhook path: none
- Workspace webhook path: none
- Do not add a second client for this provider.
