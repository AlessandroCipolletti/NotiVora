const SECRET_ENV_KEYS = [
  'NOTIVORA_RESEND_API_KEY',
  'NOTIVORA_RESEND_WEBHOOK_SECRET',
  'NOTIVORA_SES_ACCESS_KEY_ID',
  'NOTIVORA_SES_SECRET_ACCESS_KEY',
  'NOTIVORA_BREVO_API_KEY',
  'NOTIVORA_SMTP_URL',
  'NOTIVORA_PROVIDER_LIVE_SMTP_URL',
  'NOTIVORA_PROVIDER_LIVE_SMTP_TO',
  'NOTIVORA_TWILIO_ACCOUNT_SID',
  'NOTIVORA_TWILIO_AUTH_TOKEN',
  'NOTIVORA_VONAGE_API_KEY',
  'NOTIVORA_VONAGE_API_SECRET',
  'NOTIVORA_TELEGRAM_BOT_TOKEN',
  'NOTIVORA_TELEGRAM_WEBHOOK_SECRET',
  'NOTIVORA_SLACK_SIGNING_SECRET',
  'NOTIVORA_PROVIDER_LIVE_SLACK_WEBHOOK_URL',
  'NOTIVORA_DISCORD_PUBLIC_KEY',
  'NOTIVORA_PROVIDER_LIVE_DISCORD_WEBHOOK_URL',
  'NOTIVORA_VAPID_PRIVATE_KEY',
  'NOTIVORA_PROVIDER_LIVE_WEB_PUSH_SUBSCRIPTION',
  'NOTIVORA_PROVIDER_LIVE_VONAGE_TO',
  'NOTIVORA_PROVIDER_LIVE_TELEGRAM_CHAT_ID',
] as const

export function loadEnvFile(text: string, env: NodeJS.ProcessEnv): void {
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const body = trimmed.startsWith('export ') ? trimmed.slice('export '.length) : trimmed
    const eq = body.indexOf('=')
    if (eq === -1) continue
    const name = body.slice(0, eq).trim()
    let value = body.slice(eq + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    if (name && env[name] === undefined) env[name] = value
  }
}

export function envValue(env: NodeJS.ProcessEnv, name: string): string {
  return env[name]?.trim() ?? ''
}

export function missingRequires(requires: readonly string[], env: NodeJS.ProcessEnv): string[] {
  return requires.filter((name) => envValue(env, name) === '')
}

export function collectSecrets(env: NodeJS.ProcessEnv): string[] {
  const values: string[] = []
  for (const key of SECRET_ENV_KEYS) {
    const value = envValue(env, key)
    if (value) values.push(value)
  }
  const subscription = parseWebPushLiveSubscription(envValue(env, 'NOTIVORA_PROVIDER_LIVE_WEB_PUSH_SUBSCRIPTION'))
  if (subscription) {
    values.push(subscription.endpoint, subscription.keys.p256dh, subscription.keys.auth)
  }
  return values
}

export function redact(text: string, secrets: readonly string[] = []): string {
  let next = text
  for (const secret of secrets) {
    if (secret) next = next.split(secret).join('[redacted]')
  }
  return next
    .replace(/\bre_[A-Za-z0-9_]+/g, '[redacted]')
    .replace(/\bwhsec_[A-Za-z0-9+/=_-]+/g, '[redacted]')
    .replace(/\bxkeysib-[A-Za-z0-9_-]+/g, '[redacted]')
    .replace(/\bAC[a-zA-Z0-9]{32}\b/g, '[redacted]')
    .replace(/https:\/\/hooks\.slack\.com\/[^\s"'\\]+/gi, 'https://hooks.slack.com/[redacted]')
    .replace(/https?:\/\/(?:(?:canary|ptb)\.)?discord(?:app)?\.com\/api\/webhooks\/[^\s"'\\]+/gi, 'https://discord.com/api/webhooks/[redacted]')
    .replace(/\bsmtps?:\/\/[^\s"'\\]+/gi, 'smtp://[redacted]')
    .replace(/https:\/\/api\.telegram\.org\/bot[^/\s"'\\]+/gi, 'https://api.telegram.org/bot[redacted]')
    .replace(/\b\d{5,}:[A-Za-z0-9_-]{20,}\b/g, '[redacted]')
    .replace(/https:\/\/(?:fcm\.googleapis\.com|android\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9.-]+\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9.-]+\.push\.apple\.com|[a-z0-9.-]+\.notify\.windows\.com)\/[^\s"'\\]+/gi, 'https://push.example/[redacted]')
    .replace(/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, '[redacted]')
}

export function assertResendLiveDestination(value: string, event: 'delivered' | 'bounced' | 'complained'): void {
  if (!new RegExp(`^${event}\\+[A-Za-z0-9]+@resend\\.dev$`).test(value)) {
    throw new Error('refusing a destination that is not on the scenario allowlist')
  }
}

export function isResendReplyDomain(value: string): boolean {
  return /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/.test(value)
}

export function resendInboundRecipient(replyDomain: string, runId: string): string {
  return `notivora-live+${runId}@${replyDomain}`
}

export function assertResendInboundDestination(value: string, replyDomain: string): void {
  if (!isResendReplyDomain(replyDomain)) {
    throw new Error('refusing a destination that is not on the scenario allowlist')
  }
  if (!new RegExp(`^notivora-live\\+[A-Za-z0-9]+@${replyDomain.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`).test(value)) {
    throw new Error('refusing a destination that is not on the scenario allowlist')
  }
}

export function isResendLivePublicBaseUrl(value: string): boolean {
  try {
    const parsed = new URL(value)
    if (parsed.protocol !== 'https:') return false
    if (parsed.username || parsed.password) return false
    if (parsed.pathname !== '/' && parsed.pathname !== '') return false
    if (parsed.search || parsed.hash) return false
    const host = parsed.hostname.toLowerCase()
    if (isUnreachableLiveHost(host)) return false
    return Boolean(host)
  } catch {
    return false
  }
}

function isUnreachableLiveHost(host: string): boolean {
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '0.0.0.0' || host.endsWith('.localhost')) {
    return true
  }
  return /^(?:10\.|192\.168\.|169\.254\.|127\.|0\.|172\.(?:1[6-9]|2\d|3[0-1])\.)/.test(host)
}

export function assertResendLivePublicBaseUrl(value: string): void {
  if (!isResendLivePublicBaseUrl(value)) {
    throw new Error('refusing a public webhook URL that Resend cannot reach')
  }
}

export function isLivePublicBaseUrl(value: string): boolean {
  return isResendLivePublicBaseUrl(value)
}

export function assertLivePublicBaseUrl(value: string): void {
  if (!isLivePublicBaseUrl(value)) {
    throw new Error('refusing a public webhook URL that the provider cannot reach')
  }
}

export function assertSesLiveDestination(value: string, kind: 'success' | 'bounce'): void {
  if (value !== `${kind}@simulator.amazonses.com`) {
    throw new Error('refusing a destination that is not on the scenario allowlist')
  }
}

export function assertTwilioMagicDestination(value: string, kind: 'success' | 'invalid-to'): void {
  const expected = kind === 'success' ? '+15005550006' : '+15005550001'
  if (value !== expected) {
    throw new Error('refusing a destination that is not on the scenario allowlist')
  }
}

export function assertTwilioMagicFrom(value: string): void {
  if (value !== '+15005550006') {
    throw new Error('refusing a Twilio From number that is not the test magic number')
  }
}

export function assertBrevoLiveDestination(value: string): void {
  if (!/^notivora-live\+[A-Za-z0-9]+@example\.com$/.test(value)) {
    throw new Error('refusing a destination that is not on the scenario allowlist')
  }
}

export function isTelegramChatId(value: string): boolean {
  return /^-?[1-9][0-9]{0,19}$/.test(value)
}

export function isTelegramBotToken(value: string): boolean {
  return /^\d+:[A-Za-z0-9_-]{8,}$/.test(value)
}

export function isTelegramBotUsername(value: string): boolean {
  return /^[A-Za-z0-9_]{5,32}$/.test(value.replace(/^@/, ''))
}

export function isTelegramWebhookSecret(value: string): boolean {
  return /^[A-Za-z0-9_-]{1,256}$/.test(value)
}

export function assertTelegramLiveChatId(value: string, allowed: string): void {
  if (!isTelegramChatId(value) || !isTelegramChatId(allowed) || value !== allowed) {
    throw new Error('refusing a destination that is not on the scenario allowlist')
  }
}

export interface WebPushLiveSubscription {
  endpoint: string
  keys: { p256dh: string; auth: string }
}

function decodeBase64Url(value: string): Buffer {
  const trimmed = value.trim()
  if (!trimmed) return Buffer.alloc(0)
  return Buffer.from(trimmed, 'base64url')
}

export function isVapidPublicKey(value: string): boolean {
  const decoded = decodeBase64Url(value)
  return decoded.length === 65 && decoded[0] === 0x04
}

export function isVapidPrivateKey(value: string): boolean {
  return decodeBase64Url(value).length === 32
}

export function isWebPushLiveHost(hostname: string): boolean {
  const host = hostname.toLowerCase()
  return (
    host === 'fcm.googleapis.com' ||
    host === 'android.googleapis.com' ||
    host === 'updates.push.services.mozilla.com' ||
    host.endsWith('.push.services.mozilla.com') ||
    host === 'web.push.apple.com' ||
    host.endsWith('.push.apple.com') ||
    host.endsWith('.notify.windows.com')
  )
}

export function isWebPushLiveEndpoint(value: string): boolean {
  try {
    const parsed = new URL(value)
    if (parsed.protocol !== 'https:') return false
    if (parsed.username || parsed.password) return false
    return isWebPushLiveHost(parsed.hostname)
  } catch {
    return false
  }
}

export function parseWebPushLiveSubscription(raw: string): WebPushLiveSubscription | null {
  if (!raw.trim()) return null
  try {
    const parsed = JSON.parse(raw) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } }
    const endpoint = typeof parsed.endpoint === 'string' ? parsed.endpoint.trim() : ''
    const p256dh = typeof parsed.keys?.p256dh === 'string' ? parsed.keys.p256dh.trim() : ''
    const auth = typeof parsed.keys?.auth === 'string' ? parsed.keys.auth.trim() : ''
    const publicKey = decodeBase64Url(p256dh)
    const authSecret = decodeBase64Url(auth)
    if (!endpoint || publicKey.length !== 65 || publicKey[0] !== 0x04 || authSecret.length !== 16) return null
    return { endpoint, keys: { p256dh, auth } }
  } catch {
    return null
  }
}

export function assertWebPushLiveEndpoint(value: string): void {
  if (!isWebPushLiveEndpoint(value)) {
    throw new Error('refusing a destination that is not on the scenario allowlist')
  }
}

const DISCORD_LIVE_HOSTS = new Set([
  'discord.com',
  'discordapp.com',
  'canary.discord.com',
  'ptb.discord.com',
  'canary.discordapp.com',
  'ptb.discordapp.com',
])

export function isDiscordLiveWebhook(value: string): boolean {
  try {
    const parsed = new URL(value)
    if (parsed.protocol !== 'https:') return false
    if (parsed.username || parsed.password) return false
    if (!DISCORD_LIVE_HOSTS.has(parsed.hostname.toLowerCase())) return false
    const parts = parsed.pathname.split('/').filter(Boolean)
    return parts.length >= 4 && parts[0] === 'api' && parts[1] === 'webhooks' && Boolean(parts[2]) && Boolean(parts[3])
  } catch {
    return false
  }
}

export function assertDiscordLiveWebhook(value: string): void {
  if (!isDiscordLiveWebhook(value)) {
    throw new Error('refusing a Discord webhook that is not an https Discord webhook host')
  }
}

export function isSlackLiveWebhook(value: string): boolean {
  if (!value.startsWith('https://hooks.slack.com/services/')) return false
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'https:' && parsed.hostname === 'hooks.slack.com' && parsed.pathname.startsWith('/services/')
  } catch {
    return false
  }
}

export function assertSlackLiveWebhook(value: string): void {
  if (!isSlackLiveWebhook(value)) {
    throw new Error('refusing a Slack webhook that is not on hooks.slack.com')
  }
}

export function isSmtpLiveUrl(value: string): boolean {
  try {
    const parsed = new URL(value)
    const protocol = parsed.protocol.replace(':', '').toLowerCase()
    if (protocol !== 'smtp' && protocol !== 'smtps') return false
    if (!parsed.hostname) return false
    const port = parsed.port ? Number(parsed.port) : protocol === 'smtps' ? 465 : 587
    return Number.isInteger(port) && port > 0
  } catch {
    return false
  }
}

export function smtpLiveTarget(value: string): {
  host: string
  port: number
  secure: boolean
  username: string
  password: string
} {
  if (!isSmtpLiveUrl(value)) {
    throw new Error('refusing an SMTP URL that is not a capture smtp or smtps URL')
  }
  const parsed = new URL(value)
  const secure = parsed.protocol.replace(':', '').toLowerCase() === 'smtps'
  let username = ''
  let password = ''
  try {
    username = decodeURIComponent(parsed.username)
  } catch {
    username = ''
  }
  try {
    password = decodeURIComponent(parsed.password)
  } catch {
    password = ''
  }
  return {
    host: parsed.hostname,
    port: parsed.port ? Number(parsed.port) : secure ? 465 : 587,
    secure,
    username,
    password,
  }
}

export function assertSmtpLiveUrl(value: string): void {
  if (!isSmtpLiveUrl(value)) {
    throw new Error('refusing an SMTP URL that is not a capture smtp or smtps URL')
  }
}

export function assertSmtpLiveDestination(value: string, expected: string): void {
  if (!looksLikeEmail(expected) || value !== expected) {
    throw new Error('refusing a destination that is not on the scenario allowlist')
  }
}

export function assertSmtpCaptureHost(
  options: { host: string; port: number; secure: boolean },
  allowed: { host: string; port: number; secure: boolean },
): void {
  if (
    options.host.toLowerCase() !== allowed.host.toLowerCase() ||
    options.port !== allowed.port ||
    options.secure !== allowed.secure
  ) {
    throw new Error('refusing an SMTP host that is not the capture server')
  }
}

export function isE164(value: string): boolean {
  return /^\+[1-9]\d{7,14}$/.test(value)
}

export function assertVonageLiveDestination(value: string, expected: string): void {
  if (!isE164(expected) || value !== expected) {
    throw new Error('refusing a destination that is not on the scenario allowlist')
  }
}

export function assertAllowlistedDestination(
  value: string,
  allowlist: readonly string[] | ((candidate: string) => boolean),
): void {
  const allowed =
    typeof allowlist === 'function'
      ? allowlist(value)
      : allowlist.some((entry) => matchesAllowlist(value, entry))
  if (!allowed) {
    throw new Error('refusing a destination that is not on the scenario allowlist')
  }
}

function matchesAllowlist(value: string, entry: string): boolean {
  if (!entry.includes('*')) return value === entry
  const escaped = entry.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')
  return new RegExp(`^${escaped}$`, 'i').test(value)
}

function looksLikeEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
}

export function invalidSecretReason(env: NodeJS.ProcessEnv, keys: readonly string[] = []): string | null {
  const wanted = new Set(keys)
  const check = (name: string): boolean => wanted.size === 0 || wanted.has(name)

  const resendKey = envValue(env, 'NOTIVORA_RESEND_API_KEY')
  if (check('NOTIVORA_RESEND_API_KEY') && resendKey && !resendKey.startsWith('re_')) {
    return 'NOTIVORA_RESEND_API_KEY is present but invalid'
  }
  const emailFrom = envValue(env, 'NOTIVORA_EMAIL_FROM')
  if (check('NOTIVORA_EMAIL_FROM') && emailFrom && !looksLikeEmail(emailFrom)) {
    return 'NOTIVORA_EMAIL_FROM is present but invalid'
  }
  const sesRegion = envValue(env, 'NOTIVORA_SES_REGION')
  if (check('NOTIVORA_SES_REGION') && sesRegion && !/^[a-z]{2}(?:-gov)?-[a-z]+-\d$/.test(sesRegion)) {
    return 'NOTIVORA_SES_REGION is present but invalid'
  }
  const sesAccessKey = envValue(env, 'NOTIVORA_SES_ACCESS_KEY_ID')
  if (check('NOTIVORA_SES_ACCESS_KEY_ID') && sesAccessKey && !/^(?:AKIA|ASIA)[A-Z0-9]{16}$/.test(sesAccessKey)) {
    return 'NOTIVORA_SES_ACCESS_KEY_ID is present but invalid'
  }
  const sesSecret = envValue(env, 'NOTIVORA_SES_SECRET_ACCESS_KEY')
  if (check('NOTIVORA_SES_SECRET_ACCESS_KEY') && sesSecret && sesSecret.length < 16) {
    return 'NOTIVORA_SES_SECRET_ACCESS_KEY is present but invalid'
  }
  const twilioSid = envValue(env, 'NOTIVORA_TWILIO_ACCOUNT_SID')
  if (check('NOTIVORA_TWILIO_ACCOUNT_SID') && twilioSid && !/^AC[a-zA-Z0-9]{32}$/.test(twilioSid)) {
    return 'NOTIVORA_TWILIO_ACCOUNT_SID is present but invalid'
  }
  const twilioToken = envValue(env, 'NOTIVORA_TWILIO_AUTH_TOKEN')
  if (check('NOTIVORA_TWILIO_AUTH_TOKEN') && twilioToken && !/^[a-fA-F0-9]{32}$/.test(twilioToken)) {
    return 'NOTIVORA_TWILIO_AUTH_TOKEN is present but invalid'
  }
  const twilioTest = envValue(env, 'NOTIVORA_PROVIDER_LIVE_TWILIO_TEST')
  if (check('NOTIVORA_PROVIDER_LIVE_TWILIO_TEST') && twilioTest && twilioTest !== '1') {
    return 'NOTIVORA_PROVIDER_LIVE_TWILIO_TEST is present but invalid'
  }
  const twilioFrom = envValue(env, 'NOTIVORA_TWILIO_SMS_FROM')
  if (check('NOTIVORA_TWILIO_SMS_FROM') && twilioFrom && twilioFrom !== '+15005550006') {
    return 'NOTIVORA_TWILIO_SMS_FROM is present but invalid'
  }
  const slack = envValue(env, 'NOTIVORA_PROVIDER_LIVE_SLACK_WEBHOOK_URL')
  if (check('NOTIVORA_PROVIDER_LIVE_SLACK_WEBHOOK_URL') && slack && !isSlackLiveWebhook(slack)) {
    return 'NOTIVORA_PROVIDER_LIVE_SLACK_WEBHOOK_URL is present but invalid'
  }
  const discord = envValue(env, 'NOTIVORA_PROVIDER_LIVE_DISCORD_WEBHOOK_URL')
  if (check('NOTIVORA_PROVIDER_LIVE_DISCORD_WEBHOOK_URL') && discord && !isDiscordLiveWebhook(discord)) {
    return 'NOTIVORA_PROVIDER_LIVE_DISCORD_WEBHOOK_URL is present but invalid'
  }
  const smtp = envValue(env, 'NOTIVORA_PROVIDER_LIVE_SMTP_URL')
  if (
    check('NOTIVORA_PROVIDER_LIVE_SMTP_URL') &&
    smtp &&
    (!isSmtpLiveUrl(smtp) || smtpLiveTarget(smtp).username === '' || smtpLiveTarget(smtp).password === '')
  ) {
    return 'NOTIVORA_PROVIDER_LIVE_SMTP_URL is present but invalid'
  }
  const smtpTo = envValue(env, 'NOTIVORA_PROVIDER_LIVE_SMTP_TO')
  if (check('NOTIVORA_PROVIDER_LIVE_SMTP_TO') && smtpTo && !looksLikeEmail(smtpTo)) {
    return 'NOTIVORA_PROVIDER_LIVE_SMTP_TO is present but invalid'
  }
  const vonageKey = envValue(env, 'NOTIVORA_VONAGE_API_KEY')
  if (check('NOTIVORA_VONAGE_API_KEY') && vonageKey && vonageKey.length < 4) {
    return 'NOTIVORA_VONAGE_API_KEY is present but invalid'
  }
  const vonageSecret = envValue(env, 'NOTIVORA_VONAGE_API_SECRET')
  if (check('NOTIVORA_VONAGE_API_SECRET') && vonageSecret && vonageSecret.length < 8) {
    return 'NOTIVORA_VONAGE_API_SECRET is present but invalid'
  }
  const vonageTo = envValue(env, 'NOTIVORA_PROVIDER_LIVE_VONAGE_TO')
  if (check('NOTIVORA_PROVIDER_LIVE_VONAGE_TO') && vonageTo && !isE164(vonageTo)) {
    return 'NOTIVORA_PROVIDER_LIVE_VONAGE_TO is present but invalid'
  }
  const telegramToken = envValue(env, 'NOTIVORA_TELEGRAM_BOT_TOKEN')
  if (check('NOTIVORA_TELEGRAM_BOT_TOKEN') && telegramToken && !isTelegramBotToken(telegramToken)) {
    return 'NOTIVORA_TELEGRAM_BOT_TOKEN is present but invalid'
  }
  const telegramUsername = envValue(env, 'NOTIVORA_TELEGRAM_BOT_USERNAME')
  if (check('NOTIVORA_TELEGRAM_BOT_USERNAME') && telegramUsername && !isTelegramBotUsername(telegramUsername)) {
    return 'NOTIVORA_TELEGRAM_BOT_USERNAME is present but invalid'
  }
  const telegramWebhook = envValue(env, 'NOTIVORA_TELEGRAM_WEBHOOK_SECRET')
  if (check('NOTIVORA_TELEGRAM_WEBHOOK_SECRET') && telegramWebhook && !isTelegramWebhookSecret(telegramWebhook)) {
    return 'NOTIVORA_TELEGRAM_WEBHOOK_SECRET is present but invalid'
  }
  const telegramChat = envValue(env, 'NOTIVORA_PROVIDER_LIVE_TELEGRAM_CHAT_ID')
  if (check('NOTIVORA_PROVIDER_LIVE_TELEGRAM_CHAT_ID') && telegramChat && !isTelegramChatId(telegramChat)) {
    return 'NOTIVORA_PROVIDER_LIVE_TELEGRAM_CHAT_ID is present but invalid'
  }
  const vapidSubject = envValue(env, 'NOTIVORA_VAPID_SUBJECT')
  if (check('NOTIVORA_VAPID_SUBJECT') && vapidSubject && (!vapidSubject.startsWith('mailto:') || vapidSubject.length <= 'mailto:'.length)) {
    return 'NOTIVORA_VAPID_SUBJECT is present but invalid'
  }
  const vapidPublic = envValue(env, 'NOTIVORA_VAPID_PUBLIC_KEY')
  if (check('NOTIVORA_VAPID_PUBLIC_KEY') && vapidPublic && !isVapidPublicKey(vapidPublic)) {
    return 'NOTIVORA_VAPID_PUBLIC_KEY is present but invalid'
  }
  const vapidPrivate = envValue(env, 'NOTIVORA_VAPID_PRIVATE_KEY')
  if (check('NOTIVORA_VAPID_PRIVATE_KEY') && vapidPrivate && !isVapidPrivateKey(vapidPrivate)) {
    return 'NOTIVORA_VAPID_PRIVATE_KEY is present but invalid'
  }
  const webPushSubscription = envValue(env, 'NOTIVORA_PROVIDER_LIVE_WEB_PUSH_SUBSCRIPTION')
  if (check('NOTIVORA_PROVIDER_LIVE_WEB_PUSH_SUBSCRIPTION') && webPushSubscription) {
    const parsed = parseWebPushLiveSubscription(webPushSubscription)
    if (!parsed || !isWebPushLiveEndpoint(parsed.endpoint)) {
      return 'NOTIVORA_PROVIDER_LIVE_WEB_PUSH_SUBSCRIPTION is present but invalid'
    }
  }
  const webhookSecret = envValue(env, 'NOTIVORA_RESEND_WEBHOOK_SECRET')
  if (check('NOTIVORA_RESEND_WEBHOOK_SECRET') && webhookSecret && !webhookSecret.startsWith('whsec_')) {
    return 'NOTIVORA_RESEND_WEBHOOK_SECRET is present but invalid'
  }
  const replyDomain = envValue(env, 'NOTIVORA_REPLY_DOMAIN')
  if (check('NOTIVORA_REPLY_DOMAIN') && replyDomain && !isResendReplyDomain(replyDomain)) {
    return 'NOTIVORA_REPLY_DOMAIN is present but invalid'
  }
  const publicBase = envValue(env, 'NOTIVORA_PROVIDER_LIVE_PUBLIC_BASE_URL')
  if (check('NOTIVORA_PROVIDER_LIVE_PUBLIC_BASE_URL') && publicBase && !isResendLivePublicBaseUrl(publicBase)) {
    return 'NOTIVORA_PROVIDER_LIVE_PUBLIC_BASE_URL is present but invalid'
  }
  const brevoKey = envValue(env, 'NOTIVORA_BREVO_API_KEY')
  if (check('NOTIVORA_BREVO_API_KEY') && brevoKey && !brevoKey.startsWith('xkeysib-')) {
    return 'NOTIVORA_BREVO_API_KEY is present but invalid'
  }
  const brevoTemplate = envValue(env, 'NOTIVORA_PROVIDER_LIVE_BREVO_TEMPLATE_ID')
  if (check('NOTIVORA_PROVIDER_LIVE_BREVO_TEMPLATE_ID') && brevoTemplate && !/^[1-9][0-9]*$/.test(brevoTemplate)) {
    return 'NOTIVORA_PROVIDER_LIVE_BREVO_TEMPLATE_ID is present but invalid'
  }
  return null
}
