import { randomUUID } from 'node:crypto'
import { NotivoraError } from '../errors.js'
import type { OnReply, ReplyEvent } from '../replies.js'
import { stampReplyEvent } from '../reply-event.js'
import type { SqlDriver } from '../storage/driver.js'
import { tableExists } from '../storage/migrate.js'
import { correlateResendInbound, extractEmailAddress } from './resend-inbound.js'

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  return null
}

function headerList(value: unknown): Array<{ name: string; value: string }> {
  if (!Array.isArray(value)) return []
  const headers: Array<{ name: string; value: string }> = []
  for (const item of value) {
    const record = asRecord(item)
    const name = typeof record?.name === 'string' ? record.name : ''
    const headerValue = typeof record?.value === 'string' ? record.value : ''
    if (name && headerValue) headers.push({ name, value: headerValue })
  }
  return headers
}

function firstAddress(value: unknown): string {
  if (typeof value === 'string' && value.trim() !== '') return extractEmailAddress(value)
  if (Array.isArray(value) && typeof value[0] === 'string') return extractEmailAddress(value[0])
  return ''
}

function splitAddresses(value: string): string[] {
  return value
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '')
}

function addressList(value: unknown): string[] {
  if (typeof value === 'string' && value.trim() !== '') return splitAddresses(value)
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => (typeof item === 'string' && item.trim() !== '' ? splitAddresses(item) : []))
}

function textFromContent(content: string): string {
  const split = content.split(/\r?\n\r?\n/)
  if (split.length > 1 && /^[\w-]+:/m.test(split[0] ?? '')) {
    return split.slice(1).join('\n\n').trim()
  }
  return content.trim()
}

function headersFromRaw(content: string): Array<{ name: string; value: string }> {
  const split = content.split(/\r?\n\r?\n/)
  const head = split[0] ?? ''
  if (split.length < 2 || !/^[\w-]+:/m.test(head)) return []
  const headers: Array<{ name: string; value: string }> = []
  let current: { name: string; value: string } | null = null
  for (const line of head.split(/\r?\n/)) {
    if (/^\s/.test(line) && current) {
      current.value = `${current.value} ${line.trim()}`.trim()
      continue
    }
    const index = line.indexOf(':')
    if (index <= 0) continue
    current = { name: line.slice(0, index).trim(), value: line.slice(index + 1).trim() }
    if (current.name && current.value) headers.push(current)
  }
  return headers
}

function headerValue(headers: Array<{ name: string; value: string }>, name: string): string {
  const wanted = name.toLowerCase()
  return headers.find((header) => header.name.toLowerCase() === wanted)?.value ?? ''
}

export function sesNotificationType(payload: unknown): string {
  const record = asRecord(payload)
  const type = record?.notificationType ?? record?.eventType
  return typeof type === 'string' ? type : ''
}

export function sesMailMessageId(payload: unknown): string {
  const mail = asRecord(asRecord(payload)?.mail)
  return typeof mail?.messageId === 'string' ? mail.messageId.trim() : ''
}

export function sesBounceAddress(payload: unknown): string {
  const bounce = asRecord(asRecord(payload)?.bounce)
  const recipients = bounce?.bouncedRecipients
  if (Array.isArray(recipients)) {
    const first = asRecord(recipients[0])
    if (typeof first?.emailAddress === 'string') return extractEmailAddress(first.emailAddress)
  }
  const mail = asRecord(asRecord(payload)?.mail)
  return firstAddress(mail?.destination)
}

export function sesComplaintAddress(payload: unknown): string {
  const complaint = asRecord(asRecord(payload)?.complaint)
  const recipients = complaint?.complainedRecipients
  if (Array.isArray(recipients)) {
    const first = asRecord(recipients[0])
    if (typeof first?.emailAddress === 'string') return extractEmailAddress(first.emailAddress)
  }
  const mail = asRecord(asRecord(payload)?.mail)
  return firstAddress(mail?.destination)
}

export function sesInboundPayload(payload: unknown): unknown {
  const record = asRecord(payload) ?? {}
  const mail = asRecord(record.mail) ?? {}
  const common = asRecord(mail.commonHeaders) ?? {}
  const listed = headerList(mail.headers)
  const raw = typeof record.content === 'string' ? record.content : ''
  const headers = listed.length > 0 ? listed : headersFromRaw(raw)
  const content = raw ? textFromContent(raw) : ''
  const text =
    typeof record.text === 'string' && record.text.trim() !== ''
      ? record.text
      : content
  return {
    type: 'email.received',
    data: {
      from: firstAddress(mail.source) || firstAddress(common.from) || firstAddress(headerValue(headers, 'from')),
      to: [
        ...addressList(mail.destination),
        ...addressList(common.to),
        ...addressList(record.receipt && asRecord(record.receipt)?.recipients),
        ...addressList(headerValue(headers, 'to')),
        ...addressList(headerValue(headers, 'cc')),
      ],
      text,
      headers,
    },
  }
}

export async function storeSesInbound(options: {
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
    payload: sesInboundPayload(options.payload),
    now: options.now,
    tenantId: options.tenantId,
  })
  const inboundId = randomUUID()
  await options.driver.run(
    `INSERT INTO notivora_inbound_messages
      (id, window_id, notification_id, subject_id, channel, correlation, text, media_json, provider, provider_event_id, created_at)
     VALUES (?, ?, ?, ?, 'email', ?, ?, NULL, 'ses', ?, ?)`,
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

export async function finishSesInbound(options: {
  event: ReplyEvent
  onReply?: OnReply
}): Promise<void> {
  if (options.onReply) await options.onReply(options.event)
}
