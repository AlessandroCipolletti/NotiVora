const SECRET_ENV = [
  'NOTIVORA_DATABASE_URL',
  'NOTIVORA_CONFIG_SECRET',
  'NOTIVORA_UNSUBSCRIBE_SECRET',
  'NOTIVORA_ACTION_SECRET',
  'NOTIVORA_SMTP_URL',
  'NOTIVORA_RESEND_API_KEY',
  'NOTIVORA_RESEND_WEBHOOK_SECRET',
  'NOTIVORA_SES_ACCESS_KEY_ID',
  'NOTIVORA_SES_SECRET_ACCESS_KEY',
  'NOTIVORA_BREVO_API_KEY',
  'NOTIVORA_TWILIO_ACCOUNT_SID',
  'NOTIVORA_TWILIO_AUTH_TOKEN',
  'NOTIVORA_VONAGE_API_KEY',
  'NOTIVORA_VONAGE_API_SECRET',
  'NOTIVORA_VAPID_PRIVATE_KEY',
  'NOTIVORA_TELEGRAM_BOT_TOKEN',
  'NOTIVORA_TELEGRAM_WEBHOOK_SECRET',
  'NOTIVORA_SLACK_SIGNING_SECRET',
  'NOTIVORA_DISCORD_PUBLIC_KEY',
] as const

/** Values that must never appear in MCP output. */
export function secretNeedles(env: NodeJS.ProcessEnv): string[] {
  const needles: string[] = []
  for (const key of SECRET_ENV) {
    const value = env[key]
    if (typeof value === 'string' && value.trim().length >= 4) needles.push(value.trim())
  }
  const databaseUrl = env.NOTIVORA_DATABASE_URL
  if (typeof databaseUrl === 'string') {
    const match = /\/\/(?:[^:/?#]+):([^@/?#]+)@/.exec(databaseUrl)
    const password = match?.[1]
    if (password && password.length >= 3) {
      try {
        needles.push(decodeURIComponent(password))
      } catch {
        needles.push(password)
      }
    }
  }
  return needles
}

/** Replaces known secrets with a fixed marker. Does not print the needle. */
export function scrubSecrets(text: string, env: NodeJS.ProcessEnv): string {
  let out = text
  for (const needle of secretNeedles(env)) {
    if (needle.length < 3) continue
    out = out.split(needle).join('[redacted]')
  }
  return out
}
