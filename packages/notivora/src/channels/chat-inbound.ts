import { randomUUID } from 'node:crypto'
import { NotivoraError } from '../errors.js'
import { MAX_REPLY_TEXT, type ReplyCorrelation, type ReplyEvent, type ReplyWindowRow } from '../replies.js'
import { stampReplyEvent } from '../reply-event.js'
import type { SqlDriver } from '../storage/driver.js'
import { tableExists } from '../storage/migrate.js'
import { tenantNotificationSql } from './tenant-webhook.js'

interface OpenChatWindow extends ReplyWindowRow {
  address: string | null
}

function inboundText(body: string): string | null {
  const text = body.trim()
  if (!text) return null
  return text.length > MAX_REPLY_TEXT ? text.slice(0, MAX_REPLY_TEXT) : text
}

async function markExpired(driver: SqlDriver, window: OpenChatWindow, now: string): Promise<void> {
  if (window.status === 'open' && window.expires_at <= now) {
    await driver.run(`UPDATE notivora_reply_windows SET status = 'expired' WHERE id = ? AND status = 'open'`, [window.id])
  }
}

export async function findOpenChatWindows(options: {
  driver: SqlDriver
  channel: 'slack' | 'discord'
  now: string
  tenantId?: string
}): Promise<OpenChatWindow[]> {
  const tenant = tenantNotificationSql('w.notification_id', options.tenantId)
  const windows = await options.driver.all<OpenChatWindow>(
    `SELECT w.id, w.notification_id, w.subject_id, w.policy, w.accept, w.status, w.expires_at, w.address
     FROM notivora_reply_windows w
     JOIN notivora_deliveries d ON d.notification_id = w.notification_id
     WHERE w.status = 'open' AND d.channel = ?${tenant.sql}`,
    [options.channel, ...tenant.params],
  )
  const open: OpenChatWindow[] = []
  const seen = new Set<string>()
  for (const window of windows) {
    if (seen.has(window.id)) continue
    seen.add(window.id)
    if (window.expires_at <= options.now) {
      await markExpired(options.driver, window, options.now)
      continue
    }
    open.push(window)
  }
  return open
}

export async function storeChatInbound(options: {
  driver: SqlDriver
  channel: 'slack' | 'discord'
  provider: 'slack' | 'discord'
  body: string
  eventId: string
  now: string
  tenantId?: string
  threadMessageId?: string
}): Promise<{ event: ReplyEvent; notify: boolean }> {
  if (!(await tableExists(options.driver, 'notivora_inbound_messages'))) {
    throw new NotivoraError('FEATURE_NOT_ENABLED', 'Feature "replies" is not enabled.')
  }
  const windows = await findOpenChatWindows({
    driver: options.driver,
    channel: options.channel,
    now: options.now,
    tenantId: options.tenantId,
  })
  let threaded: OpenChatWindow | undefined
  if (options.threadMessageId) {
    const tenant = tenantNotificationSql('notification_id', options.tenantId)
    const delivery = await options.driver.get<{ notification_id: string }>(
      `SELECT notification_id FROM notivora_deliveries
       WHERE channel = ? AND provider_message_id = ?${tenant.sql}
       ORDER BY created_at DESC, id DESC`,
      [options.channel, options.threadMessageId, ...tenant.params],
    )
    if (delivery) {
      threaded = windows.find((window) => window.notification_id === delivery.notification_id)
    }
  }
  const chosen = threaded ?? (windows.length === 1 ? windows[0] : undefined)
  const correlation: ReplyCorrelation = threaded ? 'provider_thread' : chosen ? 'latest_open_window' : 'ambiguous'
  const text = inboundText(options.body)
  const inboundId = randomUUID()
  await options.driver.run(
    `INSERT INTO notivora_inbound_messages
      (id, window_id, notification_id, subject_id, channel, correlation, text, media_json, provider, provider_event_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
    [
      inboundId,
      chosen?.id ?? null,
      chosen?.notification_id ?? null,
      chosen?.subject_id ?? '',
      options.channel,
      correlation,
      text,
      options.provider,
      options.eventId,
      options.now,
    ],
  )
  let notify = Boolean(chosen) || windows.length > 1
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
        subjectId: chosen?.subject_id ?? '',
        correlation,
        text,
        media: null,
      },
      inboundId,
    ),
  }
}
