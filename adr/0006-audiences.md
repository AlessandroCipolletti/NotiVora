# ADR 0006: Audiences

## Status

Accepted. Date: 2026-12-19.

## Context

A workspace event must reach many people without turning one business event into many unrelated notifications, and without silently dropping recipients.

## Decision

1. One business event is one notification and then one delivery per person per channel.
2. `exceptActor` defaults to true.
3. Read state is per subject.
4. The default cap is 100 recipients.
5. Over the cap throws `AUDIENCE_TOO_LARGE`. There is no silent truncation.
6. `expectsReply` requires one recipient.

## Consequences

- The host does not loop `send` over members once audiences exist.
- A reply window cannot fan out to a workspace.
