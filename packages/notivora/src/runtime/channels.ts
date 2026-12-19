import type { FeatureId } from '../features/ids.js'

export const FEATURE_DELIVERY_CHANNEL: Partial<Record<FeatureId, string>> = {
  'in-app': 'in_app',
  smtp: 'email',
  resend: 'email',
  ses: 'email',
  brevo: 'email',
  'twilio-sms': 'sms',
  'vonage-sms': 'sms',
  'twilio-whatsapp': 'whatsapp',
  'web-push': 'web_push',
  telegram: 'telegram',
  slack: 'slack',
  discord: 'discord',
}

export function channelsFor(features: readonly FeatureId[]): Set<string> {
  const channels = new Set<string>()
  for (const id of features) {
    const channel = FEATURE_DELIVERY_CHANNEL[id]
    if (channel) channels.add(channel)
  }
  return channels
}

export function removedChannels(before: readonly FeatureId[], after: readonly FeatureId[]): string[] {
  const next = channelsFor(after)
  return [...channelsFor(before)].filter((channel) => !next.has(channel))
}
