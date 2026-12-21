# ADR 0019: Standalone host hooks

## Status

Accepted. Date: 2026-12-21.

## Context

NotiVora is a delivery library. The host already owns users, tenants, events, and message content. Helpers that exist only to name another library make a standalone install look closed, even when the package imports nothing else.

## Decision

1. `subjectId` and `tenantId` are host strings. The host maps its own user id and tenant id.
2. Host hooks stay pure. They shape `send` input or call `revokeUndelivered`. They do not import another package and they do not send by themselves, except the identity-mail adapter which calls `send`.
3. `createIdentitySendMail` maps a host mail callback `{ type, to, locale, data }` onto `send`. The host may supply `actionPathFor` and `subjectIdFor`.
4. `toRecipient` maps `{ id, email?, phone? }` onto a send recipient.
5. `ownerNotice(tenantId)` returns an owner audience payload. `actorNotice` returns a single recipient or a shared tenant audience. `bindMemberRemoved` returns a callback that revokes undelivered work for one member.
6. `inspect` suggests `inbox` and does not infer a preset from another package name. `init` writes only NotiVora host wiring.
7. This ADR replaces the identifier and bridge language in ADR 0002, ADR 0005, and ADR 0011 for current behavior. Those earlier ADRs stay accepted as the historical record.

## Consequences

- A host can install NotiVora alone and call `send` with its own ids.
- Optional helpers remain available for identity mail, owner fan-out, actor notices, and member removal.
- Agent docs describe those helpers without naming another library.
