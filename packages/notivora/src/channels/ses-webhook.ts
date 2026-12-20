import { isoNow, systemClock, type Clock } from '../clock.js'
import { NotivoraError } from '../errors.js'
import type { FeatureId } from '../features/ids.js'
import type { OnReply, ReplyEvent } from '../replies.js'
import { listTenantOverrides, withDriver } from '../runtime/config-store.js'
import { resolveEffectiveFeatures } from '../runtime/secrets.js'
import type { SqlDriver } from '../storage/driver.js'
import { tableExists } from '../storage/migrate.js'
import { normalizeEmailAddress } from '../suppressions.js'
import type { FetchLike } from './resend.js'
import { sesPeerInstalled, type SesSendClient } from './ses.js'
import {
  finishSesInbound,
  sesBounceAddress,
  sesComplaintAddress,
  sesMailMessageId,
  sesNotificationType,
  storeSesInbound,
} from './ses-inbound.js'
import { isAllowedSnsCertUrl, verifySnsSignature, type SnsVerifier } from './sns-signature.js'
import { readTenantOnlySecrets, tenantNotificationSql } from './tenant-webhook.js'

export interface SesWebhookResult {
  status: number
  body: Record<string, unknown>
}

interface DeliveryMatch {
  id: string
  address: string | null
  status: string
}

function isUniqueConflict(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /unique|duplicate/i.test(message)
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  return null
}

function parseInnerMessage(value: unknown): unknown {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value) as unknown
  } catch {
    throw new NotivoraError('INVALID_INPUT', 'SES message must be JSON.')
  }
}

async function applyDeliveryEvent(options: {
  driver: SqlDriver
  payload: unknown
  receivedAt: string
  tenantId?: string
}): Promise<void> {
  const type = sesNotificationType(options.payload)
  const messageId = sesMailMessageId(options.payload)
  if (!messageId) return
  const tenant = tenantNotificationSql('notification_id', options.tenantId)
  const delivery = await options.driver.get<DeliveryMatch>(
    `SELECT id, address, status FROM notivora_deliveries
     WHERE provider_message_id = ? AND channel = 'email'${tenant.sql}`,
    [messageId, ...tenant.params],
  )
  if (!delivery) return
  if (type === 'Delivery') {
    await options.driver.run(`UPDATE notivora_deliveries SET status = 'delivered' WHERE id = ?`, [delivery.id])
    return
  }
  if (type !== 'Bounce' && type !== 'Complaint') return
  const reason = type === 'Complaint' ? 'complaint' : 'bounce'
  const fallback = type === 'Complaint' ? sesComplaintAddress(options.payload) : sesBounceAddress(options.payload)
  const address = normalizeEmailAddress(delivery.address ?? fallback)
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

export async function isSesWebhookEnabled(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
}): Promise<boolean> {
  const install = await resolveEffectiveFeatures({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
  })
  if (install.features.includes('ses')) return true
  return withDriver(options.databaseUrl, async (driver) => {
    if (!(await tableExists(driver, 'notivora_feature_config'))) return false
    const tenants = await listTenantOverrides(driver)
    for (const tenantId of tenants) {
      const resolved = await resolveEffectiveFeatures({
        databaseUrl: options.databaseUrl,
        installFeatures: options.installFeatures,
        tenantId,
      })
      if (resolved.features.includes('ses')) return true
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

export async function handleSesWebhook(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  rawBody: string
  clock?: Clock
  fetch?: FetchLike
  verifier?: SnsVerifier
  sesClient?: SesSendClient
  onReply?: OnReply
  tenantId?: string
}): Promise<SesWebhookResult> {
  const clock = options.clock ?? systemClock
  const enabled = await isSesWebhookEnabled({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
  })
  if (!enabled) {
    return { status: 404, body: { code: 'NOT_FOUND' } }
  }

  let envelope: Record<string, unknown>
  try {
    const parsed = options.rawBody ? (JSON.parse(options.rawBody) as unknown) : {}
    const record = asRecord(parsed)
    if (!record) throw new Error('invalid')
    envelope = record
  } catch {
    throw new NotivoraError('INVALID_INPUT', 'Request body must be JSON.')
  }

  const valid = await verifySnsSignature({
    message: envelope,
    fetch: options.fetch,
    verifier: options.verifier,
  })
  if (!valid) {
    return { status: 401, body: { code: 'INBOUND_SIGNATURE_INVALID' } }
  }

  if (options.tenantId !== undefined) {
    if (!options.tenantId) {
      return { status: 401, body: { code: 'INBOUND_SIGNATURE_INVALID' } }
    }
    const stored = await readTenantOnlySecrets({
      databaseUrl: options.databaseUrl,
      tenantId: options.tenantId,
      provider: 'ses',
    })
    if (Object.keys(stored).length === 0) {
      return { status: 401, body: { code: 'INBOUND_SIGNATURE_INVALID' } }
    }
  }

  if (!options.sesClient && !(await sesPeerInstalled())) {
    return { status: 501, body: { code: 'PEER_MISSING' } }
  }

  const type = typeof envelope.Type === 'string' ? envelope.Type : ''
  if (type === 'SubscriptionConfirmation' || type === 'UnsubscribeConfirmation') {
    const subscribeUrl = typeof envelope.SubscribeURL === 'string' ? envelope.SubscribeURL : ''
    if (type === 'SubscriptionConfirmation' && isAllowedSnsCertUrl(subscribeUrl)) {
      const fetchImpl = options.fetch ?? fetch
      try {
        await fetchImpl(subscribeUrl, { method: 'GET', redirect: 'error' })
      } catch {
        // SNS retries confirmation. The signature already passed.
      }
    }
    return { status: 200, body: { ok: true } }
  }

  const eventId = typeof envelope.MessageId === 'string' ? envelope.MessageId.trim() : ''
  if (!eventId) {
    throw new NotivoraError('INVALID_INPUT', 'SNS MessageId is required.')
  }

  const payload = parseInnerMessage(envelope.Message)
  const receivedAt = isoNow(clock)
  const inbound = sesNotificationType(payload) === 'Received'
  const correlate =
    inbound &&
    (await repliesSelected({
      databaseUrl: options.databaseUrl,
      installFeatures: options.installFeatures,
    }))
  let reply: ReplyEvent | undefined
  let notify = false
  let duplicate = false
  await withDriver(options.databaseUrl, async (driver) => {
    try {
      await driver.transaction(async (tx) => {
        await tx.run(
          `INSERT INTO notivora_provider_events (provider, event_id, received_at) VALUES ('ses', ?, ?)`,
          [eventId, receivedAt],
        )
        if (correlate) {
          const stored = await storeSesInbound({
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
        if (!inbound) await applyDeliveryEvent({ driver: tx, payload, receivedAt, tenantId: options.tenantId })
      })
    } catch (error) {
      if (!isUniqueConflict(error)) throw error
      duplicate = true
    }
  })
  if (reply && notify && !duplicate) {
    try {
      await finishSesInbound({ event: reply, onReply: options.onReply })
    } catch {
      // The inbound row stays. The host callback must be idempotent.
    }
  }
  return { status: 200, body: { ok: true } }
}
