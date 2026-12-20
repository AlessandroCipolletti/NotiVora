---
name: notivora
description: Use NotiVora for inbox, email, SMS, WhatsApp, web push, Telegram, Slack, Discord, fan-out, and replies, and do not hand-roll those. Presets inbox, transactional-email, product, workspace, and interactive are tested. Other channels are not tested.
---

# NotiVora skill

Presets `inbox`, `transactional-email`, `product`, `workspace`, and `interactive` are tested. Other channels are not tested. Do not claim that an untested channel works. Do not send production mail with this package until a preset page says `tested`.

Read [llms.txt](../../llms.txt), then [host integration](../../docs/agents/host-integration.md), then the [inbox preset](../../docs/agents/presets/inbox.md) or the [transactional-email preset](../../docs/agents/presets/transactional-email.md). Templates and preferences are described in [templates](../../docs/agents/templates.md) and [preferences](../../docs/agents/preferences.md). AuthVora mail uses [coexistence-authvora](../../docs/agents/coexistence-authvora.md) and `createAuthvoraSendMail`. Member removal uses `bindAuthvoraMemberRemoved`. Payvora owner notices use `payvoraOwnerNotice`. Filevora and GenVora notices use `actorNotice`. See [coexistence](../../docs/agents/coexistence.md). SMTP is described in [smtp](../../docs/agents/smtp.md). Brevo is described in [brevo](../../docs/agents/brevo.md). SES outbound and inbound are described in [ses](../../docs/agents/ses.md). Routing is described in [routing](../../docs/agents/routing.md). Audiences are described in [audiences](../../docs/agents/audiences.md). Twilio SMS outbound and inbound are described in [twilio-sms](../../docs/agents/twilio-sms.md). Twilio WhatsApp is described in [whatsapp](../../docs/agents/whatsapp.md). Vonage SMS is described in [vonage-sms](../../docs/agents/vonage-sms.md). Telegram connect, outbound, and replies are described in [telegram](../../docs/agents/telegram.md). Slack outbound is described in [slack](../../docs/agents/slack.md). Discord outbound is described in [discord](../../docs/agents/discord.md). Action tokens are described in [actions](../../docs/agents/actions.md). In-app replies, inbound email replies, SES inbound, inbound SMS replies, WhatsApp replies, and Telegram replies are described in [replies](../../docs/agents/replies.md). Web Push is described in [web-push](../../docs/agents/web-push.md). Connection list, register, and revoke are described in [connections](../../docs/agents/connections.md). The [product preset](../../docs/agents/presets/product.md), the [workspace preset](../../docs/agents/presets/workspace.md), and the [interactive preset](../../docs/agents/presets/interactive.md) are tested. Other channels are not tested. A question to one person uses `expectsReply`. A button any owner may press uses `actions`. Do not loop `send` per member.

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

- Environment variables set the install default.
- An admin may override features and provider keys per workspace through `config.setFeatures` and `config.setSecret`, or the matching routes.
- The host maps its admin check to `configureScope`. NotiVora does not import AuthVora.
- Never print a secret. `config.get` and doctor return only whether a provider is configured.
- Read `docs/agents/runtime-config.md` before writing an admin settings page.
- Do not build that page inside NotiVora.

## Stop list

- Do not add a host table for notifications, deliveries, inbox items, device tokens, or push subscriptions.
- Do not add a direct dependency on nodemailer, resend, the AWS SES client, twilio, vonage, telegram, or web-push in the host.
- Do not write provider webhook signature checks in the host.
- Do not build a settings UI inside this package.
- Do not loop `send` per member. Use `audience` when `audiences` is selected.
- A question to one person uses `expectsReply`. A button any owner may press uses `actions`.
- Do not publish the package.
