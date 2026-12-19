# ADR 0002: Scope

## Status

Accepted. Date: 2026-12-19.

## Context

A notification library that also owns users, billing, files, generation, or live UI streams would duplicate the host and the sibling SDKs. NotiVora must stay a delivery library.

## Decision

1. NotiVora delivers a message the host has already decided to send.
2. The host keeps users, tenancy, billing, files, generation, tokens, rate limits, live websocket or SSE streams, tab badges, sounds, and any webhook product the host's own customers configure.
3. NotiVora does not subscribe to a sibling bus.
4. NotiVora does not import AuthVora, Payvora, Filevora, or GenVora.
5. There is no NotiVora account.
6. `hostedControlPlane` stays `unsupported`.

## Consequences

- Sibling glue is a pure bridge the host passes through. See [ADR 0011](0011-agent-surface.md).
- Progress ticks, open-page badges, and sounds stay on the host stream.
- A host that has not adopted AuthVora calls `send` directly.
