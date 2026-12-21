import { randomUUID } from 'node:crypto'
import { NotivoraError } from '../errors.js'
import type { FeatureId } from '../features/ids.js'
import {
  hashReplyToken,
  MAX_REPLY_TEXT,
  type OnReply,
  type ReplyCorrelation,
  type ReplyEvent,
  type ReplyWindowRow,
} from '../replies.js'
import { stampReplyEvent } from '../reply-event.js'
import type { SqlDriver } from '../storage/driver.js'
import { tableExists } from '../storage/migrate.js'
import { inboundInsertColumns } from '../storage/schema.js'
import { normalizeEmailAddress } from '../suppressions.js'
import { RESEND_RECEIVING_URL, resolveResendApiKey, type FetchLike, type ResendCredentials } from './resend.js'
import { tenantNotificationSql } from './tenant-webhook.js'

interface OpenWindow extends ReplyWindowRow {
  address: string | null
  reply_token: string | null
}

interface CorrelatedReply {
  window: OpenWindow | null
  correlation: ReplyCorrelation
  subjectId: string
  notificationId: string | null
  text: string | null
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  return null
}

function dataOf(payload: unknown): Record<string, unknown> | null {
  return asRecord(asRecord(payload)?.data)
}

function headerValue(headers: unknown, name: string): string {
  const wanted = name.toLowerCase()
  if (Array.isArray(headers)) {
    for (const item of headers) {
      if (Array.isArray(item) && typeof item[0] === 'string' && typeof item[1] === 'string') {
        if (item[0].toLowerCase() === wanted) return item[1]
        continue
      }
      const record = asRecord(item)
      const key = typeof record?.name === 'string' ? record.name : typeof record?.key === 'string' ? record.key : ''
      const value = typeof record?.value === 'string' ? record.value : ''
      if (key.toLowerCase() === wanted && value) return value
    }
    return ''
  }
  const record = asRecord(headers)
  if (!record) return ''
  for (const [key, value] of Object.entries(record)) {
    if (key.toLowerCase() === wanted && typeof value === 'string') return value
  }
  return ''
}

export function extractEmailAddress(value: string): string {
  const angled = value.match(/<([^>]+)>/)
  return normalizeEmailAddress(angled?.[1] ?? value)
}

function inboundFrom(payload: unknown): string {
  const data = dataOf(payload)
  if (typeof data?.from === 'string' && data.from.trim() !== '') return extractEmailAddress(data.from)
  return ''
}

function rawEmailAddress(value: string): string {
  const angled = value.match(/<([^>]+)>/)
  return (angled?.[1] ?? value).trim()
}

function inboundRecipients(payload: unknown): string[] {
  const data = dataOf(payload)
  const values: string[] = []
  const push = (value: unknown) => {
    if (typeof value === 'string' && value.trim() !== '') values.push(rawEmailAddress(value))
    if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === 'string' && item.trim() !== '') values.push(rawEmailAddress(item))
      }
    }
  }
  push(data?.to)
  push(data?.cc)
  push(data?.received_for)
  return values
}

function inboundText(payload: unknown): string | null {
  const data = dataOf(payload)
  const raw =
    typeof data?.text === 'string'
      ? data.text
      : typeof data?.html === 'string'
        ? data.html.replace(/<[^>]+>/g, ' ')
        : ''
  const text = raw.trim()
  if (!text) return null
  return text.length > MAX_REPLY_TEXT ? text.slice(0, MAX_REPLY_TEXT) : text
}

function payloadHasText(payload: unknown): boolean {
  const data = dataOf(payload)
  const hasText = typeof data?.text === 'string' && data.text.trim() !== ''
  const hasHtml = typeof data?.html === 'string' && data.html.trim() !== ''
  return hasText || hasHtml
}

function payloadHasThreadHeaders(payload: unknown): boolean {
  return threadIds(payload).length > 0
}

function emailIdOf(payload: unknown): string {
  const data = dataOf(payload)
  return typeof data?.email_id === 'string' ? data.email_id.trim() : ''
}

export async function enrichResendInboundPayload(options: {
  payload: unknown
  databaseUrl: string
  installFeatures: FeatureId[]
  fallback?: Partial<ResendCredentials>
  includeEnv?: boolean
  fetch?: FetchLike
  tenantId?: string
}): Promise<unknown> {
  if (payloadHasText(options.payload) && payloadHasThreadHeaders(options.payload)) return options.payload
  const emailId = emailIdOf(options.payload)
  if (!emailId) return options.payload
  const apiKey = await resolveResendApiKey({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    tenantId: options.tenantId,
    fallback: options.fallback?.apiKey,
    includeEnv: options.includeEnv,
  })
  if (!apiKey) return options.payload
  const fetchImpl = options.fetch ?? fetch
  try {
    const response = await fetchImpl(`${RESEND_RECEIVING_URL}/${encodeURIComponent(emailId)}`, {
      method: 'GET',
      headers: { authorization: `Bearer ${apiKey}` },
    })
    if (!response.ok) return options.payload
    const received = asRecord(await response.json())
    const root = asRecord(options.payload)
    const data = dataOf(options.payload)
    if (!received || !root || !data) return options.payload
    return {
      ...root,
      data: {
        ...data,
        ...(typeof data.text !== 'string' && typeof received.text === 'string' ? { text: received.text } : {}),
        ...(typeof data.html !== 'string' && typeof received.html === 'string' ? { html: received.html } : {}),
        ...(data.headers === undefined && received.headers !== undefined ? { headers: received.headers } : {}),
        ...(typeof data.from !== 'string' && typeof received.from === 'string' ? { from: received.from } : {}),
        ...(data.to === undefined && received.to !== undefined ? { to: received.to } : {}),
      },
    }
  } catch {
    return options.payload
  }
}

function threadIds(payload: unknown): string[] {
  const data = dataOf(payload)
  const headers = data?.headers
  const chunks = [
    typeof data?.in_reply_to === 'string' ? data.in_reply_to : '',
    typeof data?.inReplyTo === 'string' ? data.inReplyTo : '',
    headerValue(headers, 'in-reply-to'),
    typeof data?.references === 'string' ? data.references : '',
    headerValue(headers, 'references'),
  ]
  const ids: string[] = []
  for (const chunk of chunks) {
    for (const part of chunk.split(/\s+/)) {
      const cleaned = part.replace(/^<|>$/g, '').trim()
      if (cleaned) ids.push(cleaned)
    }
  }
  return ids
}

function replyTokenFromRecipients(recipients: string[]): string | null {
  for (const address of recipients) {
    const local = address.split('@')[0] ?? ''
    if (local.toLowerCase().startsWith('n-') && local.length > 2) return local.slice(2)
  }
  return null
}

function windowOpen(window: OpenWindow, now: string): boolean {
  return window.status === 'open' && window.expires_at > now
}

async function markExpired(driver: SqlDriver, window: OpenWindow, now: string): Promise<void> {
  if (window.status === 'open' && window.expires_at <= now) {
    await driver.run(`UPDATE notivora_reply_windows SET status = 'expired' WHERE id = ? AND status = 'open'`, [window.id])
  }
}

async function loadOpenWindow(
  driver: SqlDriver,
  notificationId: string,
  now: string,
): Promise<OpenWindow | undefined> {
  const window = await driver.get<OpenWindow>(
    `SELECT id, notification_id, subject_id, policy, accept, status, expires_at, address, reply_token
     FROM notivora_reply_windows
     WHERE notification_id = ?`,
    [notificationId],
  )
  if (!window) return undefined
  if (!windowOpen(window, now)) {
    await markExpired(driver, window, now)
    return undefined
  }
  return window
}

function threadMatches(stored: string, candidate: string): boolean {
  if (stored === candidate) return true
  const local = candidate.split('@')[0] ?? ''
  return local === stored
}

async function matchProviderThread(
  driver: SqlDriver,
  payload: unknown,
  now: string,
  tenantId?: string,
): Promise<OpenWindow | undefined> {
  const tenant = tenantNotificationSql('notification_id', tenantId)
  for (const id of threadIds(payload)) {
    const delivery = await driver.get<{ notification_id: string; provider_message_id: string }>(
      `SELECT notification_id, provider_message_id FROM notivora_deliveries
       WHERE channel = 'email' AND provider_message_id IS NOT NULL
         AND (
           provider_message_id = ?
           OR (
             length(?) > length(provider_message_id)
             AND substr(?, 1, length(provider_message_id)) = provider_message_id
             AND substr(?, length(provider_message_id) + 1, 1) = '@'
           )
         )${tenant.sql}`,
      [id, id, id, id, ...tenant.params],
    )
    if (delivery && !threadMatches(delivery.provider_message_id, id)) continue
    if (!delivery) continue
    const window = await loadOpenWindow(driver, delivery.notification_id, now)
    if (window) return window
  }
  return undefined
}

async function matchReplyAddress(
  driver: SqlDriver,
  payload: unknown,
  now: string,
  tenantId?: string,
): Promise<OpenWindow | undefined> {
  const token = replyTokenFromRecipients(inboundRecipients(payload))
  if (!token) return undefined
  const hash = hashReplyToken(token)
  const tenant = tenantNotificationSql('notification_id', tenantId)
  const windows = await driver.all<OpenWindow>(
    `SELECT id, notification_id, subject_id, policy, accept, status, expires_at, address, reply_token
     FROM notivora_reply_windows
     WHERE reply_token = ? AND status = 'open' AND expires_at > ?${tenant.sql}`,
    [hash, now, ...tenant.params],
  )
  if (windows.length === 1) return windows[0]
  if (windows.length === 0) {
    const closed = await driver.all<OpenWindow>(
      `SELECT id, notification_id, subject_id, policy, accept, status, expires_at, address, reply_token
       FROM notivora_reply_windows
       WHERE reply_token = ? AND status = 'open' AND expires_at <= ?${tenant.sql}`,
      [hash, now, ...tenant.params],
    )
    for (const window of closed) await markExpired(driver, window, now)
  }
  return undefined
}

async function matchLatestOpenWindow(
  driver: SqlDriver,
  sender: string,
  now: string,
  tenantId?: string,
): Promise<OpenWindow | undefined> {
  if (!sender) return undefined
  const tenant = tenantNotificationSql('notification_id', tenantId)
  const windows = await driver.all<OpenWindow>(
    `SELECT id, notification_id, subject_id, policy, accept, status, expires_at, address, reply_token
     FROM notivora_reply_windows
     WHERE status = 'open' AND expires_at > ? AND lower(address) = ?${tenant.sql}`,
    [now, sender, ...tenant.params],
  )
  if (windows.length === 1) return windows[0]
  if (windows.length === 0 && sender) {
    const expired = await driver.all<OpenWindow>(
      `SELECT id, notification_id, subject_id, policy, accept, status, expires_at, address, reply_token
       FROM notivora_reply_windows
       WHERE status = 'open' AND expires_at <= ? AND lower(address) = ?${tenant.sql}`,
      [now, sender, ...tenant.params],
    )
    for (const window of expired) await markExpired(driver, window, now)
  }
  return undefined
}

async function subjectForSender(driver: SqlDriver, sender: string, tenantId?: string): Promise<string> {
  if (!sender) return ''
  const tenant = tenantNotificationSql('notification_id', tenantId)
  const rows = await driver.all<{ subject_id: string }>(
    `SELECT DISTINCT subject_id FROM notivora_deliveries
     WHERE channel = 'email' AND lower(address) = ?${tenant.sql}`,
    [sender, ...tenant.params],
  )
  return rows.length === 1 ? (rows[0]?.subject_id ?? '') : ''
}

export async function correlateResendInbound(options: {
  driver: SqlDriver
  payload: unknown
  now: string
  tenantId?: string
}): Promise<CorrelatedReply> {
  const sender = inboundFrom(options.payload)
  const text = inboundText(options.payload)
  const threaded = await matchProviderThread(options.driver, options.payload, options.now, options.tenantId)
  if (threaded) {
    return {
      window: threaded,
      correlation: 'provider_thread',
      subjectId: threaded.subject_id,
      notificationId: threaded.notification_id,
      text,
    }
  }
  const addressed = await matchReplyAddress(options.driver, options.payload, options.now, options.tenantId)
  if (addressed) {
    return {
      window: addressed,
      correlation: 'reply_address',
      subjectId: addressed.subject_id,
      notificationId: addressed.notification_id,
      text,
    }
  }
  const latest = await matchLatestOpenWindow(options.driver, sender, options.now, options.tenantId)
  if (latest) {
    return {
      window: latest,
      correlation: 'latest_open_window',
      subjectId: latest.subject_id,
      notificationId: latest.notification_id,
      text,
    }
  }
  return {
    window: null,
    correlation: 'ambiguous',
    subjectId: await subjectForSender(options.driver, sender, options.tenantId),
    notificationId: null,
    text,
  }
}

export async function storeResendInbound(options: {
  driver: SqlDriver
  payload: unknown
  eventId: string
  now: string
  tenantId?: string
}): Promise<{ event: ReplyEvent; notify: boolean }> {
  if (!(await tableExists(options.driver, 'notivora_inbound_messages'))) {
    throw new NotivoraError('FEATURE_NOT_ENABLED', 'Feature "replies" is not enabled.')
  }
  const correlated = await correlateResendInbound({
    driver: options.driver,
    payload: options.payload,
    now: options.now,
    tenantId: options.tenantId,
  })
  const inboundId = randomUUID()
  await options.driver.run(
    `INSERT INTO notivora_inbound_messages
      (${inboundInsertColumns(options.driver.dialect)})
     VALUES (?, ?, ?, ?, 'email', ?, ?, NULL, 'resend', ?, ?)`,
    [
      inboundId,
      correlated.window?.id ?? null,
      correlated.notificationId,
      correlated.subjectId,
      correlated.correlation,
      correlated.text,
      options.eventId,
      options.now,
    ],
  )
  let notify = true
  if (correlated.window && correlated.window.policy === 'first') {
    const closed = await options.driver.run(
      `UPDATE notivora_reply_windows SET status = 'answered' WHERE id = ? AND status = 'open'`,
      [correlated.window.id],
    )
    if (closed.changes !== 1) notify = false
  }
  return {
    notify,
    event: stampReplyEvent(
      {
        notificationId: correlated.notificationId ?? '',
        subjectId: correlated.subjectId,
        correlation: correlated.correlation,
        text: correlated.text,
        media: null,
      },
      inboundId,
    ),
  }
}

export async function finishResendInbound(options: {
  event: ReplyEvent
  onReply?: OnReply
}): Promise<void> {
  if (options.onReply) await options.onReply(options.event)
}
