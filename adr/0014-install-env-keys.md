# ADR 0014: Install-wide env keys and host-owned event toggles

## Status

Accepted. Date: 2026-12-21.

## Context

ADR 0013 described a platform catalog, per-workspace provider selection, and workspace-owned provider accounts. The parent project needs a simpler model: one environment API key per provider, and host-owned event toggles.

## Decision

1. Each parent project sets at most one key set per provider in the environment. The library never ships those values.
2. Credential resolution is the install stored secret, then the environment. A workspace does not store a provider API key.
3. Feature and provider selection is install-wide. One email provider and one SMS provider apply to the whole install.
4. Workspace webhook paths may keep the tenant id for delivery correlation. Both the install path and the workspace path verify with the install secret, then the environment.
5. The host owns event ids and each workspace's on or off choice. The host calls `send` only when that workspace has the event enabled. NotiVora has no event table.
6. `send` still accepts `tenantId` so inbox, audiences, and Slack or Discord destinations stay inside that workspace.
7. A personal install may omit `tenantId`. Slack and Discord destination webhooks may be stored at install scope when there is no tenant.
8. ADR 0013 remains the earlier accepted record. This decision supersedes its catalog, workspace secret, and constant-tenant Slack rules.

## Consequences

- Workspace admins never set a provider API key.
- Doctor reports whether each selected provider is configured from the environment or the install secret, and never prints a key.
- A workspace inbox callback sees only that tenant's rows.
- Per-event channel choice stays in the host. Constructor `routing` may stay as an install-wide default when the host omits `channels`.
