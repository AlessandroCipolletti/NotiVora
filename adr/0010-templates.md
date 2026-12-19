# ADR 0010: Templates

## Status

Accepted. Date: 2026-12-19.

## Context

Templates stored as rows, or rendered with eval, would add a template editor and an injection surface. Security mail must still send when a recipient opted out of product mail.

## Decision

1. Templates are code objects, not rows.
2. Categories are `security`, `transactional`, and `product`.
3. `security` cannot be opted out.
4. A channel is either inline `{{name}}` copy or a `providerTemplateId`, not both.
5. HTML is escaped.
6. No eval.

## Consequences

- There is no template-editor UI and no templates table.
- A host that needs provider templates passes a `providerTemplateId` instead of inline copy.
