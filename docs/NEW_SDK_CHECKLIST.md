# NotiVora repository notes

This repository is NotiVora. The package lives in `packages/notivora`.

- Keep `docs/agents/capabilities.json` identical to `packages/notivora/capabilities.json`.
- `pnpm run ci` is the static gate. `pnpm run verify` adds tests.
- Mark a feature `tested` only with an allowlisted test, a doc page, and a recipe. Preset `inbox` is the first tested install.
