# ADR 0015: Provider live suite

## Status

Accepted. Date: 2026-12-21.

## Context

`tested` in `capabilities.json` means the fake suite: fake `fetch`, fake sockets, and signed fixtures. That is the right default for `pnpm test`. It is not the same claim as a call to a real provider API. Most NotiVora providers do not offer a Stripe-quality sandbox.

## Decision

1. Fake tests stay the default. `pnpm test`, `pnpm run ci`, and `pnpm run verify` stay offline. Host tests keep using `createNotivoraForTests`.
2. The live suite is a separate command, `pnpm run test:providers`, and a separate GitHub workflow. It is not part of `ci` or `verify`.
3. `tested` is not weakened. A skipped live path is not a fake-suite failure.
4. `providerLive` is generated from the scenario catalog. A path is `tested` only when the catalog has a scenario with no skip reason. Otherwise it is `skipped: <reason>`.
5. `providerLiveSuite` stays `present` until the phase 1 catalog exists and its catalog test passes.
6. WhatsApp, Twilio live SMS delivery, and production inboxes or phones stay unclaimed until the provider documents a safe automated path.
7. A skipped GitHub job is not a passed live call. Agent docs must not say every provider was live-tested.

## Consequences

- An agent reads `tested` with `providerLive`.
- Missing secrets skip that provider and exit 0.
- A present but invalid secret fails.
- The suite never prints a key, webhook URL, SMTP URL, bot token, or VAPID private key.
