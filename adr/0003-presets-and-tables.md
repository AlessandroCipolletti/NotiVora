# ADR 0003: Presets and tables

## Status

Accepted. Date: 2026-12-19.

## Context

If tables, routes, env keys, and webhook paths are listed in more than one place, agents and migrate will drift. A host must be able to install only the features it selected.

## Decision

1. The registry is the only list of tables, routes, env keys, and webhook paths.
2. `init` without a preset or a feature list throws `FEATURES_NOT_CONFIGURED`.
3. The first migrate creates core plus the selected features.
4. `features enable --plan` lists changes and does not write. `--apply` migrates the new tables only.
5. `features disable --plan` does not drop tables. There is no drop command.
6. `all` exists and is not the suggested install.
7. Shared columns `tenant_id` and `actor_subject_id` are on `notivora_notifications` from the first core migrate.
8. A shared table named by several features is created once, when the first of those features is migrated.

## Consequences

- Enabling a later feature does not `ALTER` the hot notification table for those shared columns.
- Disable never drops a shared table.
- Later steps implement the registry. They do not reopen this decision.
