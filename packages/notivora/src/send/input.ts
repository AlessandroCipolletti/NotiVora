import { NotivoraError } from '../errors.js'
import { requireSendActions } from '../actions.js'
import type { SqlDriver } from '../storage/driver.js'
import { isSendChannel, usablePhone } from './channels.js'
import {
  SEND_CATEGORIES,
  type SendChannel,
  type SendInput,
  type SendRecipient,
  type SendResult,
} from './types.js'

export function channelNeedsAddress(channel: SendChannel): boolean {
  return channel === 'email' || channel === 'sms' || channel === 'whatsapp'
}

export function missingAddressChannels(channels: SendChannel[], recipient: SendRecipient): SendChannel[] {
  return channels.filter((channel) => {
    if (channel === 'email') return !recipient.email
    if (channel === 'sms' || channel === 'whatsapp') return !usablePhone(recipient.phone)
    return false
  })
}

export function dropMissingAddressChannels(channels: SendChannel[], recipient: SendRecipient): SendChannel[] {
  return channels.filter((channel) => !missingAddressChannels([channel], recipient).includes(channel))
}

export interface NotificationRow {
  id: string
  idempotency_key: string
}

interface DeliveryRow {
  id: string
  notification_id: string
  subject_id: string
  channel: string
  status: string
  next_attempt_at: string
}

export interface SkippedDelivery {
  subjectId: string
  channel: SendChannel
  status: 'skipped'
  code: string
}

export function requireIdempotencyKey(input: SendInput): string {
  if (!input || typeof input !== 'object') {
    throw new NotivoraError('INVALID_INPUT', 'send requires an input object.')
  }
  if (typeof input.idempotencyKey !== 'string' || input.idempotencyKey.trim() === '') {
    throw new NotivoraError('IDEMPOTENCY_KEY_REQUIRED', 'idempotencyKey is required.')
  }
  return input.idempotencyKey.trim()
}

export function requireSendInput(input: SendInput): void {
  requireIdempotencyKey(input)
  if (input.data) {
    for (const [key, value] of Object.entries(input.data)) {
      if (typeof value !== 'string') {
        throw new NotivoraError('INVALID_INPUT', `data.${key} must be a string.`)
      }
    }
  }
  if (input.to) {
    if (typeof input.to.subjectId !== 'string' || input.to.subjectId.trim() === '') {
      throw new NotivoraError('INVALID_INPUT', 'to.subjectId is required.')
    }
    for (const field of ['email', 'phone', 'locale'] as const) {
      if (input.to[field] !== undefined && typeof input.to[field] !== 'string') {
        throw new NotivoraError('INVALID_INPUT', `to.${field} must be a string.`)
      }
    }
  } else if (!input.audience) {
    throw new NotivoraError('INVALID_INPUT', 'to.subjectId is required.')
  }
  if (input.inline) {
    if (input.inline.title !== undefined && typeof input.inline.title !== 'string') {
      throw new NotivoraError('INVALID_INPUT', 'inline.title must be a string.')
    }
    if (input.inline.body !== undefined && typeof input.inline.body !== 'string') {
      throw new NotivoraError('INVALID_INPUT', 'inline.body must be a string.')
    }
  }
  if (!(SEND_CATEGORIES as readonly string[]).includes(input.category)) {
    throw new NotivoraError('INVALID_INPUT', 'category must be security, transactional, or product.')
  }
  if (input.template !== undefined && (typeof input.template !== 'string' || input.template.trim() === '')) {
    throw new NotivoraError('INVALID_INPUT', 'template must be a non-empty string.')
  }
  if (input.template !== undefined && input.inline) {
    throw new NotivoraError('INVALID_INPUT', 'Pass template or inline, not both.')
  }
  if (input.channels) {
    if (input.channels.length === 0) {
      throw new NotivoraError('NO_ROUTE', 'No channel is available. Enable in-app or pass an enabled channel.')
    }
    for (const channel of input.channels) {
      if (!isSendChannel(channel)) {
        throw new NotivoraError('CHANNEL_NOT_ENABLED', `Channel "${String(channel)}" is not enabled.`)
      }
    }
  }
  if (input.sendAt !== undefined && Number.isNaN(Date.parse(input.sendAt))) {
    throw new NotivoraError('INVALID_INPUT', 'sendAt must be an ISO timestamp.')
  }
  requireSendActions(input.actions)
}

function resultStatus(deliveries: Array<{ status: string }>): SendResult['status'] {
  if (deliveries.length === 0) return 'suppressed'
  if (deliveries.every((delivery) => delivery.status === 'sent')) return 'sent'
  if (deliveries.every((delivery) => delivery.status === 'suppressed')) return 'suppressed'
  return 'queued'
}

export async function loadResult(driver: SqlDriver, notificationId: string): Promise<SendResult> {
  const deliveries = await driver.all<DeliveryRow>(
    'SELECT id, notification_id, subject_id, channel, status, next_attempt_at FROM notivora_deliveries WHERE notification_id = ? ORDER BY created_at, id',
    [notificationId],
  )
  const notification = await driver.get<{ data_json: string }>(
    'SELECT data_json FROM notivora_notifications WHERE id = ?',
    [notificationId],
  )
  const skipped = readSkipped(notification?.data_json)
  return {
    notificationId,
    status: resultStatus(deliveries),
    deliveries: [
      ...deliveries.map((delivery) => ({
        id: delivery.id,
        subjectId: delivery.subject_id,
        channel: delivery.channel as SendChannel,
        status: delivery.status,
      })),
      ...skipped.map((delivery) => ({
        id: '',
        subjectId: delivery.subjectId,
        channel: delivery.channel,
        status: delivery.status,
        code: delivery.code,
      })),
    ],
  }
}

function readSkipped(dataJson: string | undefined): SkippedDelivery[] {
  if (!dataJson) return []
  try {
    const parsed = JSON.parse(dataJson) as { skipped?: unknown }
    if (!Array.isArray(parsed.skipped)) return []
    return parsed.skipped.flatMap((row) => {
      if (!row || typeof row !== 'object' || Array.isArray(row)) return []
      const item = row as { subjectId?: unknown; channel?: unknown; status?: unknown; code?: unknown }
      if (typeof item.subjectId !== 'string' || typeof item.channel !== 'string' || typeof item.code !== 'string') {
        return []
      }
      return [
        {
          subjectId: item.subjectId,
          channel: item.channel as SendChannel,
          status: 'skipped' as const,
          code: item.code,
        },
      ]
    })
  } catch {
    return []
  }
}
