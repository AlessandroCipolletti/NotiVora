# ADR 0001: Package layout

## Status

Accepted. Date: 2026-12-19.

## Context

Hosts and coding agents need a small, stable import surface. Per-channel entry points and framework packages would multiply files to read. Channel connect screens would pull UI into a library that must stay headless.

## Decision

1. `packages/notivora` is the only package in this repository.
2. Public exports, and only these, are:
   - `notivora/server` — `createNotivora` and in-process APIs
   - `notivora/http` — `createNotivoraHandler`
   - `notivora/types` — shared types and pure mappers
   - `notivora/testing` — test helpers
   - `notivora/manifest` — capability manifest reader
   - `notivora/mcp` — diagnostic MCP helpers
3. `notivora/server` does not import a provider SDK.
4. Do not publish a framework subpath such as `notivora/express`, and do not publish a React entry.
5. Do not publish per-channel exports such as `notivora/resend`.
6. Examples under `examples/` show mounting. They are not a second API.
7. Channel connect screens are not components in this package. The handler still owns the connect routes those screens will call. Those routes are not built in the scaffold step.
8. Engine floor is Node.js `>=22.13`. The package is ESM.

## Consequences

- A host mounts `createNotivoraHandler` itself. Recipes document that wiring.
- Adding a public export happens only with a new ADR.
- Internal modules under `src/` are not a support surface.
