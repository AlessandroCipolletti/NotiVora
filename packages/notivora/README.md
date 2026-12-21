# NotiVora

Self-hosted notification SDK. No NotiVora account and no hosted control plane.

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
| `pnpm run recipes` | Runs `core-send`, `inbox-send`, `transactional-email`, `resend-send`, `resend-bounce`, `authvora-send-mail`, `preference-opt-out`, `fallback-route`, `smtp-send`, `brevo-template-send`, `ses-send`, `workspace-fanout`, `payvora-owner-notice`, `actor-notice`, `twilio-sms-send`, `vonage-sms-send`, `telegram-bind`, `slack-send`, `discord-send`, `action-link`, `web-push-send`, `reply-in-app`, `reply-resend-fake`, `reply-twilio-fake`, `reply-vonage-fake`, `reply-telegram-fake`, `whatsapp-session`, `ses-inbound-fake`, `product-send`, `workspace-preset`, `interactive-preset`, `personal-send`, and `platform-workspace-send` |
| `pnpm release:dry patch` | Dry-run a release (needs clean git on `main`) |
| `pnpm release patch` | Maintainer publish (needs `NPM_TOKEN`) |

Agent-oriented detail: [AGENTS.md](AGENTS.md) and [llms.txt](llms.txt).
