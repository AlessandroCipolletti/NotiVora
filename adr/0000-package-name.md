# ADR 0000: Package name

## Status

Accepted. Date: 2026-12-19.

## Context

NotiVora is a public, self-hosted notification SDK. The repository needs one product name, one npm package name, one env prefix, and one table prefix before any runtime is implemented. The name must not imply a NotiVora account, a hosted API, or a required cloud.

## Decision

1. The product name is **NotiVora**.
2. The published npm package name is unscoped **`notivora`**.
3. The CLI binary is `notivora`.
4. Environment variables use the prefix `NOTIVORA_`.
5. Tables use the prefix `notivora_`.
6. Public imports are listed in [ADR 0001](0001-package-layout.md).
7. Publishing is a maintainer action. Agents do not publish and do not read or write `.env.release.local`.

## Consequences

- `packages/notivora/package.json` is the only publishable package. Its `name` is `notivora`.
- Docs, skills, and examples use NotiVora for the product and `notivora` for the package, CLI, and imports.
- The package description states that there is no NotiVora account and no hosted control plane. `hostedControlPlane` stays `unsupported`.
