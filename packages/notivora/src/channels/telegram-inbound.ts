import { randomUUID } from 'node:crypto'
import { NotivoraError } from '../errors.js'
import {
  MAX_REPLY_TEXT,
  type ReplyCorrelation,
  type ReplyEvent,
  type ReplyMedia,
  type ReplyWindowRow,
} from '../replies.js'
import { stampReplyEvent } from '../reply-event.js'
import type { SqlDriver } from '../storage/driver.js'
import { tableExists } from '../storage/migrate.js'
import { tenantNotificationSql } from './tenant-webhook.js'

interface OpenWindow extends ReplyWindowRow {
  address: string | null
}

interface TelegramAudio {
  file_id?: unknown
  mime_type?: unknown
  file_size?: unknown
}

interface TelegramMessage {
  text?: unknown
  caption?: unknown
  voice?: TelegramAudio
  audio?: TelegramAudio
  reply_to_message?: { message_id?: unknown }
  reply_to_message_id?: unknown
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  return null
}

export function telegramMessage(payload: unknown): TelegramMessage | null {
  const message = asRecord(asRecord(payload)?.message)
  return message ? (message as TelegramMessage) : null
}

export function telegramUpdateId(payload: unknown): string {
  const id = asRecord(payload)?.update_id
  if (typeof id === 'number' && Number.isFinite(id)) return String(id)
  if (typeof id === 'string' && id.trim() !== '') return id.trim()
  return ''
}

function inboundText(message: TelegramMessage): string | null {
  const raw = typeof message.text === 'string' ? message.text : typeof message.caption === 'string' ? message.caption : ''
  const text = raw.trim()
  if (!text) return null
  return text.length > MAX_REPLY_TEXT ? text.slice(0, MAX_REPLY_TEXT) : text
}

function audioPointer(message: TelegramMessage): ReplyMedia | null {
  const source = message.voice ?? message.audio
  if (!source || typeof source.file_id !== 'string' || source.file_id.trim() === '') return null
  const contentType =
    typeof source.mime_type === 'string' && source.mime_type.trim() !== ''
      ? source.mime_type.trim()
      : message.voice
        ? 'audio/ogg'
        : 'audio/mpeg'
  const byteLength =
    typeof source.file_size === 'number' && Number.isInteger(source.file_size) && source.file_size >= 0
      ? source.file_size
      : 0
  return {
    kind: 'audio',
    contentType,
    providerMediaId: source.file_id.trim(),
    byteLength,
  }
}

export function telegramReplyContent(payload: unknown): { text: string | null; media: ReplyMedia | null } | null {
  const message = telegramMessage(payload)
  if (!message) return null
  const text = inboundText(message)
  const media = audioPointer(message)
  if (!text && !media) return null
  return { text, media }
}

function asMessageId(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (typeof value === 'string' && value.trim() !== '') return value.trim()
  return ''
}

function replyToMessageId(payload: unknown): string {
  const message = telegramMessage(payload)
  return asMessageId(message?.reply_to_message?.message_id) || asMessageId(message?.reply_to_message_id)
}

function parseAccept(value: string): Array<'text' | 'audio'> {
  try {
    const parsed = JSON.parse(value) as unknown
    if (!Array.isArray(parsed)) return ['text']
    return parsed.filter((item): item is 'text' | 'audio' => item === 'text' || item === 'audio')
  } catch {
    return ['text']
  }
}

function windowAccepts(window: OpenWindow, content: { text: string | null; media: ReplyMedia | null }): boolean {
  const accept = parseAccept(window.accept)
  if (content.media && !accept.includes('audio')) return false
  if (content.text && !accept.includes('text')) return false
  return Boolean(content.text || content.media)
}

async function markExpired(driver: SqlDriver, window: OpenWindow, now: string): Promise<void> {
  if (window.status === 'open' && window.expires_at <= now) {
    await driver.run(`UPDATE notivora_reply_windows SET status = 'expired' WHERE id = ? AND status = 'open'`, [window.id])
  }
}

async function loadOpenWindow(driver: SqlDriver, notificationId: string, now: string): Promise<OpenWindow | undefined> {
  const window = await driver.get<OpenWindow>(
    `SELECT id, notification_id, subject_id, policy, accept, status, expires_at, address
     FROM notivora_reply_windows
     WHERE notification_id = ?`,
    [notificationId],
  )
  if (!window) return undefined
  if (window.status === 'open' && window.expires_at <= now) {
    await markExpired(driver, window, now)
    return undefined
  }
  if (window.status !== 'open') return undefined
  return window
}

export async function lookupTelegramSubject(driver: SqlDriver, chatId: string): Promise<string | null> {
  if (!(await tableExists(driver, 'notivora_endpoints'))) return null
  const rows = await driver.all<{ subject_id: string }>(
    `SELECT DISTINCT subject_id FROM notivora_endpoints
     WHERE scope = 'subject' AND channel = 'telegram' AND address = ? AND revoked_at IS NULL`,
    [chatId],
  )
  return rows.length === 1 ? (rows[0]?.subject_id ?? null) : null
}

async function matchProviderThread(
  driver: SqlDriver,
  payload: unknown,
  subjectId: string,
  now: string,
  tenantId?: string,
): Promise<OpenWindow | undefined> {
  const messageId = replyToMessageId(payload)
  if (!messageId) return undefined
  const tenant = tenantNotificationSql('notification_id', tenantId)
  const delivery = await driver.get<{ notification_id: string }>(
    `SELECT notification_id FROM notivora_deliveries
     WHERE channel = 'telegram' AND provider_message_id = ? AND subject_id = ?${tenant.sql}
     ORDER BY created_at DESC, id DESC`,
    [messageId, subjectId, ...tenant.params],
  )
  if (!delivery) return undefined
  return loadOpenWindow(driver, delivery.notification_id, now)
}

async function openWindowsForSubject(
  driver: SqlDriver,
  subjectId: string,
  now: string,
  tenantId?: string,
): Promise<OpenWindow[]> {
  const tenant = tenantNotificationSql('notification_id', tenantId)
  const windows = await driver.all<OpenWindow>(
    `SELECT id, notification_id, subject_id, policy, accept, status, expires_at, address
     FROM notivora_reply_windows
     WHERE subject_id = ? AND status = 'open'${tenant.sql}`,
    [subjectId, ...tenant.params],
  )
  const open: OpenWindow[] = []
  for (const window of windows) {
    if (window.expires_at <= now) {
      await markExpired(driver, window, now)
      continue
    }
    open.push(window)
  }
  return open
}

export async function storeTelegramInbound(options: {
  driver: SqlDriver
  payload: unknown
  chatId: string
  eventId: string
  now: string
  tenantId?: string
}): Promise<{ event: ReplyEvent; notify: boolean } | null> {
  if (!(await tableExists(options.driver, 'notivora_inbound_messages'))) {
    throw new NotivoraError('FEATURE_NOT_ENABLED', 'Feature "replies" is not enabled.')
  }
  const content = telegramReplyContent(options.payload)
  if (!content) return null
  const subjectId = await lookupTelegramSubject(options.driver, options.chatId)
  if (!subjectId) return null

  const threaded = await matchProviderThread(options.driver, options.payload, subjectId, options.now, options.tenantId)
  const windows = await openWindowsForSubject(options.driver, subjectId, options.now, options.tenantId)
  const threadedOk = threaded && windowAccepts(threaded, content) ? threaded : undefined
  const eligible = windows.filter((window) => windowAccepts(window, content))
  const chosen = threadedOk ?? (!threaded && eligible.length === 1 ? eligible[0] : undefined)
  const correlation: ReplyCorrelation = threadedOk ? 'provider_thread' : chosen ? 'latest_open_window' : 'ambiguous'
  const inboundId = randomUUID()

  await options.driver.run(
    `INSERT INTO notivora_inbound_messages
      (id, window_id, notification_id, subject_id, channel, correlation, text, media_json, provider, provider_event_id, created_at)
     VALUES (?, ?, ?, ?, 'telegram', ?, ?, ?, 'telegram', ?, ?)`,
    [
      inboundId,
      chosen?.id ?? null,
      chosen?.notification_id ?? null,
      subjectId,
      correlation,
      content.text,
      content.media ? JSON.stringify(content.media) : null,
      options.eventId,
      options.now,
    ],
  )

  let notify = Boolean(chosen) || windows.length > 1 || Boolean(!chosen && windows.length === 1 && content.media)
  if (chosen && chosen.policy === 'first') {
    const closed = await options.driver.run(
      `UPDATE notivora_reply_windows SET status = 'answered' WHERE id = ? AND status = 'open'`,
      [chosen.id],
    )
    if (closed.changes !== 1) notify = false
  }
  return {
    notify,
    event: stampReplyEvent(
      {
        notificationId: chosen?.notification_id ?? '',
        subjectId,
        correlation,
        text: content.text,
        media: content.media,
      },
      inboundId,
    ),
  }
}
