# Limitations

NotiVora is a library inside the host application. These are non-goals:

- A hosted control plane
- A settings UI. The runtime config API is in scope and is admin-only. The host page calls that API. NotiVora does not ship the page.
- Host events. The host decides when to call `send` and what the message says.
- Per-workspace provider API keys and per-workspace feature selection. The parent project sets one environment key per provider for the whole install.
- Marketing mail, digests, and quiet hours
- Native APNs and FCM
- Vonage WhatsApp
- Direct Meta WhatsApp
- Redis
- Per-user Slack OAuth
- Live progress streams
- A template editor
- A NotiVora member list. Audiences resolve members through a host hook. The host keeps its own membership tables.
- Reply interpretation
- Stored audio bytes
- Replacing the host's live websocket stream
- Receiving mail over SMTP. SMTP is send-only. Email replies use `resend` or `ses`.
- Receiving mail over Brevo. Brevo is send-only. Email replies use `resend` or `ses`.
- Configuring SES receipt rules in AWS. The host points the receipt rule at `POST /notivora/webhooks/ses` or the workspace path `POST /notivora/webhooks/ses/:tenantId`.
- Continuing fallback after a later dispatch. The first attempt walks the list once.
- A Web Push permission page or service worker. The host obtains the subscription.
- Telegram file download. Reply correlation stores a `file_id` pointer. The host fetches bytes from Telegram if needed.
- Slack thread correlation. Incoming webhooks do not return a message timestamp, so Slack replies use the single open window.

Classic inbox is in scope and is the `inbox` preset.

## Verified with a live provider API

None yet. `providerLiveSuite` is `tested`. Every `providerLive` path is skipped.

## Still unverified

- `resend-send-delivered`, `resend-send-bounced`, `resend-send-complained` until a real Resend run exists. Outbound send does not prove Svix delivery.
- `resend-inbound-signed` until a real signed inbound webhook run exists.
- `ses-simulator-success`, `ses-simulator-bounce` until a real SES run exists. Simulator send does not prove SNS delivery.
- `ses-sns-signed` until a real signed SNS bounce run exists.
- `twilio-sms-test-credentials-success`, `twilio-sms-test-credentials-invalid-to` until a real Twilio test-credential run exists. Live handset delivery, inbound SMS, and WhatsApp stay unverified.
- `brevo-sandbox-template-send` until a real Brevo sandbox run exists. Delivery and inbound stay unverified.
- `slack-incoming-webhook-send` until a real Slack test-channel run exists. Slack inbound stays unverified.
- `discord-webhook-send` until a real Discord test-channel run exists. Discord inbound stays unverified.
- `smtp-capture-send` until a real capture-inbox run exists. Capture accept may become verified after that run. SMTP inbound stays unverified because SMTP is send-only.
- `vonage-sms-verified-send` until a real verified-number run exists. Verified-number send may become verified after that run. DLR and inbound stay unverified.
- `telegram-getme-and-send` until a real known-chat run exists. Outbound to the known chat may become verified after that run. Inbound `/start` and replies stay unverified.
- `web-push-stored-subscription` until a real stored-subscription run exists. Stored-subscription send may become verified after that run.
- `twilio-whatsapp` — sandbox needs a phone join, a 3-day session, and approved templates. There is no WhatsApp live-send scenario.
- `twilio-sms-live-delivery` — needs a real handset and a public webhook. Test credentials cannot stand in.
- `production-inbox-or-phone` — never claimed.

