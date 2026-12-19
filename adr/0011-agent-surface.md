# ADR 0011: Agent surface

## Status

Accepted. Date: 2026-12-19.

## Context

Coding agents adopt this library from a short index, a skill, and CLI JSON. A long `llms.txt`, a premature `tested` claim, or a sibling dependency would send the agent down the wrong path.

## Decision

1. `llms.txt` stays at or under 80 lines.
2. A feature is `tested` only with an allowlisted test, a doc page, and a recipe.
3. `inspect` reads `package.json` and suggests a preset. It does not apply it and it does not suggest `all` as the install.
4. `init --apply` writes only the host module for the selected features and refuses to overwrite unless `--force`.
5. `doctor --json` includes `next` and no secrets.
6. Bridges in `notivora/types` are pure and are tested against fixtures in this repo.
7. Sibling packages are not dependencies.

## Consequences

- `manifest:check` fails when `llms.txt` exceeds 80 lines or drops a required agent page.
- An agent must not claim a channel works until a preset page says `tested`.
