import { randomUUID } from 'node:crypto'
import { isoNow, systemClock, type Clock } from '../clock.js'
import { NotivoraError } from '../errors.js'
import type { FeatureId } from '../features/ids.js'
import { MAX_REPLY_TEXT, type OnReply, type ReplyEvent } from '../replies.js'
import { stampReplyEvent } from '../reply-event.js'
import { listTenantOverrides, withDriver } from '../runtime/config-store.js'
import { resolveEffectiveFeatures, resolveProviderCredentials } from '../runtime/secrets.js'
import type { SqlDriver } from '../storage/driver.js'
import { tableExists } from '../storage/migrate.js'
import { normalizePhone, phonesMatch, usablePhone } from '../send/channels.js'
import { findOpenSmsWindows } from './twilio-webhook.js'
import { readTenantOnlySecrets, tenantNotificationSql } from './tenant-webhook.js'
import { parseVonageInbound, verifyVonageSignature } from './vonage-signature.js'
import type { VonageSmsCredentials } from './vonage-sms.js'

export interface VonageWebhookResult {
  status: number
  body: Record<string, unknown>
}

function header(headers: Headers, name: string): string {
  return headers.get(name)?.trim() ?? ''
}

function isUniqueConflict(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /unique|duplicate/i.test(message)
}

function inboundText(body: string): string | null {
  const text = body.trim()
  if (!text) return null
  return text.length > MAX_REPLY_TEXT ? text.slice(0, MAX_REPLY_TEXT) : text
}

async function featureSelected(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  feature: FeatureId
}): Promise<boolean> {
  const install = await resolveEffectiveFeatures({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
  })
  if (install.features.includes(options.feature)) return true
  return withDriver(options.databaseUrl, async (driver) => {
    if (!(await tableExists(driver, 'notivora_feature_config'))) return false
    const tenants = await listTenantOverrides(driver)
    for (const tenantId of tenants) {
      const resolved = await resolveEffectiveFeatures({
        databaseUrl: options.databaseUrl,
        installFeatures: options.installFeatures,
        tenantId,
      })
      if (resolved.features.includes(options.feature)) return true
    }
    return false
  })
}

export async function isVonageWebhookEnabled(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
}): Promise<boolean> {
  return featureSelected({ ...options, feature: 'vonage-sms' })
}

async function resolveVonageSecret(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  tenantId?: string
  fallback?: string
  includeEnv?: boolean
}): Promise<string | null> {
  if (options.tenantId) {
    const stored = await readTenantOnlySecrets({
      databaseUrl: options.databaseUrl,
      tenantId: options.tenantId,
      provider: 'vonage-sms',
    })
    const secret = stored.NOTIVORA_VONAGE_API_SECRET?.trim() ?? ''
    return secret || null
  }
  const stored = await resolveProviderCredentials({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    provider: 'vonage-sms',
    includeEnv: options.includeEnv,
  })
  const secret = stored.NOTIVORA_VONAGE_API_SECRET?.trim() || options.fallback?.trim() || ''
  return secret || null
}

async function subjectForPhone(driver: SqlDriver, phone: string, tenantId?: string): Promise<string> {
  const tenant = tenantNotificationSql('notification_id', tenantId)
  const rows = await driver.all<{ subject_id: string; address: string | null }>(
    `SELECT DISTINCT subject_id, address FROM notivora_deliveries WHERE channel = 'sms'${tenant.sql}`,
    tenant.params,
  )
  const subjects = [
    ...new Set(rows.filter((row) => phonesMatch(row.address ?? undefined, phone)).map((row) => row.subject_id)),
  ]
  return subjects.length === 1 ? (subjects[0] ?? '') : ''
}

async function storeVonageInbound(options: {
  driver: SqlDriver
  from: string
  body: string
  eventId: string
  now: string
  tenantId?: string
}): Promise<{ event: ReplyEvent; notify: boolean }> {
  if (!(await tableExists(options.driver, 'notivora_inbound_messages'))) {
    throw new NotivoraError('FEATURE_NOT_ENABLED', 'Feature "replies" is not enabled.')
  }
  const phone = normalizePhone(options.from) ?? usablePhone(options.from) ?? ''
  const windows = await findOpenSmsWindows({
    driver: options.driver,
    from: options.from,
    now: options.now,
    tenantId: options.tenantId,
  })
  const chosen = windows.length === 1 ? windows[0] : undefined
  const correlation = chosen ? 'latest_open_window' : 'ambiguous'
  const text = inboundText(options.body)
  const subjectId = chosen?.subject_id ?? (await subjectForPhone(options.driver, phone, options.tenantId))
  const inboundId = randomUUID()
  await options.driver.run(
    `INSERT INTO notivora_inbound_messages
      (id, window_id, notification_id, subject_id, channel, correlation, text, media_json, provider, provider_event_id, created_at)
     VALUES (?, ?, ?, ?, 'sms', ?, ?, NULL, 'vonage', ?, ?)`,
    [
      inboundId,
      chosen?.id ?? null,
      chosen?.notification_id ?? null,
      subjectId,
      correlation,
      text,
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
        subjectId,
        correlation,
        text,
        media: null,
      },
      inboundId,
    ),
  }
}

export async function handleVonageWebhook(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  rawBody: string
  headers: Headers
  clock?: Clock
  fallback?: Partial<VonageSmsCredentials>
  includeEnv?: boolean
  onReply?: OnReply
  tenantId?: string
}): Promise<VonageWebhookResult> {
  const clock = options.clock ?? systemClock
  const enabled = await isVonageWebhookEnabled({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
  })
  if (!enabled) return { status: 404, body: { code: 'NOT_FOUND' } }

  const secret = await resolveVonageSecret({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    tenantId: options.tenantId,
    fallback: options.tenantId !== undefined ? undefined : options.fallback?.apiSecret,
    includeEnv: options.tenantId !== undefined ? false : options.includeEnv,
  })
  const valid =
    Boolean(secret) &&
    verifyVonageSignature({
      apiSecret: secret ?? '',
      rawBody: options.rawBody,
      authorization: header(options.headers, 'authorization'),
    })
  if (!valid) return { status: 401, body: { code: 'INBOUND_SIGNATURE_INVALID' } }

  const params = parseVonageInbound(options.rawBody)
  const eventId = (params.messageId ?? params['message-id'] ?? params.message_uuid ?? '').trim()
  if (!eventId) throw new NotivoraError('INVALID_INPUT', 'messageId is required.')
  const from = (params.msisdn ?? params.from ?? '').trim()
  const receivedAt = isoNow(clock)
  const correlate = await featureSelected({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    feature: 'replies',
  })
  let reply: ReplyEvent | undefined
  let notify = false
  let duplicate = false
  await withDriver(options.databaseUrl, async (driver) => {
    try {
      await driver.transaction(async (tx) => {
        await tx.run(`INSERT INTO notivora_provider_events (provider, event_id, received_at) VALUES (?, ?, ?)`, [
          'vonage',
          eventId,
          receivedAt,
        ])
        if (!correlate) return
        const stored = await storeVonageInbound({
          driver: tx,
          from,
          body: params.text ?? params.Body ?? '',
          eventId,
          now: receivedAt,
          tenantId: options.tenantId,
        })
        reply = stored.event
        notify = stored.notify
      })
    } catch (error) {
      if (!isUniqueConflict(error)) throw error
      duplicate = true
    }
  })
  if (reply && notify && !duplicate && options.onReply) {
    try {
      await options.onReply(reply)
    } catch {
      // The inbound row stays. The host callback must be idempotent.
    }
  }
  return { status: 200, body: { ok: true } }
}
