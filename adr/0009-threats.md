# ADR 0009: Threats

## Status

Accepted. Date: 2026-12-19.

## Context

Provider webhooks, diagnostics, and browser requests can leak secrets or let a client impersonate another subject.

## Decision

1. Verify provider signatures before writing a webhook.
2. Doctor, logs, and MCP never print API keys, SMTP URLs, webhook URLs, push keys, bot tokens, or message bodies.
3. Action tokens and link codes are stored as SHA-256.
4. The browser body cannot choose `subjectId`.

## Consequences

- The HTTP adapter takes `subjectId` and `tenantId` from the host authenticate callback.
- A leaked log or doctor report is not a credential dump.
