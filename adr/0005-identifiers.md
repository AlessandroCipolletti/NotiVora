# ADR 0005: Identifiers

## Status

Accepted. Date: 2026-12-19.

## Context

NotiVora must address people and workspaces without copying the host's user or membership tables.

## Decision

1. `subjectId` and `tenantId` are host strings.
2. NotiVora does not copy users or memberships.
3. When the host uses AuthVora, `subjectId` is the user id and `tenantId` is the tenant id.
4. Payvora's `accountId` is that same tenant id when the host wires them that way.
5. The host passes addresses on `send`, except push subscriptions, Telegram chat ids, and Slack or Discord webhook URLs.
6. Those stored addresses become endpoints after those features exist.

## Consequences

- NotiVora never reads `authvora_*`, `payvora_*`, `filevora_*`, or `genvora_*` tables.
- The browser body cannot choose `subjectId`. See [ADR 0009](0009-threats.md).
