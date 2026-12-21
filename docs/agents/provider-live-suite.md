# Provider live suite

This suite calls real provider APIs. It is not part of `pnpm test`, `pnpm run ci`, or `pnpm run verify`. Host tests keep using `createNotivoraForTests`. The agent does not create the provider accounts or store the keys.

`tested` in `capabilities.json` is the fake suite. `providerLive` is the real API path. Read both. `providerLiveSuite` is `tested` because every phase 1 catalog row has a scenario. That suite claim is not a live call. A skipped live path is not a fake-suite failure. A skipped GitHub job is not a passed live call. Do not say every provider was live-tested.

## Run

Put the provider secrets in the environment, or in a gitignored `.env` at the repository root. The command does not print a key, webhook URL, SMTP URL, bot token, or VAPID private key. It does not read `.env.release.local`.

```bash
pnpm run test:providers
```

Filters:

- `--provider <id>` and `--scenario <id>` can be repeated
- `--report <path>` writes a JSON report and a Markdown summary beside it

Missing secrets skip that scenario and exit 0 when every selected scenario skipped. A missing SES peer also skips SES. A present but invalid secret fails. The workflow in `.github/workflows/provider-live.yml` runs on a push to `main` or `master`, once a month, and on manual dispatch. It does not run on pull requests. Secrets live in the GitHub Environment `provider-live`. Each phase 1 job runs only that provider's phase 1 scenarios and writes a report. The SMTP job runs `smtp-capture-send`. The Vonage job runs `vonage-sms-verified-send`. The Telegram job runs `telegram-getme-and-send`. The Web Push job runs `web-push-stored-subscription`. The Resend inbound job runs `resend-inbound-signed`. The SES SNS job runs `ses-sns-signed`. A missing secret skips that provider job. A skipped job is not a passed live call.

## Report

Each entry is one scenario: `passed`, `failed`, or `skipped`, plus the reason, duration, provider request ids, and fake/live parity when a scenario ran. The report has no request bodies and no secrets.

## Catalog

`providerLive` is generated from `packages/notivora/test-providers/catalog.ts`. A scenario with a skip reason does not count as live coverage. A landed scenario stays `skipped` until a real run is recorded. ADR 0016 replaces the earlier rule that a scenario with no skip reason was enough for `tested`.

Phase 1 paths:

- `resend-send-delivered`, `resend-send-bounced`, `resend-send-complained` — scenarios exist. Each sends on the Resend fake and on live Resend, then polls `last_event`. A delivered poll also accepts a later `opened` or `clicked` event. `providerLive` stays `skipped: live run not recorded yet` until a real run exists. After that run, set `liveRecorded: true` on those catalog rows and move the paths to the verified limitations list. Svix webhook delivery stays unclaimed.
- `ses-simulator-success`, `ses-simulator-bounce` — scenarios exist. Each sends on the SES fake and on live SES to the mailbox simulator, then asserts the send was accepted. A missing `@aws-sdk/client-sesv2` peer skips SES. `providerLive` stays `skipped: live run not recorded yet` until a real run exists. After that run, set `liveRecorded: true` on those catalog rows and move the paths to the verified limitations list. SNS webhook delivery stays unclaimed.
- `twilio-sms-test-credentials-success`, `twilio-sms-test-credentials-invalid-to` — scenarios exist. Each sends on the Twilio fake and on live Twilio test credentials to magic numbers. Success stores the Twilio `sid`. Invalid-to expects error `21211` and does not retry. `NOTIVORA_PROVIDER_LIVE_TWILIO_TEST=1` is required. `providerLive` stays `skipped: live run not recorded yet` until a real run exists. After that run, set `liveRecorded: true` on those catalog rows and move the paths to the verified limitations list. Live handset delivery, inbound SMS, and WhatsApp stay unclaimed.
- `brevo-sandbox-template-send` — scenario exists. It sends a template id and params on the Brevo fake and on live Brevo with `X-Sib-Sandbox: drop` on the request and in the JSON `headers` object to `notivora-live+<run>@example.com`. Success stores the returned `messageId`. The production adapter does not send that header. `providerLive` stays `skipped: live run not recorded yet` until a real run exists. After that run, set `liveRecorded: true` on that catalog row and move the path to the verified limitations list. Delivery and inbound stay unclaimed.
- `slack-incoming-webhook-send` — scenario exists. It registers a dedicated test webhook on `https://hooks.slack.com/services/`, sends `{ text }` with no `tenantId` on the Slack fake and on live Slack, and asserts HTTP 200 `ok`. Incoming webhooks do not return a message timestamp. List JSON, doctor JSON, and reports omit the webhook URL. `providerLive` stays `skipped: live run not recorded yet` until a real run exists. After that run, set `liveRecorded: true` on that catalog row and move the path to the verified limitations list. Slack inbound stays unclaimed.
- `discord-webhook-send` — scenario exists. It registers a dedicated test webhook on an `https` Discord webhook host, posts `{ content }` with `wait=true` and no `tenantId` on the Discord fake and on live Discord, and asserts HTTP 200 plus a stored message id. List JSON, doctor JSON, and reports omit the webhook URL. `providerLive` stays `skipped: live run not recorded yet` until a real run exists. After that run, set `liveRecorded: true` on that catalog row and move the path to the verified limitations list. Discord inbound stays unclaimed.

Phase 2 paths:

- `smtp-capture-send` — scenario exists. It sends on the SMTP fake and on a capture SMTP server with default sockets, proves STARTTLS or the `smtps` URL scheme, AUTH, and accept, and asserts delivery `sent`. A capture server on `smtp://` must advertise STARTTLS. The suite refuses a host or recipient that is not the configured capture destination. Doctor JSON and reports omit the SMTP URL. `providerLive` stays `skipped: live run not recorded yet` until a real run exists. After that run, set `liveRecorded: true` on that catalog row and move the path to the verified limitations list. SMTP inbound stays unclaimed because SMTP is send-only. Bounce handling stays unclaimed.
- `vonage-sms-verified-send` — scenario exists. It posts to `https://rest.nexmo.com/sms/json` on the Vonage fake and on live Vonage to one verified E.164 number, and asserts delivery `sent` plus a stored provider message id. The suite refuses any other `To`. Doctor JSON and reports omit the API secret. `providerLive` stays `skipped: live run not recorded yet` until a real run exists. After that run, set `liveRecorded: true` on that catalog row and move the path to the verified limitations list. Delivery receipts and inbound SMS stay unclaimed.
- `telegram-getme-and-send` — scenario exists. It calls Telegram `getMe` to prove the dedicated test bot token, stores the known chat id on a subject endpoint the same way a successful `/start` would, sends through NotiVora `sendMessage` on the Telegram fake and on live Telegram, and asserts delivery `sent`. The suite refuses any other chat id. List JSON omits the full chat id. Doctor JSON and reports omit the bot token. `providerLive` stays `skipped: live run not recorded yet` until a real run exists. After that run, set `liveRecorded: true` on that catalog row and move the path to the verified limitations list. That live path covers outbound only. Inbound `/start` and replies stay unclaimed.
- `web-push-stored-subscription` — scenario exists. It stores a maintainer subscription through `pushSubscriptions.put`, sends `{ title, body }` with in-tree VAPID on the Web Push fake and on the live push service, and asserts delivery `sent` on HTTP 2xx. The suite refuses an endpoint host that is not `fcm.googleapis.com`, `android.googleapis.com`, `*.push.services.mozilla.com`, `*.push.apple.com`, or `*.notify.windows.com`. If the push service returns 404 or 410, the suite skips with `subscription expired`. List JSON, doctor JSON, and reports omit the VAPID private key, the subscription auth secret, and the endpoint. `providerLive` stays `skipped: live run not recorded yet` until a real run exists. After that run, set `liveRecorded: true` on that catalog row and move the path to the verified limitations list.
- `resend-inbound-signed` — scenario exists. It sends to `notivora-live+<run>@<NOTIVORA_REPLY_DOMAIN>` on the Resend fake and on live Resend, waits for the real `email.received` webhook on `POST /notivora/webhooks/resend`, and verifies `svix-id`, `svix-timestamp`, and `svix-signature` with the real webhook secret. A locally signed fixture is not a live claim. The public URL must be an HTTPS origin that reaches this suite process on port 8787, and the Resend webhook must post to that origin. Reports omit the webhook secret. `providerLive` stays `skipped: live run not recorded yet` until a real run exists. After that run, set `liveRecorded: true` on that catalog row and move the path to the verified limitations list.
- `ses-sns-signed` — scenario exists. It sends to `bounce@simulator.amazonses.com` on the SES fake and on live SES, waits up to 3 minutes for the real SNS bounce notification on `POST /notivora/webhooks/ses`, matches that bounce to the stored SES `MessageId`, and verifies the signature with the real verifier, including the `sns.<region>.amazonaws.com` certificate host check. `snsVerifier: () => true` is not a live claim. A missing `@aws-sdk/client-sesv2` peer skips SES. The public URL must be an HTTPS origin that reaches this suite process on port 8787, and the SNS HTTPS subscription must post to that origin. Reports omit AWS secrets. `providerLive` stays `skipped: live run not recorded yet` until a real run exists. After that run, set `liveRecorded: true` on that catalog row and move the path to the verified limitations list.

Never claimed:

- `twilio-whatsapp` — sandbox needs a phone join, a 3-day session, and approved templates. There is no WhatsApp live-send scenario.
- `twilio-sms-live-delivery` — needs a real handset and a public webhook. Test credentials cannot stand in.
- `production-inbox-or-phone` — never claimed

## Env keys

Phase 1:

- Resend: `NOTIVORA_RESEND_API_KEY`, `NOTIVORA_EMAIL_FROM`
- SES: `NOTIVORA_SES_REGION`, `NOTIVORA_SES_ACCESS_KEY_ID`, `NOTIVORA_SES_SECRET_ACCESS_KEY`, `NOTIVORA_EMAIL_FROM`
- Twilio SMS test credentials: `NOTIVORA_TWILIO_ACCOUNT_SID`, `NOTIVORA_TWILIO_AUTH_TOKEN`, `NOTIVORA_TWILIO_SMS_FROM`, `NOTIVORA_PROVIDER_LIVE_TWILIO_TEST=1`
- Brevo: `NOTIVORA_BREVO_API_KEY`, `NOTIVORA_EMAIL_FROM`, `NOTIVORA_PROVIDER_LIVE_BREVO_TEMPLATE_ID`
- Slack: `NOTIVORA_PROVIDER_LIVE_SLACK_WEBHOOK_URL`
- Discord: `NOTIVORA_PROVIDER_LIVE_DISCORD_WEBHOOK_URL`

Phase 2:

- SMTP: `NOTIVORA_PROVIDER_LIVE_SMTP_URL`, `NOTIVORA_EMAIL_FROM`, `NOTIVORA_PROVIDER_LIVE_SMTP_TO`
- Vonage: `NOTIVORA_VONAGE_API_KEY`, `NOTIVORA_VONAGE_API_SECRET`, `NOTIVORA_VONAGE_SMS_FROM`, `NOTIVORA_PROVIDER_LIVE_VONAGE_TO`
- Telegram: `NOTIVORA_TELEGRAM_BOT_TOKEN`, `NOTIVORA_TELEGRAM_BOT_USERNAME`, `NOTIVORA_TELEGRAM_WEBHOOK_SECRET`, `NOTIVORA_PROVIDER_LIVE_TELEGRAM_CHAT_ID`
- Web Push: `NOTIVORA_VAPID_PUBLIC_KEY`, `NOTIVORA_VAPID_PRIVATE_KEY`, `NOTIVORA_VAPID_SUBJECT`, `NOTIVORA_PROVIDER_LIVE_WEB_PUSH_SUBSCRIPTION`
- Resend inbound: `NOTIVORA_RESEND_API_KEY`, `NOTIVORA_EMAIL_FROM`, `NOTIVORA_RESEND_WEBHOOK_SECRET`, `NOTIVORA_REPLY_DOMAIN`, `NOTIVORA_PROVIDER_LIVE_PUBLIC_BASE_URL`
- SES SNS: the send secrets plus `NOTIVORA_PROVIDER_LIVE_PUBLIC_BASE_URL`

## Destination allowlists

- Resend: `delivered+<run>@resend.dev`, `bounced+<run>@resend.dev`, `complained+<run>@resend.dev`
- Resend inbound: `notivora-live+<run>@<NOTIVORA_REPLY_DOMAIN>`
- SES: `success@simulator.amazonses.com`, `bounce@simulator.amazonses.com`
- SES SNS: `bounce@simulator.amazonses.com`
- Twilio SMS test credentials: `From` `+15005550006`, success `To` `+15005550006`, invalid `To` `+15005550001`
- Brevo sandbox: `notivora-live+<run>@example.com`; the suite fetch wrapper adds `X-Sib-Sandbox: drop` on the request and in the JSON `headers` object
- Slack: `https://hooks.slack.com/services/`
- Discord: an `https` Discord webhook host on `discord.com` or `discordapp.com` `/api/webhooks/`; the adapter posts with `wait=true`
- SMTP: the host, port, and scheme from `NOTIVORA_PROVIDER_LIVE_SMTP_URL`, and the capture recipient `NOTIVORA_PROVIDER_LIVE_SMTP_TO`
- Vonage SMS: the verified E.164 number in `NOTIVORA_PROVIDER_LIVE_VONAGE_TO`
- Telegram: the known chat id in `NOTIVORA_PROVIDER_LIVE_TELEGRAM_CHAT_ID`
- Web Push: an `https` endpoint on `fcm.googleapis.com`, `android.googleapis.com`, `*.push.services.mozilla.com`, `*.push.apple.com`, or `*.notify.windows.com` from `NOTIVORA_PROVIDER_LIVE_WEB_PUSH_SUBSCRIPTION`

The suite refuses a destination that is not on that scenario's allowlist.

## Fake and live parity

When a scenario exists, the same public `send` path runs on the existing fake and on the live provider. Fake success plus live failure is a product or fake bug. The report lists that parity first.

## What is never claimed

- Production delivery to an arbitrary inbox or phone
- WhatsApp live send
- Twilio live SMS delivery or inbound
- A skipped path as if it had been live-tested
