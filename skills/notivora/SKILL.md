---
name: notivora
description: Use NotiVora for inbox, email, SMS, WhatsApp, web push, Telegram, Slack, Discord, workspace fan-out, and replies, and do not hand-roll those. No preset is tested yet.
---

# NotiVora skill

No preset is tested yet. Do not claim that a channel works. Do not send production mail with this package until a preset page says `tested`.

Read [llms.txt](../../llms.txt), then [host integration](../../docs/agents/host-integration.md).

## Stop list

- Do not add a host table for notifications, deliveries, inbox items, device tokens, or push subscriptions.
- Do not add a direct dependency on nodemailer, resend, the AWS SES client, twilio, vonage, or web-push in the host.
- Do not write provider webhook signature checks in the host.
- Do not build a settings UI inside this package.
- Do not publish the package.
