# Releasing

Publishing is a maintainer action. Agents run `pnpm release` or `pnpm release:dry` only when the user explicitly asks in the current request.

## Preconditions

- `pnpm run verify` passes locally.
- Git is on `main`, clean, and in sync with `origin/main` (when remote exists).
- `NPM_TOKEN` is set or stored in `.env.release.local` (see `.env.release.local.example`).
- `CHANGELOG.md` has entries under `## Unreleased` for stable releases (prereleases may skip changelog edits).

## What the release script does

1. Validates git state and npm token.
2. Runs `pnpm run verify`.
3. Bumps version in every path listed in `scripts/release-lib.ts` → `VERSION_FILES`.
4. Rebuilds, checks `npm pack --dry-run` file list, commits, tags `vX.Y.Z`, and `npm publish`.

Kinds: `patch`, `minor`, `major`, `prerelease`, `rc`, or an explicit `X.Y.Z`.

```bash
pnpm release:dry patch
pnpm release patch
```
