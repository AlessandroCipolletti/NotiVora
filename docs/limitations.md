# Limitations

NotiVora is a library inside the host application. These are non-goals:

- Marketing campaigns, bulk blasts, digests, and quiet hours
- Native APNs and FCM
- A template editor
- A second member table. Audiences resolve members through a host hook.
- Reply interpretation
- Stored audio bytes
- A hosted notification cloud
- Vonage WhatsApp
- Direct Meta WhatsApp
- Replacing the host's live websocket stream
- Receiving mail over SMTP. SMTP is send-only. Email replies currently require `resend`.
- Receiving mail over Brevo. Brevo is send-only. Email replies currently require `resend`.
- SES inbound, SNS signature verification, and reply correlation. SES outbound is in place.
- Continuing fallback after a later dispatch. The first attempt walks the list once.
- A Web Push permission page or service worker. The host obtains the subscription.
- Telegram reply correlation. Connect and outbound send are in place. Reply messages wait for a later step.
- Slack buttons, thread replies, and inbound signature verification. Outbound send is in place.
- Discord interaction payloads, replies, and inbound verification. Outbound send is in place.
- Slack interactive payload verification. Action tokens and in-app free-text replies are in place.
- External reply correlation beyond Resend and Twilio SMS. In-app, Resend inbound, and Twilio SMS inbound replies are in place. SES, Vonage SMS, Telegram, WhatsApp, Slack, and Discord replies wait for later steps.
