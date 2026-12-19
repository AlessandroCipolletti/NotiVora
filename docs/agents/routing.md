# Routing

Feature `routing` picks channels when `send` omits `channels`. It adds no table. Selecting `routing` without any channel feature throws `FEATURE_DEPENDENCY_MISSING`.

Pass the policy on `createNotivora`:

```ts
routing: {
  security: { mode: 'all', channels: ['email', 'in_app'] },
  transactional: { mode: 'fallback', channels: ['email', 'in_app'] },
  product: { mode: 'all', channels: ['in_app', 'email'] },
  byTemplate: { 'invoice-paid': { mode: 'fallback', channels: ['email'] } },
}
```

Wire names are `email`, `in_app`, `sms`, `whatsapp`, `web_push`, `telegram`, `slack`, and `discord`. `email` means whichever single email feature is selected.

Resolution:

- If `send.channels` is set, use it and ignore the policy.
- Else if `byTemplate[template]` exists, use it.
- Else use the category policy.
- Else `NO_ROUTE`.

An empty `channels` list throws `NO_ROUTE`.

`mode: 'all'` attempts every channel that is selected and not opted out.

`mode: 'fallback'` walks the list. Stop when one delivery reaches `sent`. Leave the rest uncreated. A retryable failure does not count as accepted. Continue to the next channel. If email cannot be sent because the provider is not configured or the template is invalid, and a later channel remains, skip email and continue. If every channel fails retryably, the first stays `queued` for dispatch and the later ones are not created yet. Fallback continuation on later dispatch is not required in this step. The first attempt walks the list once.

A channel whose feature is off is skipped. If that removes every channel, `NO_ROUTE`.

When `routing` is not selected, omitted channels still default to `in_app` when that feature is on.

## Configure

`routing` is enabled by `NOTIVORA_FEATURES` that includes `routing`. The policy itself is constructor config, not an environment variable.
