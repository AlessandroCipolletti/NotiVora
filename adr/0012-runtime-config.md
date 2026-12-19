# ADR 0012: Runtime config

## Status

Accepted. Date: 2026-12-19.

## Context

A host may need an admin to change features or provider credentials while the process runs, including per workspace. NotiVora must not become a settings UI or an identity system.

## Decision

1. Environment variables set the install default for features and provider credentials.
2. An admin may override features, the one email provider, the one SMS provider, and those credentials at runtime, per workspace.
3. A workspace with no override inherits the install default.
4. NotiVora does not decide who is an admin. The host authenticate callback returns `configureScope`.
5. Secrets are stored encrypted, never returned, and never logged.
6. Disable does not drop tables.
7. NotiVora ships no settings UI.

## Consequences

- The host calls the config API or the matching `/notivora/config` routes.
- A member without configure scope cannot change features or secrets.
- Later steps store runtime features and encrypted secrets. They do not reopen this decision.
