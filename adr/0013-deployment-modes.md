# ADR 0013: Deployment modes

## Status

Accepted. Date: 2026-12-21.

## Context

A host may embed NotiVora in a personal project with one admin, or in a platform where each workspace has its own admin. The library must support both without owning users, events, or a settings UI.

## Decision

1. A personal install may omit `tenantId`. Sends go to the host subject. Install config is enough.
2. A multi-workspace install passes the host tenant id on send, inbox, and workspace config.
3. The platform admin sets the install catalog with `config.setAvailableFeatures`. That catalog may list more than one email provider and more than one SMS provider.
4. A workspace selection, and the install default selection, stay at most one email provider and at most one SMS provider. After a catalog exists, those selections must be a subset of the catalog.
5. Until a catalog is stored, a workspace may still select any valid feature set. That keeps a personal install and existing hosts unchanged.
6. `configureScope: 'install'` may read and write install config, the catalog, and any workspace. `configureScope: 'tenant'` may change only the callback workspace.
7. The host owns events, recipients, templates content, and when to call `send`. NotiVora delivers.

## Consequences

- Slack and Discord still need a `tenantId`. A personal host that wants those channels uses one constant tenant id.
- Shared platform provider keys use the install webhook path. A workspace-owned provider account uses the workspace webhook path and that workspace secret.
- Per-event channel choice stays in the host. The host passes `channels`, or a constructor `routing` policy.
