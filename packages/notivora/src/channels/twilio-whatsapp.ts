import { randomUUID } from 'node:crypto'
import { NotivoraError } from '../errors.js'
import type { FeatureId } from '../features/ids.js'
import { resolveEffectiveFeatures, resolveProviderCredentials } from '../runtime/secrets.js'
import { withDriver } from '../runtime/config-store.js'
import { tableExists } from '../storage/migrate.js'
import { usablePhone } from '../send/channels.js'
import type { TransportAdapter, TransportMessage, TransportResult } from '../send/types.js'
import type { FetchLike } from './resend.js'
import { twilioMessagesUrl } from './twilio-sms.js'

export interface TwilioWhatsAppCredentials {
  accountSid: string
  authToken: string
  from: string
}

function trim(value: string | undefined): string {
  return value?.trim() ?? ''
}

export function whatsappPhone(value: string | undefined): string | undefined {
  const raw = usablePhone(value)
  if (!raw) return undefined
  return raw.toLowerCase().startsWith('whatsapp:') ? usablePhone(raw.slice('whatsapp:'.length)) : raw
}

export function whatsappAddress(value: string): string {
  const phone = whatsappPhone(value) ?? value.trim()
  return phone.toLowerCase().startsWith('whatsapp:') ? phone : `whatsapp:${phone}`
}

export async function resolveTwilioWhatsAppCredentials(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  tenantId?: string
  fallback?: Partial<TwilioWhatsAppCredentials>
  includeEnv?: boolean
}): Promise<TwilioWhatsAppCredentials | null> {
  const stored = await resolveProviderCredentials({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    tenantId: options.tenantId,
    provider: 'twilio-whatsapp',
    includeEnv: options.includeEnv,
  })
  const accountSid = trim(stored.NOTIVORA_TWILIO_ACCOUNT_SID) || trim(options.fallback?.accountSid)
  const authToken = trim(stored.NOTIVORA_TWILIO_AUTH_TOKEN) || trim(options.fallback?.authToken)
  const from = trim(stored.NOTIVORA_TWILIO_WHATSAPP_FROM) || trim(options.fallback?.from)
  if (!accountSid || !authToken || !from) return null
  return { accountSid, authToken, from }
}

export async function requireTwilioWhatsAppCredentials(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  tenantId?: string
  fallback?: Partial<TwilioWhatsAppCredentials>
  includeEnv?: boolean
}): Promise<TwilioWhatsAppCredentials> {
  const credentials = await resolveTwilioWhatsAppCredentials(options)
  if (!credentials) {
    throw new NotivoraError('PROVIDER_NOT_CONFIGURED', 'Twilio WhatsApp is not configured for this workspace.')
  }
  return credentials
}

export async function lookupWhatsAppEndpoint(options: {
  databaseUrl: string
  subjectId: string
}): Promise<{ address: string; sessionExpiresAt: string | null } | null> {
  return withDriver(options.databaseUrl, async (driver) => {
    if (!(await tableExists(driver, 'notivora_endpoints'))) return null
    const row = await driver.get<{ address: string; session_expires_at: string | null }>(
      `SELECT address, session_expires_at FROM notivora_endpoints
       WHERE scope = 'subject' AND subject_id = ? AND channel = 'whatsapp' AND revoked_at IS NULL
       ORDER BY id DESC`,
      [options.subjectId],
    )
    const address = whatsappPhone(row?.address)
    if (!address) return null
    return { address, sessionExpiresAt: row?.session_expires_at ?? null }
  })
}

export function whatsappSessionOpen(sessionExpiresAt: string | null | undefined, now: string): boolean {
  return Boolean(sessionExpiresAt && sessionExpiresAt > now)
}

export async function upsertWhatsAppEndpoint(options: {
  databaseUrl: string
  subjectId: string
  phone: string
  sessionExpiresAt?: string | null
}): Promise<void> {
  const phone = whatsappPhone(options.phone)
  if (!phone) return
  await withDriver(options.databaseUrl, async (driver) => {
    if (!(await tableExists(driver, 'notivora_endpoints'))) return
    const existing = await driver.get<{ id: string; session_expires_at: string | null }>(
      `SELECT id, session_expires_at FROM notivora_endpoints
       WHERE scope = 'subject' AND subject_id = ? AND channel = 'whatsapp' AND revoked_at IS NULL
       ORDER BY id DESC`,
      [options.subjectId],
    )
    if (existing) {
      await driver.run(
        `UPDATE notivora_endpoints SET address = ?, session_expires_at = COALESCE(?, session_expires_at) WHERE id = ?`,
        [phone, options.sessionExpiresAt ?? null, existing.id],
      )
      return
    }
    await driver.run(
      `INSERT INTO notivora_endpoints (id, scope, subject_id, tenant_id, channel, address, metadata_json, revoked_at, session_expires_at)
       VALUES (?, 'subject', ?, NULL, 'whatsapp', ?, NULL, NULL, ?)`,
      [randomUUID(), options.subjectId, phone, options.sessionExpiresAt ?? null],
    )
  })
}

function errorCodeFromBody(body: unknown, authToken: string): string {
  if (body !== null && typeof body === 'object' && !Array.isArray(body)) {
    const record = body as { code?: unknown; message?: unknown }
    const raw =
      typeof record.code === 'number'
        ? String(record.code)
        : typeof record.code === 'string' && record.code.trim() !== ''
          ? record.code.trim()
          : typeof record.message === 'string' && record.message.trim() !== ''
            ? record.message.trim()
            : ''
    if (raw) {
      if (authToken && (raw.includes(authToken) || JSON.stringify(body).includes(authToken))) {
        return 'PROVIDER_REJECTED'
      }
      return raw
    }
  }
  return 'PROVIDER_REJECTED'
}

async function readBody(response: Response): Promise<unknown> {
  const text = await response.text()
  if (!text) return null
  try {
    return JSON.parse(text) as unknown
  } catch {
    return { message: text }
  }
}

function basicAuth(accountSid: string, authToken: string): string {
  return `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}`
}

export async function postTwilioWhatsApp(options: {
  fetch: FetchLike
  credentials: TwilioWhatsAppCredentials
  message: TransportMessage
  sessionOpen: boolean
}): Promise<TransportResult & { providerMessageId?: string }> {
  const to = whatsappPhone(options.message.to.phone)
  if (!to) return { retry: false, errorCode: 'PROVIDER_REJECTED' }
  const fields: Record<string, string> = {
    To: whatsappAddress(to),
    From: whatsappAddress(options.credentials.from),
  }
  const freeText = (options.message.body ?? options.message.title ?? '').trim()
  const template = options.message.providerTemplateId ?? ''
  const language = options.message.language ?? ''
  if (options.sessionOpen && freeText) {
    fields.Body = freeText
  } else {
    if (!template.trim() || !language.trim()) {
      return { retry: false, errorCode: 'WHATSAPP_TEMPLATE_REQUIRED' }
    }
    fields.ContentSid = template.trim()
  }
  let response: Response
  try {
    response = await options.fetch(twilioMessagesUrl(options.credentials.accountSid), {
      method: 'POST',
      headers: {
        authorization: basicAuth(options.credentials.accountSid, options.credentials.authToken),
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams(fields).toString(),
    })
  } catch {
    return { retry: true, errorCode: 'TRANSPORT_ERROR' }
  }
  const parsed = await readBody(response)
  if (response.status >= 200 && response.status < 300) {
    const sid =
      parsed !== null &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      typeof (parsed as { sid?: unknown }).sid === 'string'
        ? (parsed as { sid: string }).sid
        : undefined
    const safeSid = sid && options.credentials.authToken && sid.includes(options.credentials.authToken) ? undefined : sid
    return { retry: false, ...(safeSid ? { providerMessageId: safeSid } : {}) }
  }
  if (response.status >= 400 && response.status < 500) {
    return { retry: false, errorCode: errorCodeFromBody(parsed, options.credentials.authToken) }
  }
  return { retry: true, errorCode: `HTTP_${response.status}` }
}

export function createTwilioWhatsAppTransport(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  fetch?: FetchLike
  fallback?: Partial<TwilioWhatsAppCredentials>
  includeEnv?: boolean
  now?: () => string
}): TransportAdapter {
  const fetchImpl = options.fetch ?? fetch
  return {
    async send(message) {
      if (message.channel !== 'whatsapp') {
        return { retry: false, errorCode: 'NO_ADAPTER' }
      }
      const resolved = await resolveEffectiveFeatures({
        databaseUrl: options.databaseUrl,
        installFeatures: options.installFeatures,
        tenantId: message.tenantId,
      })
      if (!resolved.features.includes('twilio-whatsapp')) {
        return { retry: false, errorCode: 'NO_ADAPTER' }
      }
      const credentials = await resolveTwilioWhatsAppCredentials({
        databaseUrl: options.databaseUrl,
        installFeatures: options.installFeatures,
        tenantId: message.tenantId,
        fallback: options.fallback,
        includeEnv: options.includeEnv,
      })
      if (!credentials) {
        return { retry: false, errorCode: 'PROVIDER_NOT_CONFIGURED' }
      }
      const endpoint = await lookupWhatsAppEndpoint({
        databaseUrl: options.databaseUrl,
        subjectId: message.to.subjectId,
      })
      const now = options.now?.() ?? new Date().toISOString()
      const sessionOpen = whatsappSessionOpen(endpoint?.sessionExpiresAt, now)
      const phone = whatsappPhone(message.to.phone) ?? endpoint?.address
      const result = await postTwilioWhatsApp({
        fetch: fetchImpl,
        credentials,
        message: { ...message, to: { ...message.to, phone } },
        sessionOpen,
      })
      if (!result.errorCode && phone) {
        await upsertWhatsAppEndpoint({
          databaseUrl: options.databaseUrl,
          subjectId: message.to.subjectId,
          phone,
        })
      }
      return result
    },
  }
}
