# NotiVora

[![Provider live](https://github.com/AlessandroCipolletti/NotiVora/actions/workflows/provider-live.yml/badge.svg)](https://github.com/AlessandroCipolletti/NotiVora/actions/workflows/provider-live.yml)

Self-hosted notification SDK. No NotiVora account and no hosted control plane.

The host calls NotiVora with its own user ids and tenant ids, then calls `send`. Optional helpers cover identity mail, owner notices, actor notices, and member removal. The host may add its own tables, routes, and UI. Notification delivery goes through NotiVora. The host may still use a provider for work outside that delivery. The `replaces` lists in `notivora.integration.json` mean NotiVora already covers that delivery path.

The provider-live badge is the run that calls real provider APIs. A skipped job is not a live claim. Read `tested` with `providerLive` in [capabilities.json](docs/agents/capabilities.json).

Presets `inbox`, `transactional-email`, `product`, `workspace`, and `interactive` are tested. Features marked tested in capabilities.json are tested. Preset `all` is present and not tested.

Public imports: `notivora/server`, `notivora/http`, `notivora/types`, `notivora/testing`, `notivora/manifest`, and `notivora/mcp`.

## Quick start

```bash
pnpm install
pnpm run ci
pnpm run verify
node packages/notivora/bin/notivora.js --help
```

## Scripts

| Command | When |
|---------|------|
| `pnpm run ci` | Every commit (hook) and every push to `main` on GitHub |
| `pnpm run verify` | Before a pull request; monthly on GitHub |
| `pnpm run test:providers` | Maintainer live suite. Not part of `ci` or `verify`. Missing secrets skip. |
| `pnpm run recipes` | Runs `core-send`, `inbox-send`, `transactional-email`, `resend-send`, `resend-bounce`, `identity-send-mail`, `preference-opt-out`, `fallback-route`, `smtp-send`, `brevo-template-send`, `ses-send`, `workspace-fanout`, `owner-notice`, `actor-notice`, `twilio-sms-send`, `vonage-sms-send`, `telegram-bind`, `slack-send`, `discord-send`, `action-link`, `web-push-send`, `reply-in-app`, `reply-resend-fake`, `reply-twilio-fake`, `reply-vonage-fake`, `reply-telegram-fake`, `whatsapp-session`, `ses-inbound-fake`, `product-send`, `workspace-preset`, `interactive-preset`, `personal-send`, and `platform-workspace-send` |
| `pnpm release:dry patch` | Dry-run a release (needs clean git on `main`) |
| `pnpm release patch` | Maintainer publish (needs `NPM_TOKEN`) |

Agent-oriented detail: [AGENTS.md](AGENTS.md), [llms.txt](llms.txt), and [llms-full.txt](llms-full.txt). Shared env keys are in [configure](docs/agents/configure.md).
