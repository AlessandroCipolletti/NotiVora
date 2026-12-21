# Doctor

`notivora doctor --json` reports whether the current install can send. It never prints a secret, a webhook URL, a push key, or reply text.

`ok` is false when the database URL is missing, a selected channel is missing a required secret, or a mounted inbound channel is missing its signature secret. A provider the host did not enable is silent.

The JSON includes `next`, an array of commands. Run those instead of inferring a sequence from prose.

Useful fields:

- `databaseConfigured`
- `features`
- `providers` (`id`, `configured`, `source`: `install`, `env`, or `null`)
- `resendConfigured`, `smtpConfigured`, `sesConfigured`, `brevoConfigured`
- `twilioConfigured`, `vonageConfigured`, `whatsappConfigured`
- `telegramConfigured`, `vapidConfigured`
- `replyDomain`
- `inboundUrlConfigured`

When `replies` is on, `in-app` is off, and no inbound channel is selected, `next` includes `INBOUND_CHANNEL_MISSING`.

`createNotivora().doctor()` returns the same report.
