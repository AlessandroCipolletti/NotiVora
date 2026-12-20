import { isoNow, systemClock, type Clock } from '../clock.js'
import { NotivoraError } from '../errors.js'
import type { FeatureId } from '../features/ids.js'
import type { OnReply, ReplyEvent } from '../replies.js'
import { listTenantOverrides, withDriver } from '../runtime/config-store.js'
import { resolveEffectiveFeatures } from '../runtime/secrets.js'
import type { SqlDriver } from '../storage/driver.js'
import { tableExists } from '../storage/migrate.js'
import { normalizeEmailAddress } from '../suppressions.js'
import { enrichResendInboundPayload, finishResendInbound, storeResendInbound } from './resend-inbound.js'
import { resolveResendWebhookSecret, type FetchLike, type ResendCredentials } from './resend.js'
import { verifySvixSignature } from './svix.js'
import { tenantNotificationSql } from './tenant-webhook.js'

export interface ResendWebhookResult {
  status: number
  body: Record<string, unknown>
}

interface DeliveryMatch {
  id: string
  address: string | null
  status: string
}

function header(headers: Headers, name: string): string {
  return headers.get(name)?.trim() ?? ''
}

function isUniqueConflict(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /unique|duplicate/i.test(message)
}

function payloadId(payload: unknown): string {
  if (payload !== null && typeof payload === 'object' && !Array.isArray(payload)) {
    const record = payload as { id?: unknown; data?: { id?: unknown } }
    if (typeof record.id === 'string' && record.id.trim() !== '') return record.id.trim()
    if (typeof record.data?.id === 'string' && record.data.id.trim() !== '') return record.data.id.trim()
  }
  return ''
}

function eventType(payload: unknown): string {
  if (payload !== null && typeof payload === 'object' && !Array.isArray(payload)) {
    const type = (payload as { type?: unknown }).type
    if (typeof type === 'string') return type
  }
  return ''
}

function emailId(payload: unknown): string {
  if (payload !== null && typeof payload === 'object' && !Array.isArray(payload)) {
    const data = (payload as { data?: { email_id?: unknown } }).data
    if (typeof data?.email_id === 'string' && data.email_id.trim() !== '') return data.email_id.trim()
  }
  return ''
}

function payloadAddress(payload: unknown): string {
  if (payload !== null && typeof payload === 'object' && !Array.isArray(payload)) {
    const to = (payload as { data?: { to?: unknown } }).data?.to
    if (typeof to === 'string' && to.trim() !== '') return normalizeEmailAddress(to)
    if (Array.isArray(to) && typeof to[0] === 'string' && to[0].trim() !== '') {
      return normalizeEmailAddress(to[0])
    }
  }
  return ''
}

async function applyEvent(options: {
  driver: SqlDriver
  payload: unknown
  receivedAt: string
  tenantId?: string
}): Promise<void> {
  const type = eventType(options.payload)
  const messageId = emailId(options.payload)
  if (!messageId) return
  const tenant = tenantNotificationSql('notification_id', options.tenantId)
  const delivery = await options.driver.get<DeliveryMatch>(
    `SELECT id, address, status FROM notivora_deliveries
     WHERE provider_message_id = ? AND channel = 'email'${tenant.sql}`,
    [messageId, ...tenant.params],
  )
  if (!delivery) return
  if (type === 'email.delivered') {
    await options.driver.run(`UPDATE notivora_deliveries SET status = 'delivered' WHERE id = ?`, [delivery.id])
    return
  }
  if (type !== 'email.bounced' && type !== 'email.complained') return
  const reason = type === 'email.complained' ? 'complaint' : 'bounce'
  const address = normalizeEmailAddress(delivery.address ?? payloadAddress(options.payload))
  await options.driver.run(`UPDATE notivora_deliveries SET status = 'bounced' WHERE id = ?`, [delivery.id])
  if (!address) return
  try {
    await options.driver.run(
      `INSERT INTO notivora_suppressions (address, kind, reason, created_at) VALUES (?, 'email', ?, ?)`,
      [address, reason, options.receivedAt],
    )
  } catch (error) {
    if (!isUniqueConflict(error)) throw error
  }
  await options.driver.run(
    `UPDATE notivora_deliveries
     SET status = 'cancelled'
     WHERE status = 'queued' AND channel = 'email' AND lower(address) = ? AND id != ?${tenant.sql}`,
    [address, delivery.id, ...tenant.params],
  )
}

export async function isResendWebhookEnabled(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
}): Promise<boolean> {
  const install = await resolveEffectiveFeatures({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
  })
  if (install.features.includes('resend')) return true
  return withDriver(options.databaseUrl, async (driver) => {
    if (!(await tableExists(driver, 'notivora_feature_config'))) return false
    const tenants = await listTenantOverrides(driver)
    for (const tenantId of tenants) {
      const resolved = await resolveEffectiveFeatures({
        databaseUrl: options.databaseUrl,
        installFeatures: options.installFeatures,
        tenantId,
      })
      if (resolved.features.includes('resend')) return true
    }
    return false
  })
}

async function repliesSelected(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
}): Promise<boolean> {
  const install = await resolveEffectiveFeatures({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
  })
  if (install.features.includes('replies')) return true
  return withDriver(options.databaseUrl, async (driver) => {
    if (!(await tableExists(driver, 'notivora_feature_config'))) return false
    const tenants = await listTenantOverrides(driver)
    for (const tenantId of tenants) {
      const resolved = await resolveEffectiveFeatures({
        databaseUrl: options.databaseUrl,
        installFeatures: options.installFeatures,
        tenantId,
      })
      if (resolved.features.includes('replies')) return true
    }
    return false
  })
}

export async function handleResendWebhook(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  rawBody: string
  headers: Headers
  clock?: Clock
  fallback?: Partial<ResendCredentials>
  includeEnv?: boolean
  fetch?: FetchLike
  onReply?: OnReply
  tenantId?: string
}): Promise<ResendWebhookResult> {
  const clock = options.clock ?? systemClock
  const enabled = await isResendWebhookEnabled({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
  })
  if (!enabled) {
    return { status: 404, body: { code: 'NOT_FOUND' } }
  }
  const secret = await resolveResendWebhookSecret({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    tenantId: options.tenantId,
    tenantOnly: options.tenantId !== undefined,
    fallback: options.tenantId !== undefined ? undefined : options.fallback?.webhookSecret,
    includeEnv: options.tenantId !== undefined ? false : options.includeEnv,
  })
  const valid =
    Boolean(secret) &&
    verifySvixSignature({
      secret: secret ?? '',
      payload: options.rawBody,
      headers: {
        id: header(options.headers, 'svix-id'),
        timestamp: header(options.headers, 'svix-timestamp'),
        signature: header(options.headers, 'svix-signature'),
      },
      now: clock.now(),
    })
  if (!valid) {
    return { status: 401, body: { code: 'INBOUND_SIGNATURE_INVALID' } }
  }

  let payload: unknown
  try {
    payload = options.rawBody ? (JSON.parse(options.rawBody) as unknown) : {}
  } catch {
    throw new NotivoraError('INVALID_INPUT', 'Request body must be JSON.')
  }

  const eventId = header(options.headers, 'svix-id') || payloadId(payload)
  if (!eventId) {
    throw new NotivoraError('INVALID_INPUT', 'Webhook event id is required.')
  }
  const receivedAt = isoNow(clock)
  const inbound = eventType(payload) === 'email.received'
  const correlate =
    inbound &&
    (await repliesSelected({
      databaseUrl: options.databaseUrl,
      installFeatures: options.installFeatures,
    }))
  if (correlate) {
    payload = await enrichResendInboundPayload({
      payload,
      databaseUrl: options.databaseUrl,
      installFeatures: options.installFeatures,
      fallback: options.fallback,
      includeEnv: options.includeEnv,
      fetch: options.fetch,
      tenantId: options.tenantId,
    })
  }
  let reply: ReplyEvent | undefined
  let notify = false
  let duplicate = false
  await withDriver(options.databaseUrl, async (driver) => {
    try {
      await driver.transaction(async (tx) => {
        await tx.run(
          `INSERT INTO notivora_provider_events (provider, event_id, received_at) VALUES ('resend', ?, ?)`,
          [eventId, receivedAt],
        )
        if (correlate) {
          const stored = await storeResendInbound({
            driver: tx,
            payload,
            eventId,
            now: receivedAt,
            tenantId: options.tenantId,
          })
          reply = stored.event
          notify = stored.notify
          return
        }
        if (!inbound) await applyEvent({ driver: tx, payload, receivedAt, tenantId: options.tenantId })
      })
    } catch (error) {
      if (!isUniqueConflict(error)) throw error
      duplicate = true
    }
  })
  if (reply && notify && !duplicate) {
    try {
      await finishResendInbound({ event: reply, onReply: options.onReply })
    } catch {
      // The inbound row stays. The host callback must be idempotent.
    }
  }
  return { status: 200, body: { ok: true } }
}
