import { isoNow, systemClock, type Clock } from '../clock.js'
import { isNotivoraError } from '../errors.js'
import { withDriver, withDriverRead } from '../runtime/config-store.js'
import type { SqlDriver } from '../storage/driver.js'
import type { RenderedChannels } from '../templates.js'
import type { SendChannel, SendRecipient, TransportAdapter, TransportResult } from './types.js'
import { redactSlackWebhookUrl } from '../channels/slack.js'
import { redactDiscordWebhookUrl } from '../channels/discord.js'
import { appendActionLinks, appendActionLinksHtml, appendSmsActionReplies, readActionLinks } from '../actions.js'
import { SEND_TIMEOUT_MS, withSendTimeout } from './timeout.js'

const MAX_ATTEMPTS = 5
const BACKOFF_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 60 * 60_000] as const
export const DISPATCH_PAGE_SIZE = 100
export const STALE_CLAIM_MS = 15 * 60_000
export { SEND_TIMEOUT_MS }

interface DueDeliveryRow {
  id: string
  notification_id: string
  subject_id: string
  channel: string
  address: string | null
  status: string
  attempts: number
  next_attempt_at: string
}

interface NotificationPayloadRow {
  data_json: string
  tenant_id: string | null
}

export interface DispatchResult {
  claimed: number
  sent: number
  retried: number
  failed: number
}

function recipientFrom(row: DueDeliveryRow, stored?: SendRecipient): SendRecipient {
  const to: SendRecipient = { subjectId: stored?.subjectId ?? row.subject_id }
  if (stored?.email) to.email = stored.email
  if (stored?.phone) to.phone = stored.phone
  if (stored?.locale) to.locale = stored.locale
  if (!to.email && row.channel === 'email' && row.address) to.email = row.address
  if (!to.phone && (row.channel === 'sms' || row.channel === 'whatsapp') && row.address) to.phone = row.address
  return to
}

function readPayload(dataJson: string): {
  inline: { title?: string; body?: string }
  rendered?: RenderedChannels
  headers?: Record<string, string>
  headersBySubject?: Record<string, Record<string, string>>
  to?: SendRecipient
  recipients?: SendRecipient[]
  data?: Record<string, string>
  smsActionReply?: boolean
} {
  try {
    const parsed = JSON.parse(dataJson) as {
      inline?: { title?: string; body?: string }
      rendered?: RenderedChannels
      headers?: Record<string, string>
      headersBySubject?: Record<string, Record<string, string>>
      to?: SendRecipient
      recipients?: SendRecipient[]
      data?: Record<string, string>
      smsActionReply?: boolean
    }
    return {
      inline: parsed.inline ?? {},
      rendered: parsed.rendered,
      headers: parsed.headers,
      headersBySubject: parsed.headersBySubject,
      to: parsed.to,
      recipients: parsed.recipients,
      data: parsed.data,
      smsActionReply: parsed.smsActionReply === true,
    }
  } catch {
    return { inline: {} }
  }
}

function storedRecipient(payload: ReturnType<typeof readPayload>, subjectId: string): SendRecipient | undefined {
  return payload.recipients?.find((recipient) => recipient.subjectId === subjectId) ?? payload.to
}

function storedHeaders(
  payload: ReturnType<typeof readPayload>,
  subjectId: string,
): Record<string, string> | undefined {
  return payload.headersBySubject?.[subjectId] ?? payload.headers
}

function copyForChannel(
  channel: string,
  payload: { inline: { title?: string; body?: string }; rendered?: RenderedChannels },
): { title?: string; body?: string; html?: string; providerTemplateId?: string; language?: string } {
  const rendered = payload.rendered
  if (channel === 'email' && rendered?.email) {
    if ('providerTemplateId' in rendered.email) {
      return { title: rendered.email.providerTemplateId, providerTemplateId: rendered.email.providerTemplateId }
    }
    return {
      title: rendered.email.subject,
      body: rendered.email.text,
      ...(rendered.email.html ? { html: rendered.email.html } : {}),
    }
  }
  if (channel === 'sms' && rendered?.sms) return { body: rendered.sms.text }
  if (channel === 'telegram' && rendered?.sms) return { body: rendered.sms.text }
  if (channel === 'slack' && rendered?.sms) return { body: rendered.sms.text }
  if (channel === 'discord' && rendered?.sms) return { body: rendered.sms.text }
  if (channel === 'web_push' && rendered?.inApp) return { title: rendered.inApp.title, body: rendered.inApp.body }
  if (channel === 'in_app' && rendered?.inApp) return { title: rendered.inApp.title, body: rendered.inApp.body }
  if (channel === 'whatsapp') {
    return {
      title: payload.inline.title,
      body: payload.inline.body,
      ...(rendered?.whatsapp
        ? { providerTemplateId: rendered.whatsapp.providerTemplate, language: rendered.whatsapp.language }
        : {}),
    }
  }
  return payload.inline
}

function classify(
  result: void | TransportResult,
): { ok: true; providerMessageId?: string } | { ok: false; retry: boolean; errorCode: string } {
  if (!result) return { ok: true }
  const errorCode = result.errorCode
    ? redactDiscordWebhookUrl(redactSlackWebhookUrl(result.errorCode))
    : undefined
  if (result.retry) return { ok: false, retry: true, errorCode: errorCode ?? 'RETRYABLE' }
  if (errorCode) return { ok: false, retry: false, errorCode }
  return { ok: true, ...(result.providerMessageId ? { providerMessageId: result.providerMessageId } : {}) }
}

async function rememberAcceptedSend(
  driver: SqlDriver,
  id: string,
  acceptedAt: string,
  providerMessageId?: string,
): Promise<void> {
  await driver.run(
    `UPDATE notivora_deliveries
     SET accepted_at = ?, provider_message_id = COALESCE(?, provider_message_id)
     WHERE id = ? AND status = 'sending'`,
    [acceptedAt, providerMessageId ?? null, id],
  )
}

async function markSuccess(driver: SqlDriver, id: string, sentAt: string, providerMessageId?: string): Promise<void> {
  await driver.run(
    `UPDATE notivora_deliveries
     SET status = 'sent', sent_at = ?, last_error_code = NULL, attempts = attempts + 1, provider_message_id = COALESCE(?, provider_message_id), claimed_at = NULL
     WHERE id = ? AND status = 'sending'`,
    [sentAt, providerMessageId ?? null, id],
  )
}

async function markRetryable(driver: SqlDriver, row: DueDeliveryRow, now: string, errorCode: string): Promise<'retried' | 'failed'> {
  const attempts = row.attempts + 1
  if (attempts >= MAX_ATTEMPTS) {
    await driver.run(
      `UPDATE notivora_deliveries
       SET status = 'failed', attempts = ?, last_error_code = ?, claimed_at = NULL
       WHERE id = ? AND status = 'sending'`,
      [attempts, errorCode, row.id],
    )
    return 'failed'
  }
  const delay = BACKOFF_MS[attempts - 1] ?? BACKOFF_MS[BACKOFF_MS.length - 1]
  const nextAttemptAt = new Date(Date.parse(now) + delay).toISOString()
  await driver.run(
    `UPDATE notivora_deliveries
     SET status = 'queued', attempts = ?, last_error_code = ?, next_attempt_at = ?, claimed_at = NULL
     WHERE id = ? AND status = 'sending'`,
    [attempts, errorCode, nextAttemptAt, row.id],
  )
  return 'retried'
}

async function markFailed(driver: SqlDriver, row: DueDeliveryRow, errorCode: string): Promise<void> {
  await driver.run(
    `UPDATE notivora_deliveries
     SET status = 'failed', attempts = attempts + 1, last_error_code = ?, claimed_at = NULL
     WHERE id = ? AND status = 'sending'`,
    [errorCode, row.id],
  )
}

async function reclaimStaleSending(driver: SqlDriver, clock: Clock): Promise<void> {
  const now = isoNow(clock)
  const staleBefore = new Date(clock.now().getTime() - STALE_CLAIM_MS).toISOString()
  await driver.run(
    `UPDATE notivora_deliveries
     SET status = 'sent', sent_at = COALESCE(sent_at, ?), last_error_code = NULL, attempts = attempts + 1, claimed_at = NULL
     WHERE status = 'sending'
       AND (
         (accepted_at IS NOT NULL AND accepted_at <> '')
         OR (provider_message_id IS NOT NULL AND provider_message_id <> '')
       )
       AND (claimed_at IS NULL OR claimed_at <= ?)`,
    [now, staleBefore],
  )
  await driver.run(
    `UPDATE notivora_deliveries
     SET status = 'queued', claimed_at = NULL
     WHERE status = 'sending' AND (claimed_at IS NULL OR claimed_at <= ?)`,
    [staleBefore],
  )
}

export async function dispatchDue(options: {
  databaseUrl: string
  transport?: TransportAdapter
  clock?: Clock
  notificationId?: string
  deliveryId?: string
  sendTimeoutMs?: number
}): Promise<DispatchResult> {
  const clock = options.clock ?? systemClock
  const sendTimeoutMs = options.sendTimeoutMs ?? SEND_TIMEOUT_MS
  const result: DispatchResult = { claimed: 0, sent: 0, retried: 0, failed: 0 }

  const now = isoNow(clock)
  await withDriver(options.databaseUrl, (driver) => reclaimStaleSending(driver, clock))
  const due = await withDriverRead(options.databaseUrl, async (driver) => {
    if (options.deliveryId) {
      return driver.all<DueDeliveryRow>(
        `SELECT id, notification_id, subject_id, channel, address, status, attempts, next_attempt_at
         FROM notivora_deliveries
         WHERE id = ? AND status = 'queued' AND next_attempt_at <= ?
         ORDER BY next_attempt_at, id`,
        [options.deliveryId, now],
      )
    }
    if (options.notificationId) {
      return driver.all<DueDeliveryRow>(
        `SELECT id, notification_id, subject_id, channel, address, status, attempts, next_attempt_at
         FROM notivora_deliveries
         WHERE notification_id = ? AND status = 'queued' AND next_attempt_at <= ?
         ORDER BY next_attempt_at, id
         LIMIT ?`,
        [options.notificationId, now, DISPATCH_PAGE_SIZE],
      )
    }
    return driver.all<DueDeliveryRow>(
      `SELECT id, notification_id, subject_id, channel, address, status, attempts, next_attempt_at
       FROM notivora_deliveries
       WHERE status = 'queued' AND next_attempt_at <= ?
       ORDER BY next_attempt_at, id
       LIMIT ?`,
      [now, DISPATCH_PAGE_SIZE],
    )
  })

  for (const row of due) {
    if (row.channel !== 'in_app' && !options.transport) continue
    const claimedAt = isoNow(clock)
    const claimed = await withDriver(options.databaseUrl, (driver) =>
      driver.run(
        `UPDATE notivora_deliveries
         SET status = 'sending', claimed_at = ?
         WHERE id = ? AND status = 'queued' AND next_attempt_at <= ?`,
        [claimedAt, row.id, claimedAt],
      ),
    )
    if (claimed.changes === 0) continue
    result.claimed += 1

    const loaded = await withDriverRead(options.databaseUrl, async (driver) => {
      const current = await driver.get<DueDeliveryRow>(
        `SELECT id, notification_id, subject_id, channel, address, status, attempts, next_attempt_at
         FROM notivora_deliveries WHERE id = ?`,
        [row.id],
      )
      if (!current) return undefined
      const notification = await driver.get<NotificationPayloadRow>(
        'SELECT data_json, tenant_id FROM notivora_notifications WHERE id = ?',
        [row.notification_id],
      )
      return { current, notification }
    })
    if (!loaded) continue
    const { current, notification } = loaded

    if (current.channel === 'in_app') {
      await withDriver(options.databaseUrl, (driver) => markSuccess(driver, row.id, isoNow(clock)))
      result.sent += 1
      continue
    }

    const payload = readPayload(notification?.data_json ?? '{}')
    const copy = copyForChannel(current.channel, payload)
    const actionLinks = readActionLinks(notification?.data_json, current.subject_id)
    const smsReplyActions = current.channel === 'sms' && payload.smsActionReply === true
    const body = smsReplyActions
      ? appendSmsActionReplies(copy.body, actionLinks)
      : appendActionLinks(copy.body, actionLinks)
    const html = appendActionLinksHtml(copy.html, actionLinks)

    let outcome: { ok: true; providerMessageId?: string } | { ok: false; retry: boolean; errorCode: string }
    try {
      outcome = classify(
        await withSendTimeout(
          Promise.resolve(
            options.transport?.send({
              channel: current.channel as SendChannel,
              to: recipientFrom(current, storedRecipient(payload, current.subject_id)),
              title: copy.title,
              body,
              ...(html ? { html } : {}),
              ...(copy.providerTemplateId ? { providerTemplateId: copy.providerTemplateId } : {}),
              ...(copy.language ? { language: copy.language } : {}),
              ...(payload.data ? { data: payload.data } : {}),
              ...(current.channel === 'email' && storedHeaders(payload, current.subject_id)
                ? { headers: storedHeaders(payload, current.subject_id) }
                : {}),
              ...(notification?.tenant_id ? { tenantId: notification.tenant_id } : {}),
              ...(actionLinks.length > 0 ? { actionLinks } : {}),
            }),
          ),
          sendTimeoutMs,
        ),
      )
    } catch (error) {
      if (isNotivoraError(error) && error.code === 'TEMPLATE_DATA_INVALID') {
        outcome = { ok: false, retry: false, errorCode: 'TEMPLATE_DATA_INVALID' }
      } else {
        outcome = { ok: false, retry: true, errorCode: 'TRANSPORT_ERROR' }
      }
    }

    const finishedAt = isoNow(clock)
    if (outcome.ok) {
      await withDriver(options.databaseUrl, async (driver) => {
        await rememberAcceptedSend(driver, row.id, finishedAt, outcome.providerMessageId)
        await markSuccess(driver, row.id, finishedAt, outcome.providerMessageId)
      })
      result.sent += 1
      continue
    }
    if (outcome.errorCode === 'NO_ADAPTER') {
      await withDriver(options.databaseUrl, (driver) =>
        driver.run(
          `UPDATE notivora_deliveries SET status = 'queued', claimed_at = NULL WHERE id = ? AND status = 'sending'`,
          [row.id],
        ),
      )
      result.claimed -= 1
      continue
    }
    if (!outcome.retry) {
      await withDriver(options.databaseUrl, (driver) => markFailed(driver, current, outcome.errorCode))
      result.failed += 1
      continue
    }
    const retry = await withDriver(options.databaseUrl, (driver) =>
      markRetryable(driver, current, finishedAt, outcome.errorCode),
    )
    if (retry === 'failed') result.failed += 1
    else result.retried += 1
  }

  return result
}
