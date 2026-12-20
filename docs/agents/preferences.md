# Preferences

A person can opt out of `transactional` and `product` per channel. `security` stays on. Send skips opted-out pairs and still stores the notification so the idempotency key is consumed.

Selecting `preferences` creates `notivora_preferences`. `tenant_id` `''` is the default for every workspace. A tenant row overrides that default for that workspace only.

```ts
await fetch('http://localhost:3000/notivora/preferences', {
  method: 'PUT',
  headers: { 'content-type': 'application/json', cookie: sessionCookie },
  body: JSON.stringify({ category: 'product', channel: 'email', state: 'opted_out' }),
})
```

- `GET /notivora/preferences` and `PUT /notivora/preferences` use the authenticate callback. The body cannot set `subjectId`.
- `PUT` body is `{ category, channel, state, tenantScoped?: boolean }`. `state` is `opted_in` or `opted_out`. `tenantScoped: true` writes the callback tenant.
- `GET` and `POST /notivora/unsubscribe/:token` do not use the session. Mail clients that open the List-Unsubscribe URL use GET. One-click clients use POST. The token is an HMAC of subject, category, and channel, signed with `NOTIVORA_UNSUBSCRIBE_SECRET`. A valid token writes `opted_out` at tenant `''`.
- `NOTIVORA_UNSUBSCRIBE_BASE_URL` is the origin used in `List-Unsubscribe`. Pass `httpPrefix` on `createNotivora` when the handler prefix is not `/notivora`. Transactional and product email set `List-Unsubscribe` and `List-Unsubscribe-Post`. Security email does not. A tenant row overrides the default `''` row for that workspace.

- `PREFERENCE_LOCKED`: category `security` cannot be opted out.
- `UNSUBSCRIBE_INVALID`: the unsubscribe token is missing, expired, or has a bad signature.

There is no `marketing` category.

## Configure

- Feature id: `preferences`
- tested: true
- Env keys: `NOTIVORA_UNSUBSCRIBE_SECRET`, `NOTIVORA_UNSUBSCRIBE_BASE_URL`
- Secret field names: none
- Enable with `NOTIVORA_FEATURES`.
- Enable for one workspace with `config.setFeatures`.
- Webhook path: none
- Workspace webhook path: none
- Do not add a second client for this provider.
