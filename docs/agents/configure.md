# Configure

Enable a feature with `NOTIVORA_FEATURES` or `config.setFeatures`. Credentials resolve from the install secret, then the environment. Never print a secret. `notivora features list --json` is the machine catalog. This page is the same data for a human reader.

| Feature | tested | Env keys | Secret field names | Webhook path | Workspace webhook path |
| --- | --- | --- | --- | --- | --- |
| `in-app` | true | none | none | none | none |
| `smtp` | true | `NOTIVORA_SMTP_URL`, `NOTIVORA_EMAIL_FROM` | `NOTIVORA_SMTP_URL`, `NOTIVORA_EMAIL_FROM` | none | none |
| `resend` | true | `NOTIVORA_RESEND_API_KEY`, `NOTIVORA_EMAIL_FROM`, `NOTIVORA_RESEND_WEBHOOK_SECRET`, `NOTIVORA_REPLY_DOMAIN` | `NOTIVORA_RESEND_API_KEY`, `NOTIVORA_EMAIL_FROM`, `NOTIVORA_RESEND_WEBHOOK_SECRET`, `NOTIVORA_REPLY_DOMAIN` | `POST /notivora/webhooks/resend` | `POST /notivora/webhooks/resend/:tenantId` |
| `ses` | true | `NOTIVORA_SES_REGION`, `NOTIVORA_SES_ACCESS_KEY_ID`, `NOTIVORA_SES_SECRET_ACCESS_KEY`, `NOTIVORA_EMAIL_FROM`, `NOTIVORA_REPLY_DOMAIN` | `NOTIVORA_SES_REGION`, `NOTIVORA_SES_ACCESS_KEY_ID`, `NOTIVORA_SES_SECRET_ACCESS_KEY`, `NOTIVORA_EMAIL_FROM`, `NOTIVORA_REPLY_DOMAIN` | `POST /notivora/webhooks/ses` | `POST /notivora/webhooks/ses/:tenantId` |
| `brevo` | true | `NOTIVORA_BREVO_API_KEY`, `NOTIVORA_EMAIL_FROM`, `NOTIVORA_EMAIL_FROM_NAME` | `NOTIVORA_BREVO_API_KEY`, `NOTIVORA_EMAIL_FROM`, `NOTIVORA_EMAIL_FROM_NAME` | none | none |
| `twilio-sms` | true | `NOTIVORA_TWILIO_ACCOUNT_SID`, `NOTIVORA_TWILIO_AUTH_TOKEN`, `NOTIVORA_TWILIO_SMS_FROM` | `NOTIVORA_TWILIO_ACCOUNT_SID`, `NOTIVORA_TWILIO_AUTH_TOKEN`, `NOTIVORA_TWILIO_SMS_FROM` | `POST /notivora/webhooks/twilio` | `POST /notivora/webhooks/twilio/:tenantId` |
| `vonage-sms` | true | `NOTIVORA_VONAGE_API_KEY`, `NOTIVORA_VONAGE_API_SECRET`, `NOTIVORA_VONAGE_SMS_FROM` | `NOTIVORA_VONAGE_API_KEY`, `NOTIVORA_VONAGE_API_SECRET`, `NOTIVORA_VONAGE_SMS_FROM` | `POST /notivora/webhooks/vonage` | `POST /notivora/webhooks/vonage/:tenantId` |
| `twilio-whatsapp` | true | `NOTIVORA_TWILIO_ACCOUNT_SID`, `NOTIVORA_TWILIO_AUTH_TOKEN`, `NOTIVORA_TWILIO_WHATSAPP_FROM` | `NOTIVORA_TWILIO_ACCOUNT_SID`, `NOTIVORA_TWILIO_AUTH_TOKEN`, `NOTIVORA_TWILIO_WHATSAPP_FROM` | `POST /notivora/webhooks/twilio` | `POST /notivora/webhooks/twilio/:tenantId` |
| `web-push` | true | `NOTIVORA_VAPID_PUBLIC_KEY`, `NOTIVORA_VAPID_PRIVATE_KEY`, `NOTIVORA_VAPID_SUBJECT` | `NOTIVORA_VAPID_PUBLIC_KEY`, `NOTIVORA_VAPID_PRIVATE_KEY`, `NOTIVORA_VAPID_SUBJECT` | none | none |
| `telegram` | true | `NOTIVORA_TELEGRAM_BOT_TOKEN`, `NOTIVORA_TELEGRAM_WEBHOOK_SECRET`, `NOTIVORA_TELEGRAM_BOT_USERNAME` | `NOTIVORA_TELEGRAM_BOT_TOKEN`, `NOTIVORA_TELEGRAM_WEBHOOK_SECRET`, `NOTIVORA_TELEGRAM_BOT_USERNAME` | `POST /notivora/webhooks/telegram` | `POST /notivora/webhooks/telegram/:tenantId` |
| `slack` | true | `NOTIVORA_SLACK_SIGNING_SECRET` | `NOTIVORA_SLACK_SIGNING_SECRET` | `POST /notivora/webhooks/slack` | `POST /notivora/webhooks/slack/:tenantId` |
| `discord` | true | `NOTIVORA_DISCORD_PUBLIC_KEY` | `NOTIVORA_DISCORD_PUBLIC_KEY` | `POST /notivora/webhooks/discord` | `POST /notivora/webhooks/discord/:tenantId` |
| `templates` | true | none | none | none | none |
| `preferences` | true | `NOTIVORA_UNSUBSCRIBE_SECRET`, `NOTIVORA_UNSUBSCRIBE_BASE_URL` | none | none | none |
| `routing` | true | none | none | none | none |
| `audiences` | true | none | none | none | none |
| `actions` | true | `NOTIVORA_ACTION_SECRET`, `NOTIVORA_PUBLIC_BASE_URL` | `NOTIVORA_ACTION_SECRET` | none | none |
| `replies` | true | `NOTIVORA_INBOUND_BASE_URL` | none | none | none |
