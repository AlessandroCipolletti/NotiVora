import type { FeatureId } from '../features/ids.js'
import { FEATURE_DELIVERY_CHANNEL } from '../runtime/channels.js'
import { SEND_CHANNELS, type SendChannel } from './types.js'

export function isSendChannel(value: string): value is SendChannel {
  return (SEND_CHANNELS as readonly string[]).includes(value)
}

export function featureEnablesChannel(features: readonly FeatureId[], channel: SendChannel): boolean {
  return features.some((id) => FEATURE_DELIVERY_CHANNEL[id] === channel)
}

export function usablePhone(phone: string | undefined): string | undefined {
  const value = phone?.replace(/[\r\n]/g, '').trim()
  return value ? value : undefined
}

export function addressFor(channel: SendChannel, to: { subjectId: string; email?: string; phone?: string }): string | null {
  if (channel === 'email') return to.email ?? null
  if (channel === 'sms' || channel === 'whatsapp') return usablePhone(to.phone) ?? null
  if (channel === 'in_app') return to.subjectId
  return null
}
