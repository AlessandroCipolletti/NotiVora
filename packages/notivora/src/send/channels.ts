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

export function normalizePhone(phone: string | undefined): string | undefined {
  const value = usablePhone(phone)
  if (!value) return undefined
  const plus = value.startsWith('+')
  const digits = value.replace(/\D/g, '')
  if (!digits) return undefined
  return plus ? `+${digits}` : digits
}

export function phonesMatch(left: string | undefined, right: string | undefined): boolean {
  const a = usablePhone(left)?.replace(/\D/g, '') ?? ''
  const b = usablePhone(right)?.replace(/\D/g, '') ?? ''
  return a.length > 0 && a === b
}

export function addressFor(channel: SendChannel, to: { subjectId: string; email?: string; phone?: string }): string | null {
  if (channel === 'email') return to.email ?? null
  if (channel === 'sms') return usablePhone(to.phone) ?? null
  if (channel === 'whatsapp') {
    const phone = usablePhone(to.phone)
    if (!phone) return null
    return phone.toLowerCase().startsWith('whatsapp:') ? usablePhone(phone.slice('whatsapp:'.length)) ?? null : phone
  }
  if (channel === 'in_app') return to.subjectId
  return null
}
