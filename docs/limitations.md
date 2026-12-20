# Limitations

NotiVora is a library inside the host application. These are non-goals:

- A hosted control plane
- A settings UI. The runtime config API is in scope and is admin-only. The host page calls that API. NotiVora does not ship the page.
- Marketing mail, digests, and quiet hours
- Native APNs and FCM
- Vonage WhatsApp
- Direct Meta WhatsApp
- Redis
- Per-user Slack OAuth
- Live progress streams
- A template editor
- A second member table. Audiences resolve members through a host hook.
- Reply interpretation
- Stored audio bytes
- Replacing the host's live websocket stream
- Receiving mail over SMTP. SMTP is send-only. Email replies use `resend` or `ses`.
- Receiving mail over Brevo. Brevo is send-only. Email replies use `resend` or `ses`.
- Configuring SES receipt rules in AWS. The host points the receipt rule at `POST /notivora/webhooks/ses` or the workspace path `POST /notivora/webhooks/ses/:tenantId`.
- Continuing fallback after a later dispatch. The first attempt walks the list once.
- A Web Push permission page or service worker. The host obtains the subscription.
- Telegram file download. Reply correlation stores a `file_id` pointer. The host fetches bytes from Telegram if needed.
- Slack buttons, thread replies, and inbound signature verification. Outbound send is in place.
- Discord interaction payloads, replies, and inbound verification. Outbound send is in place.
- Slack interactive payload verification. Action tokens and in-app free-text replies are in place.
- External reply correlation beyond Resend, SES, Twilio SMS, Twilio WhatsApp, and Telegram. In-app, Resend inbound, SES inbound, Twilio SMS inbound, Twilio WhatsApp inbound, and Telegram replies are in place. Vonage SMS, Slack, and Discord replies wait for later steps.

Classic inbox is in scope and is the `inbox` preset.
