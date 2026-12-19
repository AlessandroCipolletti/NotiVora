import { randomUUID } from 'node:crypto'
import { NotivoraError } from '../errors.js'
import type { FeatureId } from '../features/ids.js'
import { withDriver } from '../runtime/config-store.js'
import type { SqlDriver } from '../storage/driver.js'
import { addressFor, featureEnablesChannel, isSendChannel } from './channels.js'
import {
  SEND_CATEGORIES,
  type SendChannel,
  type SendInput,
  type SendResult,
  type TransportAdapter,
} from './types.js'

interface NotificationRow {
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

function nowIso(): string {
  return new Date().toISOString()
}

function requireIdempotencyKey(input: SendInput): string {
  if (!input || typeof input !== 'object') {
    throw new NotivoraError('INVALID_INPUT', 'send requires an input object.')
  }
  if (typeof input.idempotencyKey !== 'string' || input.idempotencyKey.trim() === '') {
    throw new NotivoraError('IDEMPOTENCY_KEY_REQUIRED', 'idempotencyKey is required.')
  }
  return input.idempotencyKey.trim()
}

function requireSendInput(input: SendInput): void {
  requireIdempotencyKey(input)
  if (input.data) {
    for (const [key, value] of Object.entries(input.data)) {
      if (typeof value !== 'string') {
        throw new NotivoraError('INVALID_INPUT', `data.${key} must be a string.`)
      }
    }
  }
  if (!input.to || typeof input.to.subjectId !== 'string' || input.to.subjectId.trim() === '') {
    throw new NotivoraError('INVALID_INPUT', 'to.subjectId is required.')
  }
  if (!(SEND_CATEGORIES as readonly string[]).includes(input.category)) {
    throw new NotivoraError('INVALID_INPUT', 'category must be security, transactional, or product.')
  }
  if ('template' in input) {
    throw new NotivoraError('INVALID_INPUT', 'template is not accepted until step 12. Pass inline copy.')
  }
  if (input.channels) {
    for (const channel of input.channels) {
      if (!isSendChannel(channel)) {
        throw new NotivoraError('CHANNEL_NOT_ENABLED', `Channel "${String(channel)}" is not enabled.`)
      }
    }
  }
  if (input.sendAt !== undefined && Number.isNaN(Date.parse(input.sendAt))) {
    throw new NotivoraError('INVALID_INPUT', 'sendAt must be an ISO timestamp.')
  }
}

function resultStatus(deliveries: Array<{ status: string }>): SendResult['status'] {
  if (deliveries.length === 0) return 'suppressed'
  if (deliveries.every((delivery) => delivery.status === 'sent')) return 'sent'
  if (deliveries.every((delivery) => delivery.status === 'suppressed')) return 'suppressed'
  return 'queued'
}

async function loadResult(driver: SqlDriver, notificationId: string): Promise<SendResult> {
  const deliveries = await driver.all<DeliveryRow>(
    'SELECT id, notification_id, subject_id, channel, status, next_attempt_at FROM notivora_deliveries WHERE notification_id = ? ORDER BY created_at, id',
    [notificationId],
  )
  return {
    notificationId,
    status: resultStatus(deliveries),
    deliveries: deliveries.map((delivery) => ({
      id: delivery.id,
      subjectId: delivery.subject_id,
      channel: delivery.channel as SendChannel,
      status: delivery.status,
    })),
  }
}

function resolveChannels(input: SendInput, features: readonly FeatureId[]): SendChannel[] {
  if (input.channels && input.channels.length > 0) {
    for (const channel of input.channels) {
      if (!featureEnablesChannel(features, channel)) {
        throw new NotivoraError('CHANNEL_NOT_ENABLED', `Channel "${channel}" is not enabled.`)
      }
    }
    return [...new Set(input.channels)]
  }
  if (features.includes('in-app')) return ['in_app']
  throw new NotivoraError('NO_ROUTE', 'No channel is available. Enable in-app or pass an enabled channel.')
}

export async function sendNotification(options: {
  databaseUrl: string
  input: SendInput
  features: readonly FeatureId[]
  transport?: TransportAdapter
}): Promise<SendResult> {
  const idempotencyKey = requireIdempotencyKey(options.input)
  const createdAt = nowIso()
  const nextAttemptAt = options.input.sendAt ?? createdAt

  const stored = await withDriver(options.databaseUrl, async (driver) => {
    const existing = await driver.get<NotificationRow>(
      'SELECT id, idempotency_key FROM notivora_notifications WHERE idempotency_key = ?',
      [idempotencyKey],
    )
    if (existing) return { notificationId: existing.id, replay: true }

    requireSendInput(options.input)
    const channels = resolveChannels(options.input, options.features)
    const notificationId = randomUUID()
    try {
      await driver.transaction(async (tx) => {
        await tx.run(
          `INSERT INTO notivora_notifications
            (id, idempotency_key, category, template_id, data_json, actor_subject_id, tenant_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            notificationId,
            idempotencyKey,
            options.input.category,
            null,
            JSON.stringify({
              data: options.input.data ?? {},
              inline: options.input.inline ?? {},
            }),
            options.input.actorSubjectId ?? null,
            options.input.tenantId ?? null,
            createdAt,
          ],
        )
        for (const channel of channels) {
          await tx.run(
            `INSERT INTO notivora_deliveries
              (id, notification_id, subject_id, channel, address, status, attempts, next_attempt_at, created_at)
             VALUES (?, ?, ?, ?, ?, 'queued', 0, ?, ?)`,
            [
              randomUUID(),
              notificationId,
              options.input.to.subjectId,
              channel,
              addressFor(channel, options.input.to),
              nextAttemptAt,
              createdAt,
            ],
          )
        }
      })
    } catch (error) {
      const replay = await driver.get<NotificationRow>(
        'SELECT id, idempotency_key FROM notivora_notifications WHERE idempotency_key = ?',
        [idempotencyKey],
      )
      if (replay) return { notificationId: replay.id, replay: true }
      throw error
    }
    return { notificationId, replay: false }
  })

  if (!stored.replay && options.transport) {
    await withDriver(options.databaseUrl, async (driver) => {
      const due = await driver.all<DeliveryRow>(
        `SELECT id, notification_id, subject_id, channel, status, next_attempt_at
         FROM notivora_deliveries
         WHERE notification_id = ? AND status = 'queued' AND next_attempt_at <= ?`,
        [stored.notificationId, nowIso()],
      )
      for (const delivery of due) {
        await options.transport?.send({
          channel: delivery.channel as SendChannel,
          to: options.input.to,
          title: options.input.inline?.title,
          body: options.input.inline?.body,
        })
        const sentAt = nowIso()
        await driver.run(
          `UPDATE notivora_deliveries SET status = 'sent', sent_at = ?, attempts = attempts + 1 WHERE id = ?`,
          [sentAt, delivery.id],
        )
      }
    })
  }

  return withDriver(options.databaseUrl, (driver) => loadResult(driver, stored.notificationId))
}
