# Web Push

Feature `web-push` stores a browser push subscription and sends with VAPID. There is no vendor account. This package does not ship a permission page, a service worker, or a UI component. APNs and FCM are out of scope. Web Push has no text reply.

The host page calls `Notification.requestPermission`, then `registration.pushManager.subscribe`, and PUTs the browser `PushSubscription` JSON. NotiVora does not ship that page.

`PUT /notivora/push-subscriptions` is authenticated. The body is `{ endpoint, keys: { p256dh, auth } }`. The body cannot choose `subjectId`. The stored row uses scope `subject`, channel `web_push`, the endpoint as `address`, and the keys in `metadata_json`. One unrevoked row is kept per subject. A second PUT revokes the previous row and inserts a new one.

`DELETE /notivora/push-subscriptions/:id` sets `revoked_at` when the row belongs to the callback subject. Another subject's id is 404.

`GET /notivora/endpoints` omits the endpoint URL and the keys. See [connections](connections.md).

Channel `web_push` uses the unrevoked subscription. No row skips that channel with `ADDRESS_MISSING` and continues other channels. The push payload is `{ title, body }`. HTTP 2xx marks the delivery `sent`. HTTP 4xx marks `failed`. HTTP 5xx or a thrown fetch retries with the dispatch backoff. HTTP 404 or 410 revokes that subscription, and a later send skips with `ADDRESS_MISSING`. Tests replace the HTTP send with a fake that records the endpoint host only. They never open a socket to a push service. The maintainer live suite is separate. It stores a maintainer subscription through `pushSubscriptions.put`, sends `{ title, body }` with in-tree VAPID on the Web Push fake and on the live push service, and asserts delivery `sent` on HTTP 2xx. The suite refuses an endpoint host that is not `fcm.googleapis.com`, `android.googleapis.com`, `*.push.services.mozilla.com`, `*.push.apple.com`, or `*.notify.windows.com`. If the push service returns 404 or 410, the suite skips with `subscription expired`. List JSON, doctor JSON, reports, and logs omit the VAPID private key, the subscription auth secret, and the endpoint. `providerLive` stays `skipped` until a real run exists.

Read `NOTIVORA_VAPID_PUBLIC_KEY`, `NOTIVORA_VAPID_PRIVATE_KEY`, and `NOTIVORA_VAPID_SUBJECT` from the install secret, then the environment. `NOTIVORA_VAPID_SUBJECT` is a `mailto:`. Doctor `vapidConfigured` is true when all three are set. Never print the private key. Never return a VAPID value from config or doctor. A missing credential fails with `PROVIDER_NOT_CONFIGURED`.

Preset `inbox` does not require VAPID keys and does not mount the push-subscription routes.

```ts
await notifications.pushSubscriptions.put({
  subjectId: 'user-1',
  subscription: {
    endpoint: 'https://push.example/subscription',
    keys: { p256dh: '…', auth: '…' },
  },
})

await notifications.send({
  idempotencyKey: 'invoice-paid:inv_1',
  to: { subjectId: 'user-1' },
  category: 'transactional',
  channels: ['web_push'],
  inline: { title: 'Invoice', body: 'Invoice inv_1 is paid.' },
})
```

The same functions are on the handler. A host that only mounts the handler does not reimplement these routes.

## Configure

- Feature id: `web-push`
- tested: true
- Env keys: `NOTIVORA_VAPID_PUBLIC_KEY`, `NOTIVORA_VAPID_PRIVATE_KEY`, `NOTIVORA_VAPID_SUBJECT`
- Secret field names: `NOTIVORA_VAPID_PUBLIC_KEY`, `NOTIVORA_VAPID_PRIVATE_KEY`, `NOTIVORA_VAPID_SUBJECT`
- Enable with `NOTIVORA_FEATURES`.
- Enable for the install with `config.setFeatures`.
- Webhook path: none
- Workspace webhook path: none
- Do not add a second client for this provider.
