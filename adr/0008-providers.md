# ADR 0008: Providers

## Status

Accepted. Date: 2026-12-19.

## Context

A host that enables two mail stacks or two SMS stacks would have to choose a sender on every message. An inbox-only install must still be complete.

## Decision

1. At most one of `smtp`, `resend`, `ses`, and `brevo`.
2. At most one of `twilio-sms` and `vonage-sms`.
3. Zero of either group is valid.
4. Preset `inbox` is a complete install.
5. `telegram` alone is a complete install.
6. `twilio-whatsapp` is not in the SMS group and may be the only channel.
7. Adapters use `fetch` inside the one package.
8. `@aws-sdk/client-sesv2` is an optional peer loaded only by the SES adapter. The server barrel does not import it.

## Consequences

- Selecting two providers in one group is a conflict. Later steps throw `PROVIDER_GROUP_CONFLICT`.
- An inbox-only host adds `notivora` and no vendor SDK.
