import { FEATURES } from '../features/catalog.js'
import type { FeatureId } from '../features/ids.js'

export const PROVIDER_IDS = [
  'smtp',
  'resend',
  'ses',
  'brevo',
  'twilio-sms',
  'vonage-sms',
  'twilio-whatsapp',
  'web-push',
  'telegram',
  'slack',
  'discord',
  'actions',
] as const

export type ProviderId = (typeof PROVIDER_IDS)[number]

export function isProviderId(value: string): value is ProviderId {
  return (PROVIDER_IDS as readonly string[]).includes(value)
}

export function secretKeysFor(id: FeatureId): readonly string[] {
  if (!isProviderId(id)) return []
  return FEATURES[id].env.filter((key) => key !== 'NOTIVORA_PUBLIC_BASE_URL')
}

export function requiredSecretKeys(id: ProviderId, features: readonly FeatureId[]): string[] {
  const interactive = features.includes('actions') || features.includes('replies')
  return secretKeysFor(id).filter((key) => {
    if (key === 'NOTIVORA_REPLY_DOMAIN') return (id === 'resend' || id === 'ses') && features.includes('replies')
    if (key === 'NOTIVORA_EMAIL_FROM_NAME') return false
    if (key === 'NOTIVORA_RESEND_WEBHOOK_SECRET') return false
    if (key === 'NOTIVORA_TELEGRAM_BOT_USERNAME') return false
    if (key === 'NOTIVORA_SLACK_SIGNING_SECRET' || key === 'NOTIVORA_DISCORD_PUBLIC_KEY') return interactive
    return true
  })
}

export function providersFor(features: readonly FeatureId[]): ProviderId[] {
  return PROVIDER_IDS.filter((id) => features.includes(id))
}
