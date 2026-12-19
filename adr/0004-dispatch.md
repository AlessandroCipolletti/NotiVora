# ADR 0004: Dispatch

## Status

Accepted. Date: 2026-12-19.

## Context

Retry, schedule, and webhook idempotency need durable state. A required Redis or a long-running worker would add infrastructure the host may not have.

## Decision

1. Retry, schedule, and webhook idempotency are rows.
2. NotiVora does not require Redis.
3. The host cron runs `notivora dispatch`, or the process calls `dispatch()`.
4. Dispatch is one shot, then exit.
5. There is no long-running worker in v1.

## Consequences

- A host can run dispatch from cron or from the same process that sends.
- Queue state survives a process restart because it lives in the host database.
