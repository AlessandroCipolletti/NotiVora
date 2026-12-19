# ADR 0007: Actions and replies

## Status

Accepted. Date: 2026-12-19.

## Context

A host may need a one-click action or a free-text reply tied to one notification. Interpreting that reply, or storing audio bytes, would pull product logic into the delivery library.

## Decision

1. `actions` is a signed single-use token.
2. `replies` is free text or audio correlated to one notification.
3. Correlation order is provider thread, reply address, latest open window, ambiguous, in-app.
4. Ambiguous replies are stored and handed to the host. They are not applied as actions.
5. Audio bytes are not stored. `media.fetch()` returns them to the host.

## Consequences

- NotiVora does not parse what a reply means and does not call GenVora.
- Action tokens are stored as SHA-256. See [ADR 0009](0009-threats.md).
