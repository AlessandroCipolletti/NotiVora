import { randomUUID } from 'node:crypto'
import { isoNow, systemClock, type Clock } from '../clock.js'
import { NotivoraError } from '../errors.js'
import type { FeatureId } from '../features/ids.js'
import { withDriver } from '../runtime/config-store.js'
import type { SqlDriver } from '../storage/driver.js'
import { requireResendCredentials, type ResendCredentials } from '../channels/resend.js'
import { requireSmtpCredentials, type SmtpCredentials } from '../channels/smtp.js'
import { parseBrevoTemplateId, requireBrevoCredentials, type BrevoCredentials } from '../channels/brevo.js'
import { optedOutChannels, unsubscribeHeaders } from '../preferences.js'
import { renderTemplate, type RenderedChannels, type TemplateRegistry } from '../templates.js'
import { addressFor, featureEnablesChannel, isSendChannel } from './channels.js'
import { dispatchDue } from './dispatch.js'
import {
  SEND_CATEGORIES,
  type SendChannel,
  type SendInline,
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
  for (const field of ['email', 'phone', 'locale'] as const) {
    if (input.to[field] !== undefined && typeof input.to[field] !== 'string') {
      throw new NotivoraError('INVALID_INPUT', `to.${field} must be a string.`)
    }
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

function renderedInline(channels: RenderedChannels, fallback: SendInline | undefined): SendInline {
  if (channels.inApp) return { title: channels.inApp.title, body: channels.inApp.body }
  if (channels.email && 'subject' in channels.email) {
    return { title: channels.email.subject, body: channels.email.text }
  }
  if (channels.sms) return { body: channels.sms.text }
  return fallback ?? {}
}

export async function sendNotification(options: {
  databaseUrl: string
  input: SendInput
  features: readonly FeatureId[]
  templates?: TemplateRegistry
  transport?: TransportAdapter
  clock?: Clock
  unsubscribeSecret?: string
  unsubscribeBaseUrl?: string
  httpPrefix?: string
  installFeatures?: readonly FeatureId[]
  resendFallback?: Partial<ResendCredentials>
  resendIncludeEnv?: boolean
  smtpFallback?: Partial<SmtpCredentials>
  smtpIncludeEnv?: boolean
  brevoFallback?: Partial<BrevoCredentials>
  brevoIncludeEnv?: boolean
}): Promise<SendResult> {
  const clock = options.clock ?? systemClock
  const idempotencyKey = requireIdempotencyKey(options.input)
  const createdAt = isoNow(clock)

  const stored = await withDriver(options.databaseUrl, async (driver) => {
    const existing = await driver.get<NotificationRow>(
      'SELECT id, idempotency_key FROM notivora_notifications WHERE idempotency_key = ?',
      [idempotencyKey],
    )
    if (existing) return { notificationId: existing.id, replay: true }

    requireSendInput(options.input)
    let inline = options.input.inline ?? {}
    let rendered: RenderedChannels | undefined
    let templateId: string | null = null
    if (typeof options.input.template === 'string' && options.input.template.trim() !== '') {
      if (!options.features.includes('templates')) {
        throw new NotivoraError('FEATURE_NOT_ENABLED', 'Feature "templates" is not enabled.')
      }
      const renderedTemplate = renderTemplate({
        templates: options.templates,
        templateId: options.input.template.trim(),
        data: options.input.data ?? {},
        locale: options.input.to.locale,
      })
      rendered = renderedTemplate.channels
      inline = renderedInline(rendered, options.input.inline)
      templateId = options.input.template.trim()
    }
    const nextAttemptAt = options.input.sendAt ? new Date(options.input.sendAt).toISOString() : createdAt
    const planned = resolveChannels(options.input, options.features)
    const channels = await optedOutChannels({
      driver,
      features: options.features,
      subjectId: options.input.to.subjectId,
      tenantId: options.input.tenantId,
      category: options.input.category,
      channels: planned,
    })
    if (channels.includes('email') && options.features.includes('resend')) {
      if (rendered?.email && 'providerTemplateId' in rendered.email) {
        throw new NotivoraError('INVALID_INPUT', 'Resend sends inline subject, text, and html.')
      }
      await requireResendCredentials({
        databaseUrl: options.databaseUrl,
        installFeatures: [...(options.installFeatures ?? options.features)],
        tenantId: options.input.tenantId,
        fallback: options.resendFallback,
        includeEnv: options.resendIncludeEnv,
      })
    }
    if (channels.includes('email') && options.features.includes('smtp')) {
      if (rendered?.email && 'providerTemplateId' in rendered.email) {
        throw new NotivoraError('INVALID_INPUT', 'SMTP sends inline subject, text, and html.')
      }
      await requireSmtpCredentials({
        databaseUrl: options.databaseUrl,
        installFeatures: [...(options.installFeatures ?? options.features)],
        tenantId: options.input.tenantId,
        fallback: options.smtpFallback,
        includeEnv: options.smtpIncludeEnv,
      })
    }
    if (channels.includes('email') && options.features.includes('brevo')) {
      const providerId =
        rendered?.email && 'providerTemplateId' in rendered.email ? rendered.email.providerTemplateId : undefined
      if (!parseBrevoTemplateId(providerId)) {
        throw new NotivoraError('TEMPLATE_DATA_INVALID', 'Brevo sends a numeric template id and params.')
      }
      await requireBrevoCredentials({
        databaseUrl: options.databaseUrl,
        installFeatures: [...(options.installFeatures ?? options.features)],
        tenantId: options.input.tenantId,
        fallback: options.brevoFallback,
        includeEnv: options.brevoIncludeEnv,
      })
    }
    const headers =
      options.features.includes('preferences') && channels.includes('email')
        ? unsubscribeHeaders({
            secret: options.unsubscribeSecret,
            baseUrl: options.unsubscribeBaseUrl,
            prefix: options.httpPrefix,
            subjectId: options.input.to.subjectId,
            category: options.input.category,
            channel: 'email',
            clock,
          })
        : undefined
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
            templateId,
            JSON.stringify({
              data: options.input.data ?? {},
              inline,
              ...(rendered ? { rendered } : {}),
              ...(headers ? { headers } : {}),
              to: {
                subjectId: options.input.to.subjectId,
                ...(options.input.to.email ? { email: options.input.to.email } : {}),
                ...(options.input.to.phone ? { phone: options.input.to.phone } : {}),
                ...(options.input.to.locale ? { locale: options.input.to.locale } : {}),
              },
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

  if (!stored.replay) {
    await dispatchDue({
      databaseUrl: options.databaseUrl,
      transport: options.transport,
      clock,
      notificationId: stored.notificationId,
    })
  }

  return withDriver(options.databaseUrl, (driver) => loadResult(driver, stored.notificationId))
}
