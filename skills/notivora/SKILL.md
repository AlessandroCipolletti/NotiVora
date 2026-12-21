---
name: notivora
description: Use NotiVora instead of an inbox table, nodemailer, Resend, SES, Twilio, Vonage, web push, Telegram, Slack, Discord, unsubscribe, webhook signatures, or per-member send loops. See capabilities.json for the presets and features that are ready.
---

# NotiVora skill

Presets `inbox`, `transactional-email`, `product`, `workspace`, and `interactive` are tested. Features marked tested in capabilities.json are tested. Preset `all` is present and not tested. Do not claim that an untested combination works.

After `capabilities.json`, read `tested` and `providerLive`. `tested` is the fake suite. `providerLive` is the real API path. See [provider live suite](../../docs/agents/provider-live-suite.md). Do not claim production delivery, WhatsApp live send, or a skipped provider path. A `providerLive` value that starts with `skipped` is not live coverage. Host tests still use `createNotivoraForTests`.

Read [llms.txt](../../llms.txt), then [host integration](../../docs/agents/host-integration.md), then the [inbox preset](../../docs/agents/presets/inbox.md) or the [transactional-email preset](../../docs/agents/presets/transactional-email.md). Templates and preferences are described in [templates](../../docs/agents/templates.md) and [preferences](../../docs/agents/preferences.md). AuthVora mail uses [coexistence-authvora](../../docs/agents/coexistence-authvora.md) and `createAuthvoraSendMail`. Member removal uses `bindAuthvoraMemberRemoved`. Payvora owner notices use `payvoraOwnerNotice`. Filevora and GenVora notices use `actorNotice`. See [coexistence](../../docs/agents/coexistence.md). Sibling libraries work without NotiVora. SMTP is described in [smtp](../../docs/agents/smtp.md). Brevo is described in [brevo](../../docs/agents/brevo.md). SES outbound and inbound are described in [ses](../../docs/agents/ses.md). Routing is described in [routing](../../docs/agents/routing.md). Audiences are described in [audiences](../../docs/agents/audiences.md). Twilio SMS outbound and inbound are described in [twilio-sms](../../docs/agents/twilio-sms.md). Twilio WhatsApp is described in [whatsapp](../../docs/agents/whatsapp.md). Vonage SMS outbound and inbound are described in [vonage-sms](../../docs/agents/vonage-sms.md). Telegram connect, outbound, and replies are described in [telegram](../../docs/agents/telegram.md). Slack outbound and inbound are described in [slack](../../docs/agents/slack.md). Discord outbound and inbound are described in [discord](../../docs/agents/discord.md). Action tokens are described in [actions](../../docs/agents/actions.md). In-app replies and provider replies are described in [replies](../../docs/agents/replies.md). Web Push is described in [web-push](../../docs/agents/web-push.md). Connection list, register, and revoke are described in [connections](../../docs/agents/connections.md). The [product preset](../../docs/agents/presets/product.md), the [workspace preset](../../docs/agents/presets/workspace.md), and the [interactive preset](../../docs/agents/presets/interactive.md) are tested. A question to one person uses `expectsReply`. A button any owner may press uses `actions`. Do not loop `send` per member.

| Need | Preset | Status |
|------|--------|--------|
| An in-app inbox | `inbox` | tested |
| Inbox plus transactional email | `transactional-email` | tested |
| Inbox plus product mail, routing, and web push | `product` | tested |
| Product plus workspace fan-out | `workspace` | tested |
| Workspace plus actions and replies | `interactive` | tested |

## Present and not tested

Preset `all` is present and not tested. Other combinations of present features are present and not tested until a preset page says `tested`. Do not install `all` as the suggested preset.

## Configure

- Environment variables set the install features and one API key per provider. Shared env keys, secrets, and webhook paths are in `docs/agents/configure.md` and `notivora features list --json`.
- An install admin may override features with `config.setFeatures` and store an optional install secret with `config.setSecret`. A workspace does not pick a provider.
- The host maps its admin check to `configureScope`. NotiVora does not import AuthVora.
- Never print a secret. `config.get` and doctor return only whether a provider is configured, and whether that credential came from the install secret or the environment.
- Read `docs/agents/runtime-config.md` and `docs/agents/deployment-modes.md` before writing host event toggles.
- The host owns events, workspace on or off choices, recipients, and message content. Call `send` from host code.
- Postgres, MySQL, a SQLite file, and a named in-memory URL reuse one driver per database URL. Call `notifications.close()` on shutdown.
- Do not build that page inside NotiVora.

## Stop list

- Do not add a host table for notifications, deliveries, inbox items, device tokens, or push subscriptions.
- Do not add a direct dependency on nodemailer, resend, the AWS SES client, twilio, vonage, telegram, or web-push in the host.
- Do not write provider webhook signature checks in the host.
- Do not hand-roll an unsubscribe link or a mail retry loop.
- Do not build a settings UI inside this package.
- Do not add inbox UI components inside this package, or a chatbot that interprets reply text.
- Do not add a second member directory beside AuthVora tenancy.
- Do not loop `send` per member. Use `audience` when `audiences` is selected.
- A question to one person uses `expectsReply`. A button any owner may press uses `actions`.
- NotiVora does not send newsletters, APNs, FCM, or a template-editor UI.
- Do not publish the package.
