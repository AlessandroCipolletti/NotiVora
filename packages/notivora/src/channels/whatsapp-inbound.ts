import { randomUUID } from 'node:crypto'
import { NotivoraError } from '../errors.js'
import { MAX_REPLY_TEXT, type ReplyAccept, type ReplyCorrelation, type ReplyEvent, type ReplyMedia, type ReplyWindowRow } from '../replies.js'
import { stampReplyEvent } from '../reply-event.js'
import type { SqlDriver } from '../storage/driver.js'
import { tableExists } from '../storage/migrate.js'
import { phonesMatch, usablePhone } from '../send/channels.js'
import { whatsappPhone } from './twilio-whatsapp.js'
import { tenantNotificationSql } from './tenant-webhook.js'

interface OpenWhatsAppWindow extends ReplyWindowRow {
  address: string | null
}

function inboundText(body: string): string | null {
  const text = body.trim()
  if (!text) return null
  return text.length > MAX_REPLY_TEXT ? text.slice(0, MAX_REPLY_TEXT) : text
}

function audioMedia(params: Record<string, string>): ReplyMedia | null {
  const count = Number(params.NumMedia ?? '0')
  if (count !== 1) return null
  const contentType = params.MediaContentType0?.trim() ?? ''
  if (!contentType.toLowerCase().startsWith('audio/')) return null
  const providerMediaId = params.MediaUrl0?.trim() ?? ''
  if (!providerMediaId) return null
  return {
    kind: 'audio',
    contentType,
    providerMediaId,
    byteLength: 0,
  }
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

function windowAccepts(window: OpenWhatsAppWindow, content: { text: string | null; media: ReplyMedia | null }): boolean {
  const accept = parseAccept(window.accept)
  if (content.media && !accept.includes('audio')) return false
  if (content.text && !accept.includes('text')) return false
  return Boolean(content.text || content.media)
}

async function markExpired(driver: SqlDriver, window: OpenWhatsAppWindow, now: string): Promise<void> {
  if (window.status === 'open' && window.expires_at <= now) {
    await driver.run(`UPDATE notivora_reply_windows SET status = 'expired' WHERE id = ? AND status = 'open'`, [window.id])
  }
}

async function findOpenWhatsAppWindows(
  driver: SqlDriver,
  from: string,
  now: string,
  tenantId?: string,
): Promise<OpenWhatsAppWindow[]> {
  const phone = whatsappPhone(from)
  if (!phone) return []
  const tenant = tenantNotificationSql('w.notification_id', tenantId)
  const windows = await driver.all<OpenWhatsAppWindow & { delivery_address: string | null }>(
    `SELECT w.id, w.notification_id, w.subject_id, w.policy, w.accept, w.status, w.expires_at, w.address,
            d.address AS delivery_address
     FROM notivora_reply_windows w
     JOIN notivora_deliveries d ON d.notification_id = w.notification_id
     WHERE w.status = 'open' AND d.channel = 'whatsapp'${tenant.sql}`,
    tenant.params,
  )
  const open: OpenWhatsAppWindow[] = []
  const seen = new Set<string>()
  for (const window of windows) {
    if (!phonesMatch(window.delivery_address ?? undefined, phone)) continue
    if (seen.has(window.id)) continue
    seen.add(window.id)
    if (window.expires_at <= now) {
      await markExpired(driver, window, now)
      continue
    }
    open.push(window)
  }
  return open
}

async function subjectForWhatsApp(driver: SqlDriver, phone: string, tenantId?: string): Promise<string> {
  if (!tenantId && (await tableExists(driver, 'notivora_endpoints'))) {
    const endpoints = await driver.all<{ subject_id: string; address: string }>(
      `SELECT subject_id, address FROM notivora_endpoints
       WHERE scope = 'subject' AND channel = 'whatsapp' AND revoked_at IS NULL`,
    )
    const subjects = [
      ...new Set(endpoints.filter((row) => phonesMatch(row.address, phone)).map((row) => row.subject_id)),
    ]
    if (subjects.length === 1) return subjects[0] ?? ''
  }
  const tenant = tenantNotificationSql('notification_id', tenantId)
  const rows = await driver.all<{ subject_id: string; address: string | null }>(
    `SELECT DISTINCT subject_id, address FROM notivora_deliveries WHERE channel = 'whatsapp'${tenant.sql}`,
    tenant.params,
  )
  const subjects = [
    ...new Set(rows.filter((row) => phonesMatch(row.address ?? undefined, phone)).map((row) => row.subject_id)),
  ]
  return subjects.length === 1 ? (subjects[0] ?? '') : ''
}

export async function touchWhatsAppSession(options: {
  driver: SqlDriver
  from: string
  now: string
  tenantId?: string
}): Promise<string> {
  const phone = whatsappPhone(options.from)
  if (!phone) return ''
  const subjectId = await subjectForWhatsApp(options.driver, phone, options.tenantId)
  if (!subjectId || !(await tableExists(options.driver, 'notivora_endpoints'))) return subjectId
  const expires = new Date(Date.parse(options.now) + 24 * 60 * 60 * 1000).toISOString()
  const existing = await options.driver.get<{ id: string }>(
    `SELECT id FROM notivora_endpoints
     WHERE scope = 'subject' AND subject_id = ? AND channel = 'whatsapp' AND revoked_at IS NULL
     ORDER BY id DESC`,
    [subjectId],
  )
  if (existing) {
    await options.driver.run(`UPDATE notivora_endpoints SET address = ?, session_expires_at = ? WHERE id = ?`, [
      phone,
      expires,
      existing.id,
    ])
    return subjectId
  }
  await options.driver.run(
    `INSERT INTO notivora_endpoints (id, scope, subject_id, tenant_id, channel, address, metadata_json, revoked_at, session_expires_at)
     VALUES (?, 'subject', ?, NULL, 'whatsapp', ?, NULL, NULL, ?)`,
    [randomUUID(), subjectId, phone, expires],
  )
  return subjectId
}

export async function storeWhatsAppInbound(options: {
  driver: SqlDriver
  from: string
  body: string
  params: Record<string, string>
  eventId: string
  now: string
  tenantId?: string
}): Promise<{ event: ReplyEvent; notify: boolean }> {
  if (!(await tableExists(options.driver, 'notivora_inbound_messages'))) {
    throw new NotivoraError('FEATURE_NOT_ENABLED', 'Feature "replies" is not enabled.')
  }
  const phone = whatsappPhone(options.from) ?? usablePhone(options.from) ?? ''
  const windows = await findOpenWhatsAppWindows(options.driver, options.from, options.now, options.tenantId)
  const text = inboundText(options.body)
  const media = audioMedia(options.params)
  const repliedSid = options.params.OriginalRepliedMessageSid?.trim() ?? ''
  let threaded: OpenWhatsAppWindow | undefined
  if (repliedSid) {
    const tenant = tenantNotificationSql('notification_id', options.tenantId)
    const delivery = await options.driver.get<{ notification_id: string }>(
      `SELECT notification_id FROM notivora_deliveries
       WHERE channel = 'whatsapp' AND provider_message_id = ?${tenant.sql}
       ORDER BY created_at DESC, id DESC`,
      [repliedSid, ...tenant.params],
    )
    if (delivery) {
      threaded = windows.find(
        (window) => window.notification_id === delivery.notification_id && windowAccepts(window, { text, media }),
      )
    }
  }
  const eligible = windows.filter((window) => windowAccepts(window, { text, media }))
  const chosen = threaded ?? (eligible.length === 1 && windows.length === 1 ? eligible[0] : undefined)
  const correlation: ReplyCorrelation = threaded ? 'provider_thread' : chosen ? 'latest_open_window' : 'ambiguous'
  const subjectId = chosen?.subject_id ?? (await subjectForWhatsApp(options.driver, phone, options.tenantId))
  const inboundId = randomUUID()
  await options.driver.run(
    `INSERT INTO notivora_inbound_messages
      (id, window_id, notification_id, subject_id, channel, correlation, text, media_json, provider, provider_event_id, created_at)
     VALUES (?, ?, ?, ?, 'whatsapp', ?, ?, ?, 'twilio-whatsapp', ?, ?)`,
    [
      inboundId,
      chosen?.id ?? null,
      chosen?.notification_id ?? null,
      subjectId,
      correlation,
      text,
      media ? JSON.stringify(media) : null,
      options.eventId,
      options.now,
    ],
  )
  let notify = Boolean(chosen) || windows.length > 1 || Boolean(!chosen && windows.length === 1 && media)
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
        text,
        media,
      },
      inboundId,
    ),
  }
}
