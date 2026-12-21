import { randomUUID } from 'node:crypto'
import { isoNow, systemClock, type Clock } from '../clock.js'
import { NotivoraError } from '../errors.js'
import type { FeatureId } from '../features/ids.js'
import { MAX_REPLY_TEXT, type OnReply, type ReplyEvent, type ReplyWindowRow } from '../replies.js'
import { stampReplyEvent } from '../reply-event.js'
import { listTenantOverrides, withDriver } from '../runtime/config-store.js'
import { resolveEffectiveFeatures, resolveProviderCredentials } from '../runtime/secrets.js'
import type { SqlDriver } from '../storage/driver.js'
import { tableExists } from '../storage/migrate.js'
import { normalizePhone, phonesMatch, usablePhone } from '../send/channels.js'
import { parseTwilioForm, verifyTwilioSignature } from './twilio-signature.js'
import type { TwilioSmsCredentials } from './twilio-sms.js'
import { storeWhatsAppInbound, touchWhatsAppSession } from './whatsapp-inbound.js'
import type { TwilioWhatsAppCredentials } from './twilio-whatsapp.js'
import { readTenantOnlySecrets, tenantNotificationSql } from './tenant-webhook.js'

export interface TwilioWebhookResult {
  status: number
  body: Record<string, unknown>
}

interface OpenSmsWindow extends ReplyWindowRow {
  address: string | null
}

function header(headers: Headers, name: string): string {
  return headers.get(name)?.trim() ?? ''
}

function isUniqueConflict(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /unique|duplicate/i.test(message)
}

function trimField(params: Record<string, string>, name: string): string {
  return params[name]?.trim() ?? ''
}

function inboundText(body: string): string | null {
  const text = body.trim()
  if (!text) return null
  return text.length > MAX_REPLY_TEXT ? text.slice(0, MAX_REPLY_TEXT) : text
}

export async function resolveTwilioAuthToken(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  tenantId?: string
  tenantOnly?: boolean
  fallback?: string
  includeEnv?: boolean
}): Promise<string | null> {
  if (options.tenantOnly) {
    if (!options.tenantId) return null
    const sms = await readTenantOnlySecrets({
      databaseUrl: options.databaseUrl,
      tenantId: options.tenantId,
      provider: 'twilio-sms',
    })
    const whatsapp = await readTenantOnlySecrets({
      databaseUrl: options.databaseUrl,
      tenantId: options.tenantId,
      provider: 'twilio-whatsapp',
    })
    const token = sms.NOTIVORA_TWILIO_AUTH_TOKEN?.trim() || whatsapp.NOTIVORA_TWILIO_AUTH_TOKEN?.trim() || ''
    return token || null
  }
  const sms = await resolveProviderCredentials({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    provider: 'twilio-sms',
    includeEnv: options.includeEnv,
  })
  const whatsapp = await resolveProviderCredentials({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    provider: 'twilio-whatsapp',
    includeEnv: options.includeEnv,
  })
  const token =
    sms.NOTIVORA_TWILIO_AUTH_TOKEN?.trim() ||
    whatsapp.NOTIVORA_TWILIO_AUTH_TOKEN?.trim() ||
    options.fallback?.trim() ||
    ''
  return token || null
}

export async function isTwilioWebhookEnabled(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
}): Promise<boolean> {
  const install = await resolveEffectiveFeatures({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
  })
  if (install.features.includes('twilio-sms') || install.features.includes('twilio-whatsapp')) return true
  return withDriver(options.databaseUrl, async (driver) => {
    if (!(await tableExists(driver, 'notivora_feature_config'))) return false
    const tenants = await listTenantOverrides(driver)
    for (const tenantId of tenants) {
      const resolved = await resolveEffectiveFeatures({
        databaseUrl: options.databaseUrl,
        installFeatures: options.installFeatures,
        tenantId,
      })
      if (resolved.features.includes('twilio-sms') || resolved.features.includes('twilio-whatsapp')) return true
    }
    return false
  })
}

async function whatsappSelected(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
}): Promise<boolean> {
  const install = await resolveEffectiveFeatures({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
  })
  if (install.features.includes('twilio-whatsapp')) return true
  return withDriver(options.databaseUrl, async (driver) => {
    if (!(await tableExists(driver, 'notivora_feature_config'))) return false
    const tenants = await listTenantOverrides(driver)
    for (const tenantId of tenants) {
      const resolved = await resolveEffectiveFeatures({
        databaseUrl: options.databaseUrl,
        installFeatures: options.installFeatures,
        tenantId,
      })
      if (resolved.features.includes('twilio-whatsapp')) return true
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

async function markExpired(driver: SqlDriver, window: OpenSmsWindow, now: string): Promise<void> {
  if (window.status === 'open' && window.expires_at <= now) {
    await driver.run(`UPDATE notivora_reply_windows SET status = 'expired' WHERE id = ? AND status = 'open'`, [window.id])
  }
}

export async function findOpenSmsWindows(options: {
  driver: SqlDriver
  from: string
  now: string
  tenantId?: string
}): Promise<OpenSmsWindow[]> {
  const phone = usablePhone(options.from)
  if (!phone) return []
  const tenant = tenantNotificationSql('w.notification_id', options.tenantId)
  const windows = await options.driver.all<OpenSmsWindow & { delivery_address: string | null }>(
    `SELECT w.id, w.notification_id, w.subject_id, w.policy, w.accept, w.status, w.expires_at, w.address,
            d.address AS delivery_address
     FROM notivora_reply_windows w
     JOIN notivora_deliveries d ON d.notification_id = w.notification_id
     WHERE w.status = 'open' AND d.channel = 'sms'${tenant.sql}`,
    tenant.params,
  )
  const open: OpenSmsWindow[] = []
  const seen = new Set<string>()
  for (const window of windows) {
    if (!phonesMatch(window.delivery_address ?? undefined, phone)) continue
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

async function subjectForPhone(driver: SqlDriver, phone: string, tenantId?: string): Promise<string> {
  const tenant = tenantNotificationSql('notification_id', tenantId)
  const rows = await driver.all<{ subject_id: string; address: string | null }>(
    `SELECT DISTINCT subject_id, address FROM notivora_deliveries WHERE channel = 'sms'${tenant.sql}`,
    tenant.params,
  )
  const subjects = [
    ...new Set(
      rows.filter((row) => phonesMatch(row.address ?? undefined, phone)).map((row) => row.subject_id),
    ),
  ]
  return subjects.length === 1 ? (subjects[0] ?? '') : ''
}

async function storeTwilioInbound(options: {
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
     VALUES (?, ?, ?, ?, 'sms', ?, ?, NULL, 'twilio', ?, ?)`,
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

export async function handleTwilioWebhook(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  url: string
  rawBody: string
  headers: Headers
  clock?: Clock
  fallback?: Partial<TwilioSmsCredentials>
  whatsappFallback?: Partial<TwilioWhatsAppCredentials>
  includeEnv?: boolean
  onReply?: OnReply
  tenantId?: string
}): Promise<TwilioWebhookResult> {
  const clock = options.clock ?? systemClock
  const enabled = await isTwilioWebhookEnabled({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
  })
  if (!enabled) {
    return { status: 404, body: { code: 'NOT_FOUND' } }
  }
  const params = parseTwilioForm(options.rawBody)
  const token = await resolveTwilioAuthToken({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    tenantId: options.tenantId,
    tenantOnly: options.tenantId !== undefined,
    fallback: options.tenantId !== undefined ? undefined : options.fallback?.authToken || options.whatsappFallback?.authToken,
    includeEnv: options.tenantId !== undefined ? false : options.includeEnv,
  })
  const valid =
    Boolean(token) &&
    verifyTwilioSignature({
      authToken: token ?? '',
      url: options.url,
      params,
      signature: header(options.headers, 'x-twilio-signature'),
    })
  if (!valid) {
    return { status: 401, body: { code: 'INBOUND_SIGNATURE_INVALID' } }
  }

  const from = trimField(params, 'From')
  trimField(params, 'To')
  const whatsappFrom = from.toLowerCase().startsWith('whatsapp:')
  if (whatsappFrom) {
    const enabled = await whatsappSelected({
      databaseUrl: options.databaseUrl,
      installFeatures: options.installFeatures,
    })
    if (!enabled) {
      return { status: 200, body: { ok: true } }
    }
  }

  const eventId = trimField(params, 'MessageSid')
  if (!eventId) {
    throw new NotivoraError('INVALID_INPUT', 'MessageSid is required.')
  }
  const receivedAt = isoNow(clock)
  const correlate = await repliesSelected({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
  })
  let reply: ReplyEvent | undefined
  let notify = false
  let duplicate = false
  await withDriver(options.databaseUrl, async (driver) => {
    try {
      await driver.transaction(async (tx) => {
        await tx.run(
          `INSERT INTO notivora_provider_events (provider, event_id, received_at) VALUES (?, ?, ?)`,
          [whatsappFrom ? 'twilio-whatsapp' : 'twilio', eventId, receivedAt],
        )
        if (whatsappFrom) {
          await touchWhatsAppSession({ driver: tx, from, now: receivedAt, tenantId: options.tenantId })
          if (!correlate) return
          const stored = await storeWhatsAppInbound({
            driver: tx,
            from,
            body: params.Body ?? '',
            params,
            eventId,
            now: receivedAt,
            tenantId: options.tenantId,
          })
          reply = stored.event
          notify = stored.notify
          return
        }
        if (!correlate) return
        const stored = await storeTwilioInbound({
          driver: tx,
          from,
          body: params.Body ?? '',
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
