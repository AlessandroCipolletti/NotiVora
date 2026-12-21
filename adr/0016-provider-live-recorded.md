# ADR 0016: Live provider claims require a recorded run

## Status

Accepted. Date: 2026-12-21.

## Context

ADR 0015 said a `providerLive` path is `tested` only when the catalog has a scenario with no skip reason. Landing a scenario is not the same as calling the real provider API. Most paths still have no recorded live run.

## Decision

1. ADR 0015 stays accepted, except decision 4, which this ADR replaces.
2. `providerLive` is generated from the scenario catalog.
3. A path with a catalog `skipReason` is `skipped: <reason>`.
4. A landed scenario stays `skipped: live run not recorded yet` until `liveRecorded` is true.
5. A path is `tested` only when the catalog has a scenario with no skip reason and `liveRecorded` is true.
6. `providerLiveSuite` `tested` means every phase 1 catalog row has a scenario. That suite claim is not a live call.
7. Missing secrets skip that provider job. A skipped GitHub job is not a passed live call.

## Consequences

- An agent reads `tested` with `providerLive`.
- Do not mark a path `tested` because a scenario exists.
- Do not say every provider was live-tested.
