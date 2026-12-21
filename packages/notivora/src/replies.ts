import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { isoNow, systemClock, type Clock } from './clock.js'
import { NotivoraError } from './errors.js'
import type { FeatureId } from './features/ids.js'
import { withDriver } from './runtime/config-store.js'
import { resolveEffectiveFeatures } from './runtime/secrets.js'
import type { SendExpectsReply, SendInput } from './send/types.js'
import type { SqlDriver } from './storage/driver.js'
import { tableExists } from './storage/migrate.js'
import { stampReplyEvent } from './reply-event.js'

export const DEFAULT_REPLY_TTL_SECONDS = 7 * 24 * 60 * 60
export const MAX_REPLY_TEXT = 8192

export type ReplyPolicy = 'first' | 'until_expiry'
export type ReplyAccept = 'text' | 'audio'
export type ReplyCorrelation = 'in_app' | 'provider_thread' | 'reply_address' | 'latest_open_window' | 'ambiguous'

export interface ResolvedExpectsReply {
  ttlSeconds: number
  policy: ReplyPolicy
  accept: ReplyAccept[]
}

export interface ReplyMedia {
  kind?: 'audio'
  contentType: string
  providerMediaId: string
  byteLength: number
  fetch?: () => Promise<{ contentType: string; bytes: Uint8Array }>
}

export interface ReplyEvent {
  notificationId: string
  subjectId: string
  correlation: ReplyCorrelation
  text: string | null
  media: ReplyMedia | null
  code?: 'REPLY_AMBIGUOUS'
}

export type OnReply = (event: ReplyEvent) => void | Promise<void>

export interface ReplyWindowRow {
  id: string
  notification_id: string
  subject_id: string
  policy: string
  accept: string
  status: string
  expires_at: string
}

const INBOUND_CHANNELS: FeatureId[] = [
  'resend',
  'ses',
  'twilio-sms',
  'vonage-sms',
  'telegram',
  'twilio-whatsapp',
  'slack',
  'discord',
]

export function inboundChannelMissing(features: readonly FeatureId[]): boolean {
  if (!features.includes('replies')) return false
  if (features.includes('in-app')) return false
  return !INBOUND_CHANNELS.some((id) => features.includes(id))
}

function parseTtlSeconds(input: SendExpectsReply): number {
  if (input.ttlSeconds !== undefined && input.ttl !== undefined) {
    throw new NotivoraError('INVALID_INPUT', 'expectsReply accepts ttl or ttlSeconds, not both.')
  }
  if (input.ttl !== undefined) {
    const match = /^(\d+)(s|m|h|d)$/.exec(input.ttl.trim())
    if (!match) {
      throw new NotivoraError('INVALID_INPUT', 'expectsReply.ttl must look like 24h, 30m, 7d, or 60s.')
    }
    const amount = Number(match[1])
    const unit = match[2]
    const seconds = unit === 's' ? amount : unit === 'm' ? amount * 60 : unit === 'h' ? amount * 3600 : amount * 86400
    if (!Number.isInteger(seconds) || seconds <= 0) {
      throw new NotivoraError('INVALID_INPUT', 'expectsReply.ttl must be a positive duration.')
    }
    return seconds
  }
  return input.ttlSeconds ?? DEFAULT_REPLY_TTL_SECONDS
}

export function requireExpectsReply(
  value: SendInput['expectsReply'],
  features: readonly FeatureId[],
): ResolvedExpectsReply | undefined {
  if (value === undefined || value === false) return undefined
  if (!features.includes('replies')) {
    throw new NotivoraError('FEATURE_NOT_ENABLED', 'Feature "replies" is not enabled.')
  }
  if (value === true) {
    return { ttlSeconds: DEFAULT_REPLY_TTL_SECONDS, policy: 'first', accept: ['text'] }
  }
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new NotivoraError('INVALID_INPUT', 'expectsReply must be an object.')
  }
  const input = value as SendExpectsReply
  const ttlSeconds = parseTtlSeconds(input)
  if (!Number.isInteger(ttlSeconds) || ttlSeconds <= 0) {
    throw new NotivoraError('INVALID_INPUT', 'expectsReply.ttlSeconds must be a positive integer.')
  }
  const policy = input.policy ?? 'first'
  if (policy !== 'first' && policy !== 'until_expiry') {
    throw new NotivoraError('INVALID_INPUT', 'expectsReply.policy must be first or until_expiry.')
  }
  const accept = input.accept ?? ['text']
  if (!Array.isArray(accept) || accept.length === 0) {
    throw new NotivoraError('INVALID_INPUT', 'expectsReply.accept must include text or audio.')
  }
  const normalized: ReplyAccept[] = []
  for (const item of accept) {
    if (item !== 'text' && item !== 'audio') {
      throw new NotivoraError('INVALID_INPUT', 'expectsReply.accept must include text or audio.')
    }
    if (!normalized.includes(item)) normalized.push(item)
  }
  return { ttlSeconds, policy, accept: normalized }
}

export function requireSingleReplyRecipient(expectsReply: ResolvedExpectsReply | undefined, recipientCount: number): void {
  if (expectsReply && recipientCount > 1) {
    throw new NotivoraError(
      'REPLY_REQUIRES_SINGLE_RECIPIENT',
      'expectsReply requires a single recipient after filtering.',
    )
  }
}

export function hashReplyToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

export function createReplyToken(): string {
  return randomBytes(24).toString('base64url')
}

export function replyAddress(token: string, domain: string): string {
  return `n-${token}@${domain}`
}

export async function insertReplyWindow(
  tx: SqlDriver,
  options: {
    notificationId: string
    subjectId: string
    expectsReply: ResolvedExpectsReply
    createdAt: string
    channel?: string
    address?: string | null
    replyTokenHash?: string | null
  },
): Promise<void> {
  const expiresAt = new Date(Date.parse(options.createdAt) + options.expectsReply.ttlSeconds * 1000).toISOString()
  await tx.run(
    `INSERT INTO notivora_reply_windows
      (id, notification_id, subject_id, channel, address, reply_token, policy, accept, status, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
    [
      randomUUID(),
      options.notificationId,
      options.subjectId,
      options.channel ?? 'in_app',
      options.address ?? null,
      options.replyTokenHash ?? null,
      options.expectsReply.policy,
      JSON.stringify(options.expectsReply.accept),
      expiresAt,
      options.createdAt,
    ],
  )
}

function parseAccept(value: string): ReplyAccept[] {
  try {
    const parsed = JSON.parse(value) as unknown
    if (!Array.isArray(parsed)) return ['text']
    return parsed.filter((item): item is ReplyAccept => item === 'text' || item === 'audio')
  } catch {
    return ['text']
  }
}

function parseMedia(value: unknown): ReplyMedia | undefined {
  if (value === undefined) return undefined
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new NotivoraError('INVALID_INPUT', 'audio must be an object.')
  }
  const media = value as { contentType?: unknown; providerMediaId?: unknown; byteLength?: unknown }
  if (typeof media.contentType !== 'string' || media.contentType.trim() === '') {
    throw new NotivoraError('INVALID_INPUT', 'audio.contentType is required.')
  }
  if (typeof media.providerMediaId !== 'string' || media.providerMediaId.trim() === '') {
    throw new NotivoraError('INVALID_INPUT', 'audio.providerMediaId is required.')
  }
  if (typeof media.byteLength !== 'number' || !Number.isInteger(media.byteLength) || media.byteLength < 0) {
    throw new NotivoraError('INVALID_INPUT', 'audio.byteLength must be a non-negative integer.')
  }
  return {
    contentType: media.contentType.trim(),
    providerMediaId: media.providerMediaId.trim(),
    byteLength: media.byteLength,
  }
}

function windowClosed(window: ReplyWindowRow | undefined, now: string): boolean {
  if (!window) return true
  if (window.status === 'expired' || window.status === 'answered') return true
  return window.expires_at <= now
}

export async function isRepliesEnabled(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  tenantId?: string
}): Promise<boolean> {
  const resolved = await resolveEffectiveFeatures({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    tenantId: options.tenantId,
  })
  return resolved.features.includes('replies')
}

export async function replyToInbox(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  deliveryId: string
  subjectId: string
  tenantId?: string
  text?: unknown
  audio?: unknown
  clock?: Clock
  onReply?: OnReply
}): Promise<ReplyEvent> {
  const clock = options.clock ?? systemClock
  const now = isoNow(clock)
  const resolved = await resolveEffectiveFeatures({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    tenantId: options.tenantId,
  })
  if (!resolved.features.includes('replies')) {
    throw new NotivoraError('FEATURE_NOT_ENABLED', 'Feature "replies" is not enabled.')
  }

  const event = await withDriver(options.databaseUrl, async (driver) => {
    if (!(await tableExists(driver, 'notivora_reply_windows'))) {
      throw new NotivoraError('FEATURE_NOT_ENABLED', 'Feature "replies" is not enabled.')
    }
    const outcome = await driver.transaction(async (tx) => {
      const tenantSql = options.tenantId ? ' AND (n.tenant_id = ? OR n.tenant_id IS NULL)' : ''
      const tenantParams = options.tenantId ? [options.tenantId] : []
      const delivery = await tx.get<{
        id: string
        notification_id: string
        subject_id: string
        channel: string
        status: string
        tenant_id: string | null
      }>(
        `SELECT d.id, d.notification_id, d.subject_id, d.channel, d.status, n.tenant_id
         FROM notivora_deliveries d
         JOIN notivora_notifications n ON n.id = d.notification_id
         WHERE d.id = ?${tenantSql}`,
        [options.deliveryId, ...tenantParams],
      )
      if (
        !delivery ||
        delivery.subject_id !== options.subjectId ||
        delivery.channel !== 'in_app' ||
        delivery.status !== 'sent'
      ) {
        throw new NotivoraError('NOT_FOUND', 'Inbox delivery was not found.')
      }
      const window = await tx.get<ReplyWindowRow>(
        `SELECT id, notification_id, subject_id, policy, accept, status, expires_at
         FROM notivora_reply_windows
         WHERE notification_id = ? AND subject_id = ?`,
        [delivery.notification_id, options.subjectId],
      )
      if (window && window.status === 'open' && window.expires_at <= now) {
        await tx.run(`UPDATE notivora_reply_windows SET status = 'expired' WHERE id = ? AND status = 'open'`, [
          window.id,
        ])
        return { expired: true as const }
      }
      if (windowClosed(window, now) || !window) {
        throw new NotivoraError('REPLY_WINDOW_EXPIRED', 'The reply window is closed.')
      }
      if (typeof options.text === 'string' && options.text.length > MAX_REPLY_TEXT) {
        throw new NotivoraError('INVALID_INPUT', 'Reply text must be at most 8192 characters.')
      }
      const text = typeof options.text === 'string' ? options.text : undefined
      const media = parseMedia(options.audio)
      if ((text === undefined || text.trim() === '') && !media) {
        throw new NotivoraError('INVALID_INPUT', 'Reply text or audio is required.')
      }
      const accept = parseAccept(window.accept)
      if (text !== undefined && text.trim() !== '' && !accept.includes('text')) {
        throw new NotivoraError('INVALID_INPUT', 'This reply window does not accept text.')
      }
      if (media && !accept.includes('audio')) {
        throw new NotivoraError('INVALID_INPUT', 'This reply window does not accept audio.')
      }
      const inboundId = randomUUID()
      const stored: ReplyEvent = stampReplyEvent(
        {
          notificationId: delivery.notification_id,
          subjectId: options.subjectId,
          correlation: 'in_app',
          text: text !== undefined && text.trim() !== '' ? text : null,
          media: media ?? null,
        },
        inboundId,
      )
      await tx.run(
        `INSERT INTO notivora_inbound_messages
          (id, window_id, notification_id, subject_id, channel, correlation, text, media_json, provider, provider_event_id, created_at)
         VALUES (?, ?, ?, ?, 'in_app', 'in_app', ?, ?, NULL, NULL, ?)`,
        [
          inboundId,
          window.id,
          delivery.notification_id,
          options.subjectId,
          stored.text,
          stored.media ? JSON.stringify(stored.media) : null,
          now,
        ],
      )
      if (window.policy === 'first') {
        const closed = await tx.run(
          `UPDATE notivora_reply_windows SET status = 'answered' WHERE id = ? AND status = 'open'`,
          [window.id],
        )
        if (closed.changes !== 1) {
          throw new NotivoraError('REPLY_WINDOW_EXPIRED', 'The reply window is closed.')
        }
      }
      return { expired: false as const, stored }
    })
    if (outcome.expired) {
      throw new NotivoraError('REPLY_WINDOW_EXPIRED', 'The reply window is closed.')
    }
    return outcome.stored
  })

  if (options.onReply) await options.onReply(event)
  return event
}
