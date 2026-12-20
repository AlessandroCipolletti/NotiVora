import { randomUUID } from 'node:crypto'
import { isoNow, systemClock, type Clock } from '../clock.js'
import { isNotivoraError, NotivoraError } from '../errors.js'
import type { FeatureId } from '../features/ids.js'
import { withDriver } from '../runtime/config-store.js'
import type { SqlDriver } from '../storage/driver.js'
import { requireResendCredentials, resolveResendReplyDomain, type ResendCredentials } from '../channels/resend.js'
import { requireSmtpCredentials, type SmtpCredentials } from '../channels/smtp.js'
import { parseBrevoTemplateId, requireBrevoCredentials, type BrevoCredentials } from '../channels/brevo.js'
import {
  requireSesCredentials,
  requireSesPeer,
  resolveSesReplyDomain,
  type SesCredentials,
  type SesSendClient,
} from '../channels/ses.js'
import { requireTwilioSmsCredentials, type TwilioSmsCredentials } from '../channels/twilio-sms.js'
import {
  lookupWhatsAppEndpoint,
  requireTwilioWhatsAppCredentials,
  whatsappPhone,
  whatsappSessionOpen,
  type TwilioWhatsAppCredentials,
} from '../channels/twilio-whatsapp.js'
import { requireVonageSmsCredentials, type VonageSmsCredentials } from '../channels/vonage-sms.js'
import { lookupTelegramChat, requireTelegramCredentials, type TelegramCredentials } from '../channels/telegram.js'
import { lookupSlackWebhook } from '../channels/slack.js'
import { lookupDiscordWebhook } from '../channels/discord.js'
import { lookupPushSubscription, requireVapidCredentials, type VapidCredentials } from '../channels/web-push.js'
import {
  insertActionRows,
  issueActions,
  requireActionsReady,
  requireSendActions,
  type IssuedActions,
} from '../actions.js'
import {
  createReplyToken,
  hashReplyToken,
  insertReplyWindow,
  replyAddress,
  requireExpectsReply,
  requireSingleReplyRecipient,
} from '../replies.js'
import { optedOutChannels, unsubscribeHeaders } from '../preferences.js'
import { dropSuppressedChannels } from '../suppressions.js'
import { renderTemplate, type RenderedChannels, type TemplateRegistry } from '../templates.js'
import { resolveRoutingRule, type RoutingConfig, type RoutingMode } from '../routing.js'
import {
  resolveSendRecipients,
  type ResolveRecipient,
  type ResolveTenantRecipients,
} from '../audiences.js'
import { addressFor, featureEnablesChannel, isSendChannel, usablePhone } from './channels.js'
import { dispatchDue } from './dispatch.js'
import {
  SEND_CATEGORIES,
  type SendChannel,
  type SendInline,
  type SendInput,
  type SendRecipient,
  type SendResult,
  type TransportAdapter,
} from './types.js'

function channelNeedsAddress(channel: SendChannel): boolean {
  return channel === 'email' || channel === 'sms' || channel === 'whatsapp'
}

function missingAddressChannels(channels: SendChannel[], recipient: SendRecipient): SendChannel[] {
  return channels.filter((channel) => {
    if (channel === 'email') return !recipient.email
    if (channel === 'sms' || channel === 'whatsapp') return !usablePhone(recipient.phone)
    return false
  })
}

function dropMissingAddressChannels(channels: SendChannel[], recipient: SendRecipient): SendChannel[] {
  return channels.filter((channel) => !missingAddressChannels([channel], recipient).includes(channel))
}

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

interface SkippedDelivery {
  subjectId: string
  channel: SendChannel
  status: 'skipped'
  code: string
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

async function loadResult(driver: SqlDriver, notificationId: string): Promise<SendResult> {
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

function resolveChannels(
  input: SendInput,
  features: readonly FeatureId[],
  routing: RoutingConfig | undefined,
  templateId: string | null,
): { channels: SendChannel[]; mode: RoutingMode | 'explicit' | 'default' } {
  if (input.channels && input.channels.length > 0) {
    for (const channel of input.channels) {
      if (!featureEnablesChannel(features, channel)) {
        throw new NotivoraError('CHANNEL_NOT_ENABLED', `Channel "${channel}" is not enabled.`)
      }
    }
    return { channels: [...new Set(input.channels)], mode: 'explicit' }
  }
  if (features.includes('routing')) {
    const rule = resolveRoutingRule({ routing, category: input.category, templateId })
    if (!rule) {
      throw new NotivoraError('NO_ROUTE', 'No channel is available. Enable in-app or pass an enabled channel.')
    }
    const channels = rule.channels.filter((channel) => featureEnablesChannel(features, channel))
    if (channels.length === 0) {
      throw new NotivoraError('NO_ROUTE', 'No channel is available. Enable in-app or pass an enabled channel.')
    }
    return { channels, mode: rule.mode }
  }
  if (features.includes('in-app')) return { channels: ['in_app'], mode: 'default' }
  throw new NotivoraError('NO_ROUTE', 'No channel is available. Enable in-app or pass an enabled channel.')
}

async function insertDelivery(options: {
  databaseUrl: string
  notificationId: string
  recipient: SendRecipient
  channel: SendChannel
  nextAttemptAt: string
  createdAt: string
}): Promise<string> {
  const id = randomUUID()
  await withDriver(options.databaseUrl, (driver) =>
    driver.run(
      `INSERT INTO notivora_deliveries
        (id, notification_id, subject_id, channel, address, status, attempts, next_attempt_at, created_at)
       VALUES (?, ?, ?, ?, ?, 'queued', 0, ?, ?)`,
      [
        id,
        options.notificationId,
        options.recipient.subjectId,
        options.channel,
        addressFor(options.channel, options.recipient),
        options.nextAttemptAt,
        options.createdAt,
      ],
    ),
  )
  return id
}

async function deliveryStatus(databaseUrl: string, deliveryId: string): Promise<string | undefined> {
  return withDriver(databaseUrl, async (driver) => {
    const row = await driver.get<{ status: string }>('SELECT status FROM notivora_deliveries WHERE id = ?', [deliveryId])
    return row?.status
  })
}

async function deleteDelivery(databaseUrl: string, deliveryId: string): Promise<void> {
  await withDriver(databaseUrl, (driver) => driver.run('DELETE FROM notivora_deliveries WHERE id = ?', [deliveryId]))
}

function emailUnready(error: unknown): boolean {
  return (
    isNotivoraError(error) &&
    (error.code === 'PROVIDER_NOT_CONFIGURED' ||
      error.code === 'PEER_MISSING' ||
      error.code === 'TEMPLATE_DATA_INVALID' ||
      error.code === 'INVALID_INPUT')
  )
}

async function requireEmailReady(options: {
  databaseUrl: string
  features: readonly FeatureId[]
  installFeatures: readonly FeatureId[]
  tenantId?: string
  rendered?: RenderedChannels
  resendFallback?: Partial<ResendCredentials>
  resendIncludeEnv?: boolean
  smtpFallback?: Partial<SmtpCredentials>
  smtpIncludeEnv?: boolean
  brevoFallback?: Partial<BrevoCredentials>
  brevoIncludeEnv?: boolean
  sesFallback?: Partial<SesCredentials>
  sesIncludeEnv?: boolean
  sesClient?: SesSendClient
}): Promise<void> {
  if (options.features.includes('resend')) {
    if (options.rendered?.email && 'providerTemplateId' in options.rendered.email) {
      throw new NotivoraError('INVALID_INPUT', 'Resend sends inline subject, text, and html.')
    }
    await requireResendCredentials({
      databaseUrl: options.databaseUrl,
      installFeatures: [...options.installFeatures],
      tenantId: options.tenantId,
      fallback: options.resendFallback,
      includeEnv: options.resendIncludeEnv,
    })
  }
  if (options.features.includes('smtp')) {
    if (options.rendered?.email && 'providerTemplateId' in options.rendered.email) {
      throw new NotivoraError('INVALID_INPUT', 'SMTP sends inline subject, text, and html.')
    }
    await requireSmtpCredentials({
      databaseUrl: options.databaseUrl,
      installFeatures: [...options.installFeatures],
      tenantId: options.tenantId,
      fallback: options.smtpFallback,
      includeEnv: options.smtpIncludeEnv,
    })
  }
  if (options.features.includes('brevo')) {
    const providerId =
      options.rendered?.email && 'providerTemplateId' in options.rendered.email
        ? options.rendered.email.providerTemplateId
        : undefined
    if (!parseBrevoTemplateId(providerId)) {
      throw new NotivoraError('TEMPLATE_DATA_INVALID', 'Brevo sends a numeric template id and params.')
    }
    await requireBrevoCredentials({
      databaseUrl: options.databaseUrl,
      installFeatures: [...options.installFeatures],
      tenantId: options.tenantId,
      fallback: options.brevoFallback,
      includeEnv: options.brevoIncludeEnv,
    })
  }
  if (options.features.includes('ses')) {
    if (options.rendered?.email && 'providerTemplateId' in options.rendered.email) {
      throw new NotivoraError('INVALID_INPUT', 'SES sends inline subject, text, and html.')
    }
    await requireSesCredentials({
      databaseUrl: options.databaseUrl,
      installFeatures: [...options.installFeatures],
      tenantId: options.tenantId,
      fallback: options.sesFallback,
      includeEnv: options.sesIncludeEnv,
    })
    await requireSesPeer(options.sesClient)
  }
}

async function walkFallback(options: {
  databaseUrl: string
  notificationId: string
  channels: SendChannel[]
  recipient: SendRecipient
  nextAttemptAt: string
  createdAt: string
  firstDeliveryId?: string
  transport?: TransportAdapter
  clock: Clock
}): Promise<void> {
  const scheduled = options.nextAttemptAt > isoNow(options.clock)
  let keptRetryableId: string | null = null
  let usedFirst = false
  for (const channel of options.channels) {
    const deliveryId =
      !usedFirst && options.firstDeliveryId
        ? options.firstDeliveryId
        : await insertDelivery({
            databaseUrl: options.databaseUrl,
            notificationId: options.notificationId,
            recipient: options.recipient,
            channel,
            nextAttemptAt: options.nextAttemptAt,
            createdAt: options.createdAt,
          })
    usedFirst = true
    if (scheduled) return
    await dispatchDue({
      databaseUrl: options.databaseUrl,
      transport: options.transport,
      clock: options.clock,
      deliveryId,
    })
    const status = await deliveryStatus(options.databaseUrl, deliveryId)
    if (status === 'sent') {
      if (keptRetryableId) await deleteDelivery(options.databaseUrl, keptRetryableId)
      return
    }
    if (status === 'queued') {
      if (!keptRetryableId) keptRetryableId = deliveryId
      else await deleteDelivery(options.databaseUrl, deliveryId)
    }
  }
}

function renderedInline(channels: RenderedChannels, fallback: SendInline | undefined): SendInline {
  if (channels.inApp) return { title: channels.inApp.title, body: channels.inApp.body }
  if (channels.email && 'subject' in channels.email) {
    return { title: channels.email.subject, body: channels.email.text }
  }
  if (channels.sms) return { body: channels.sms.text }
  return fallback ?? {}
}

function snapshotRecipient(recipient: SendRecipient): SendRecipient {
  const phone = usablePhone(recipient.phone)
  return {
    subjectId: recipient.subjectId,
    ...(recipient.email ? { email: recipient.email } : {}),
    ...(phone ? { phone } : {}),
    ...(recipient.locale ? { locale: recipient.locale } : {}),
  }
}

interface RecipientPlan {
  recipient: SendRecipient
  channels: SendChannel[]
  missing: SendChannel[]
  skipped: SkippedDelivery[]
  fallback: boolean
  firstDeliveryId?: string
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
  sesFallback?: Partial<SesCredentials>
  sesIncludeEnv?: boolean
  sesClient?: SesSendClient
  twilioFallback?: Partial<TwilioSmsCredentials>
  twilioIncludeEnv?: boolean
  whatsappFallback?: Partial<TwilioWhatsAppCredentials>
  whatsappIncludeEnv?: boolean
  vonageFallback?: Partial<VonageSmsCredentials>
  vonageIncludeEnv?: boolean
  telegramFallback?: Partial<TelegramCredentials>
  telegramIncludeEnv?: boolean
  vapidFallback?: Partial<VapidCredentials>
  vapidIncludeEnv?: boolean
  routing?: RoutingConfig
  maxRecipients?: number
  resolveRecipient?: ResolveRecipient
  resolveTenantRecipients?: ResolveTenantRecipients
  actionSecret?: string
  actionIncludeEnv?: boolean
  publicBaseUrl?: string
}): Promise<SendResult> {
  const clock = options.clock ?? systemClock
  const idempotencyKey = requireIdempotencyKey(options.input)
  const createdAt = isoNow(clock)

  const stored = await withDriver(options.databaseUrl, async (driver) => {
    const existing = await driver.get<NotificationRow>(
      'SELECT id, idempotency_key FROM notivora_notifications WHERE idempotency_key = ?',
      [idempotencyKey],
    )
    if (existing) return { notificationId: existing.id, replay: true as const }

    requireSendInput(options.input)
    const expectsReply = requireExpectsReply(options.input.expectsReply, options.features)
    const recipients = await resolveSendRecipients({
      input: options.input,
      features: options.features,
      maxRecipients: options.maxRecipients ?? 100,
      resolveRecipient: options.resolveRecipient,
      resolveTenantRecipients: options.resolveTenantRecipients,
    })
    requireSingleReplyRecipient(expectsReply, recipients.length)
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
        locale: recipients[0]?.locale ?? options.input.to?.locale,
      })
      rendered = renderedTemplate.channels
      inline = renderedInline(rendered, options.input.inline)
      templateId = options.input.template.trim()
    }
    const nextAttemptAt = options.input.sendAt ? new Date(options.input.sendAt).toISOString() : createdAt
    const planned = resolveChannels(options.input, options.features, options.routing, templateId)
    const plans: RecipientPlan[] = []
    for (const recipient of recipients) {
      let channels = await optedOutChannels({
        driver,
        features: options.features,
        subjectId: recipient.subjectId,
        tenantId: options.input.tenantId,
        category: options.input.category,
        channels: planned.channels,
      })
      channels = await dropSuppressedChannels({
        driver,
        channels,
        email: recipient.email,
      })
      const skipped: SkippedDelivery[] = []
      if (channels.includes('sms') && !usablePhone(recipient.phone)) {
        skipped.push({
          subjectId: recipient.subjectId,
          channel: 'sms',
          status: 'skipped',
          code: 'ADDRESS_MISSING',
        })
        channels = channels.filter((channel) => channel !== 'sms')
      }
      if (channels.includes('whatsapp')) {
        const endpoint = await lookupWhatsAppEndpoint({
          databaseUrl: options.databaseUrl,
          subjectId: recipient.subjectId,
        })
        if (!whatsappPhone(recipient.phone) && endpoint?.address) {
          recipient.phone = endpoint.address
        }
        if (!whatsappPhone(recipient.phone)) {
          skipped.push({
            subjectId: recipient.subjectId,
            channel: 'whatsapp',
            status: 'skipped',
            code: 'ADDRESS_MISSING',
          })
          channels = channels.filter((channel) => channel !== 'whatsapp')
        } else {
          const sessionOpen = whatsappSessionOpen(endpoint?.sessionExpiresAt, createdAt)
          const hasText = Boolean((inline.body ?? inline.title ?? '').trim())
          const template = rendered?.whatsapp
          const hasTemplate = Boolean(template?.providerTemplate?.trim() && template?.language?.trim())
          if (!(sessionOpen && hasText) && !hasTemplate) {
            if (channels.length === 1) {
              throw new NotivoraError(
                'WHATSAPP_TEMPLATE_REQUIRED',
                'WhatsApp requires an approved template outside the 24 hour session.',
              )
            }
            skipped.push({
              subjectId: recipient.subjectId,
              channel: 'whatsapp',
              status: 'skipped',
              code: 'WHATSAPP_TEMPLATE_REQUIRED',
            })
            channels = channels.filter((channel) => channel !== 'whatsapp')
          }
        }
      }
      if (channels.includes('telegram')) {
        const chatId = await lookupTelegramChat({
          databaseUrl: options.databaseUrl,
          subjectId: recipient.subjectId,
        })
        if (!chatId) {
          skipped.push({
            subjectId: recipient.subjectId,
            channel: 'telegram',
            status: 'skipped',
            code: 'ADDRESS_MISSING',
          })
          channels = channels.filter((channel) => channel !== 'telegram')
        }
      }
      if (channels.includes('slack')) {
        const webhook = await lookupSlackWebhook({
          databaseUrl: options.databaseUrl,
          tenantId: options.input.tenantId,
        })
        if (!webhook) {
          skipped.push({
            subjectId: recipient.subjectId,
            channel: 'slack',
            status: 'skipped',
            code: 'ADDRESS_MISSING',
          })
          channels = channels.filter((channel) => channel !== 'slack')
        }
      }
      if (channels.includes('discord')) {
        const webhook = await lookupDiscordWebhook({
          databaseUrl: options.databaseUrl,
          tenantId: options.input.tenantId,
        })
        if (!webhook) {
          skipped.push({
            subjectId: recipient.subjectId,
            channel: 'discord',
            status: 'skipped',
            code: 'ADDRESS_MISSING',
          })
          channels = channels.filter((channel) => channel !== 'discord')
        }
      }
      if (channels.includes('web_push')) {
        const subscription = await lookupPushSubscription({
          databaseUrl: options.databaseUrl,
          subjectId: recipient.subjectId,
        })
        if (!subscription) {
          skipped.push({
            subjectId: recipient.subjectId,
            channel: 'web_push',
            status: 'skipped',
            code: 'ADDRESS_MISSING',
          })
          channels = channels.filter((channel) => channel !== 'web_push')
        }
      }
      const missing =
        options.input.audience && channels.some(channelNeedsAddress)
          ? missingAddressChannels(channels, recipient)
          : []
      if (missing.length > 0) {
        channels = dropMissingAddressChannels(channels, recipient)
      }
      plans.push({
        recipient,
        channels,
        missing,
        skipped,
        fallback: planned.mode === 'fallback' && channels.length > 0,
      })
    }
    if (options.input.audience) {
      let slackKept = false
      let discordKept = false
      for (const plan of plans) {
        if (plan.channels.includes('slack')) {
          if (slackKept) {
            plan.channels = plan.channels.filter((channel) => channel !== 'slack')
            plan.fallback = planned.mode === 'fallback' && plan.channels.length > 0
          } else {
            slackKept = true
          }
        }
        if (plan.channels.includes('discord')) {
          if (discordKept) {
            plan.channels = plan.channels.filter((channel) => channel !== 'discord')
            plan.fallback = planned.mode === 'fallback' && plan.channels.length > 0
          } else {
            discordKept = true
          }
        }
      }
    }
    const anySms = plans.some((plan) => plan.channels.includes('sms'))
    if (anySms && options.features.includes('twilio-sms')) {
      await requireTwilioSmsCredentials({
        databaseUrl: options.databaseUrl,
        installFeatures: [...(options.installFeatures ?? options.features)],
        tenantId: options.input.tenantId,
        fallback: options.twilioFallback,
        includeEnv: options.twilioIncludeEnv,
      })
    }
    if (anySms && options.features.includes('vonage-sms')) {
      await requireVonageSmsCredentials({
        databaseUrl: options.databaseUrl,
        installFeatures: [...(options.installFeatures ?? options.features)],
        tenantId: options.input.tenantId,
        fallback: options.vonageFallback,
        includeEnv: options.vonageIncludeEnv,
      })
    }
    const anyWhatsApp = plans.some((plan) => plan.channels.includes('whatsapp'))
    if (anyWhatsApp && options.features.includes('twilio-whatsapp')) {
      await requireTwilioWhatsAppCredentials({
        databaseUrl: options.databaseUrl,
        installFeatures: [...(options.installFeatures ?? options.features)],
        tenantId: options.input.tenantId,
        fallback: options.whatsappFallback,
        includeEnv: options.whatsappIncludeEnv,
      })
    }
    const anyTelegram = plans.some((plan) => plan.channels.includes('telegram'))
    if (anyTelegram && options.features.includes('telegram')) {
      await requireTelegramCredentials({
        databaseUrl: options.databaseUrl,
        installFeatures: [...(options.installFeatures ?? options.features)],
        tenantId: options.input.tenantId,
        fallback: options.telegramFallback,
        includeEnv: options.telegramIncludeEnv,
      })
    }
    const anyWebPush = plans.some((plan) => plan.channels.includes('web_push'))
    if (anyWebPush && options.features.includes('web-push')) {
      await requireVapidCredentials({
        databaseUrl: options.databaseUrl,
        installFeatures: [...(options.installFeatures ?? options.features)],
        tenantId: options.input.tenantId,
        fallback: options.vapidFallback,
        includeEnv: options.vapidIncludeEnv,
      })
    }
    const anyEmail = plans.some((plan) => plan.channels.includes('email'))
    if (anyEmail) {
      try {
        await requireEmailReady({
          databaseUrl: options.databaseUrl,
          features: options.features,
          installFeatures: options.installFeatures ?? options.features,
          tenantId: options.input.tenantId,
          rendered,
          resendFallback: options.resendFallback,
          resendIncludeEnv: options.resendIncludeEnv,
          smtpFallback: options.smtpFallback,
          smtpIncludeEnv: options.smtpIncludeEnv,
          brevoFallback: options.brevoFallback,
          brevoIncludeEnv: options.brevoIncludeEnv,
          sesFallback: options.sesFallback,
          sesIncludeEnv: options.sesIncludeEnv,
          sesClient: options.sesClient,
        })
      } catch (error) {
        const canSkipEmail = plans.every((plan) => {
          if (!plan.channels.includes('email')) return true
          const emailOnly = plan.channels.every((channel) => channel === 'email')
          return plan.fallback && !emailOnly && emailUnready(error)
        })
        if (!canSkipEmail) throw error
        for (const plan of plans) {
          if (!plan.channels.includes('email')) continue
          plan.channels = plan.channels.filter((channel) => channel !== 'email')
          if (plan.channels.length === 0) {
            throw new NotivoraError('NO_ROUTE', 'No channel is available. Enable in-app or pass an enabled channel.')
          }
          plan.fallback = true
        }
      }
    }
    const headersBySubject: Record<string, Record<string, string>> = {}
    if (options.features.includes('preferences')) {
      for (const plan of plans) {
        if (!plan.channels.includes('email')) continue
        const headers = unsubscribeHeaders({
          secret: options.unsubscribeSecret,
          baseUrl: options.unsubscribeBaseUrl,
          prefix: options.httpPrefix,
          subjectId: plan.recipient.subjectId,
          category: options.input.category,
          channel: 'email',
          clock,
        })
        if (headers) headersBySubject[plan.recipient.subjectId] = headers
      }
    }
    const first = recipients[0]
    const notificationId = randomUUID()
    let replyTokenHash: string | null = null
    const emailPlan = plans.find((plan) => plan.channels.includes('email'))
    const smsPlan = plans.find((plan) => plan.channels.includes('sms'))
    const whatsappPlan = plans.find((plan) => plan.channels.includes('whatsapp'))
    const telegramPlan = plans.find((plan) => plan.channels.includes('telegram'))
    const telegramChat =
      telegramPlan && first
        ? await lookupTelegramChat({ databaseUrl: options.databaseUrl, subjectId: first.subjectId })
        : null
    if (expectsReply && first && emailPlan && (options.features.includes('resend') || options.features.includes('ses'))) {
      const domain = options.features.includes('ses')
        ? await resolveSesReplyDomain({
            databaseUrl: options.databaseUrl,
            installFeatures: [...(options.installFeatures ?? options.features)],
            tenantId: options.input.tenantId,
            fallback: options.sesFallback?.replyDomain,
            includeEnv: options.sesIncludeEnv,
          })
        : await resolveResendReplyDomain({
            databaseUrl: options.databaseUrl,
            installFeatures: [...(options.installFeatures ?? options.features)],
            tenantId: options.input.tenantId,
            fallback: options.resendFallback?.replyDomain,
            includeEnv: options.resendIncludeEnv,
          })
      if (!domain) {
        throw new NotivoraError(
          'PROVIDER_NOT_CONFIGURED',
          options.features.includes('ses')
            ? 'SES reply domain is not configured for this workspace.'
            : 'Resend reply domain is not configured for this workspace.',
        )
      }
      const token = createReplyToken()
      replyTokenHash = hashReplyToken(token)
      const replyTo = replyAddress(token, domain)
      headersBySubject[first.subjectId] = {
        ...(headersBySubject[first.subjectId] ?? {}),
        'Reply-To': replyTo,
      }
    }
    const singleHeaders = recipients.length === 1 && first ? headersBySubject[first.subjectId] : undefined
    const requestedActions = requireSendActions(options.input.actions)
    let issued: IssuedActions | undefined
    if (requestedActions) {
      if (!options.features.includes('actions')) {
        throw new NotivoraError('FEATURE_NOT_ENABLED', 'Feature "actions" is not enabled.')
      }
      const ready = await requireActionsReady({
        databaseUrl: options.databaseUrl,
        installFeatures: options.installFeatures ?? options.features,
        tenantId: options.input.tenantId,
        actionSecret: options.actionSecret,
        publicBaseUrl: options.publicBaseUrl,
        includeEnv: options.actionIncludeEnv,
      })
      issued = issueActions({
        notificationId,
        subjectIds: recipients.map((recipient) => recipient.subjectId),
        actions: requestedActions,
        publicBaseUrl: ready.publicBaseUrl,
        prefix: options.httpPrefix,
        clock,
      })
    }
    const useFallback = plans.some((plan) => plan.fallback)
    if (useFallback) {
      for (const plan of plans) {
        if (plan.fallback && plan.channels[0]) plan.firstDeliveryId = randomUUID()
      }
    }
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
              ...(singleHeaders ? { headers: singleHeaders } : {}),
              ...(Object.keys(headersBySubject).length > 0 ? { headersBySubject } : {}),
              ...(first ? { to: snapshotRecipient(first) } : {}),
              recipients: recipients.map(snapshotRecipient),
              ...(plans.some((plan) => plan.skipped.length > 0)
                ? { skipped: plans.flatMap((plan) => plan.skipped) }
                : {}),
              ...(issued ? { actionLinksBySubject: issued.linksBySubject } : {}),
            }),
            options.input.actorSubjectId ?? null,
            options.input.tenantId ?? null,
            createdAt,
          ],
        )
        for (const plan of plans) {
          for (const channel of plan.missing) {
            await tx.run(
              `INSERT INTO notivora_deliveries
                (id, notification_id, subject_id, channel, address, status, attempts, next_attempt_at, last_error_code, created_at)
               VALUES (?, ?, ?, ?, ?, 'failed', 0, ?, 'ADDRESS_MISSING', ?)`,
              [
                randomUUID(),
                notificationId,
                plan.recipient.subjectId,
                channel,
                null,
                nextAttemptAt,
                createdAt,
              ],
            )
          }
          if (plan.fallback) {
            if (plan.firstDeliveryId && plan.channels[0]) {
              await tx.run(
                `INSERT INTO notivora_deliveries
                  (id, notification_id, subject_id, channel, address, status, attempts, next_attempt_at, created_at)
                 VALUES (?, ?, ?, ?, ?, 'queued', 0, ?, ?)`,
                [
                  plan.firstDeliveryId,
                  notificationId,
                  plan.recipient.subjectId,
                  plan.channels[0],
                  addressFor(plan.channels[0], plan.recipient),
                  nextAttemptAt,
                  createdAt,
                ],
              )
            }
            continue
          }
          for (const channel of plan.channels) {
            await tx.run(
              `INSERT INTO notivora_deliveries
                (id, notification_id, subject_id, channel, address, status, attempts, next_attempt_at, created_at)
               VALUES (?, ?, ?, ?, ?, 'queued', 0, ?, ?)`,
              [
                randomUUID(),
                notificationId,
                plan.recipient.subjectId,
                channel,
                addressFor(channel, plan.recipient),
                nextAttemptAt,
                createdAt,
              ],
            )
          }
        }
        if (issued) await insertActionRows(tx, issued.rows)
        if (expectsReply && recipients[0]) {
          await insertReplyWindow(tx, {
            notificationId,
            subjectId: recipients[0].subjectId,
            expectsReply,
            createdAt,
            channel: replyTokenHash
              ? 'email'
              : smsPlan
                ? 'sms'
                : whatsappPlan
                  ? 'whatsapp'
                  : telegramPlan
                    ? 'telegram'
                    : 'in_app',
            address: replyTokenHash
              ? recipients[0].email
                ? recipients[0].email.trim().toLowerCase()
                : null
              : smsPlan
                ? (usablePhone(recipients[0].phone) ?? null)
                : whatsappPlan
                  ? (whatsappPhone(recipients[0].phone) ?? null)
                  : telegramPlan
                    ? telegramChat
                    : recipients[0].email
                      ? recipients[0].email.trim().toLowerCase()
                      : null,
            replyTokenHash,
          })
        }
      })
    } catch (error) {
      const replay = await driver.get<NotificationRow>(
        'SELECT id, idempotency_key FROM notivora_notifications WHERE idempotency_key = ?',
        [idempotencyKey],
      )
      if (replay) return { notificationId: replay.id, replay: true as const }
      throw error
    }
    return {
      notificationId,
      replay: false as const,
      plans,
      nextAttemptAt,
      createdAt,
      useFallback,
    }
  })

  if (!stored.replay && stored.useFallback) {
    for (const plan of stored.plans) {
      if (!plan.fallback || plan.channels.length === 0) continue
      await walkFallback({
        databaseUrl: options.databaseUrl,
        notificationId: stored.notificationId,
        channels: plan.channels,
        recipient: plan.recipient,
        nextAttemptAt: stored.nextAttemptAt,
        createdAt: stored.createdAt,
        firstDeliveryId: plan.firstDeliveryId,
        transport: options.transport,
        clock,
      })
    }
  } else if (!stored.replay) {
    await dispatchDue({
      databaseUrl: options.databaseUrl,
      transport: options.transport,
      clock,
      notificationId: stored.notificationId,
    })
  }

  return withDriver(options.databaseUrl, (driver) => loadResult(driver, stored.notificationId))
}
