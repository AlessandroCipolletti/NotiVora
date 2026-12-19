# NotiVora repository notes

This repository is NotiVora. The package lives in `packages/notivora`.

- Keep `docs/agents/capabilities.json` identical to `packages/notivora/capabilities.json`.
- `pnpm run ci` is the static gate. `pnpm run verify` adds tests.
- Do not mark a feature `tested` until a later step adds the allowlisted test, docs, and recipe.
