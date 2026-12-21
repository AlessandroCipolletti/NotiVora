# Actions

Feature `actions` issues single-use tokens. The first successful consume wins. The host receives `onAction` once. Free-text replies are not in this step. Slack and Discord posts include URL buttons that open the same action link.

`send` accepts `actions?: { id: string, label: string }[]` only when `actions` is selected. Otherwise it throws `FEATURE_NOT_ENABLED`. For each action and each recipient, NotiVora creates a random 32-byte token, stores the SHA-256 hash, the notification id, the action id, the subject id, and an expiry of 7 days. The raw token appears only in the rendered link `https://<host>/notivora/actions/<token>`. The host base URL is `NOTIVORA_PUBLIC_BASE_URL`. Pass the same value as `publicBaseUrl` on `createNotivora` when the process env is not the source. Honor `httpPrefix` when the handler prefix is not `/notivora`.

Email and in-app bodies append the links. SMS appends the https link unless `replies` is also on, in which case the SMS body says `reply 1` for the first action. Slack and Discord include URL buttons. See [Replies](replies.md). Do not log the raw token.

`NOTIVORA_ACTION_SECRET` is required when the feature is on. Doctor `ok` is false when it is missing. The secret is not placed in the token. Random bytes plus the hash table are enough. Read the secret from the workspace secret, then the install secret, then the environment. Never return the value from config or doctor.

## Consume

`GET` and `POST /notivora/actions/:token` do not use `authenticate`. The token is the capability. Consume resolves `actions` from the notification workspace, then the install, then the environment.

- Missing hash: 404 `ACTION_NOT_FOUND`.
- `expires_at` past: 410 `ACTION_EXPIRED`. `onAction` is not called.
- `consumed_at` set, or another row with the same notification id and action id already consumed: 409 `ACTION_ALREADY_TAKEN`.
- Else set `consumed_at` on this row and on sibling rows with the same notification and action id, then call `onAction({ notificationId, actionId, subjectId })`.
- If `onAction` throws, `consumed_at` stays set so a retry does not double-apply. The host callback must be idempotent.

Preset `inbox` does not mount these routes.

```ts
const notifications = createNotivora({
  databaseUrl: process.env.NOTIVORA_DATABASE_URL ?? '',
  features: ['in-app', 'actions'],
  publicBaseUrl: process.env.NOTIVORA_PUBLIC_BASE_URL,
  onAction: async ({ notificationId, actionId, subjectId }) => {
    // Apply the action once. This callback must be idempotent.
    void notificationId
    void actionId
    void subjectId
  },
})

await notifications.send({
  idempotencyKey: 'invoice-approve:inv_1',
  to: { subjectId: 'user-1' },
  category: 'transactional',
  channels: ['in_app'],
  inline: { body: 'Approve invoice inv_1.' },
  actions: [{ id: 'approve', label: 'Approve' }],
})
```

## Configure

- Feature id: `actions`
- tested: true
- Env keys: `NOTIVORA_ACTION_SECRET`, `NOTIVORA_PUBLIC_BASE_URL`
- Secret field names: `NOTIVORA_ACTION_SECRET`
- Enable with `NOTIVORA_FEATURES`.
- Enable for one workspace with `config.setFeatures`.
- Webhook path: none
- Workspace webhook path: none
- Do not add a second client for this provider.
