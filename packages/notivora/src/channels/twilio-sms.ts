import { NotivoraError } from '../errors.js'
import type { FeatureId } from '../features/ids.js'
import { resolveEffectiveFeatures, resolveProviderCredentials } from '../runtime/secrets.js'
import type { TransportAdapter, TransportMessage, TransportResult } from '../send/types.js'
import type { FetchLike } from './resend.js'

export interface TwilioSmsCredentials {
  accountSid: string
  authToken: string
  from: string
}

function trim(value: string | undefined): string {
  return value?.trim() ?? ''
}

export function twilioMessagesUrl(accountSid: string): string {
  return `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`
}

export async function resolveTwilioSmsCredentials(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  tenantId?: string
  fallback?: Partial<TwilioSmsCredentials>
  includeEnv?: boolean
}): Promise<TwilioSmsCredentials | null> {
  const stored = await resolveProviderCredentials({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    tenantId: options.tenantId,
    provider: 'twilio-sms',
    includeEnv: options.includeEnv,
  })
  const accountSid = trim(stored.NOTIVORA_TWILIO_ACCOUNT_SID) || trim(options.fallback?.accountSid)
  const authToken = trim(stored.NOTIVORA_TWILIO_AUTH_TOKEN) || trim(options.fallback?.authToken)
  const from = trim(stored.NOTIVORA_TWILIO_SMS_FROM) || trim(options.fallback?.from)
  if (!accountSid || !authToken || !from) return null
  return { accountSid, authToken, from }
}

export async function requireTwilioSmsCredentials(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  tenantId?: string
  fallback?: Partial<TwilioSmsCredentials>
  includeEnv?: boolean
}): Promise<TwilioSmsCredentials> {
  const credentials = await resolveTwilioSmsCredentials(options)
  if (!credentials) {
    throw new NotivoraError('PROVIDER_NOT_CONFIGURED', 'Twilio SMS is not configured for this workspace.')
  }
  return credentials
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

export async function postTwilioSms(options: {
  fetch: FetchLike
  credentials: TwilioSmsCredentials
  message: TransportMessage
}): Promise<TransportResult & { providerMessageId?: string }> {
  const to = options.message.to.phone?.replace(/[\r\n]/g, '').trim()
  if (!to) {
    return { retry: false, errorCode: 'PROVIDER_REJECTED' }
  }
  const from = options.credentials.from.replace(/[\r\n]/g, '').trim()
  const body = new URLSearchParams({
    To: to,
    From: from,
    Body: options.message.body ?? options.message.title ?? '',
  })
  let response: Response
  try {
    response = await options.fetch(twilioMessagesUrl(options.credentials.accountSid), {
      method: 'POST',
      headers: {
        authorization: basicAuth(options.credentials.accountSid, options.credentials.authToken),
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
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

export function createTwilioSmsTransport(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  fetch?: FetchLike
  fallback?: Partial<TwilioSmsCredentials>
  includeEnv?: boolean
}): TransportAdapter {
  const fetchImpl = options.fetch ?? fetch
  return {
    async send(message) {
      if (message.channel !== 'sms') {
        return { retry: false, errorCode: 'NO_ADAPTER' }
      }
      const resolved = await resolveEffectiveFeatures({
        databaseUrl: options.databaseUrl,
        installFeatures: options.installFeatures,
        tenantId: message.tenantId,
      })
      if (!resolved.features.includes('twilio-sms')) {
        return { retry: false, errorCode: 'NO_ADAPTER' }
      }
      const credentials = await resolveTwilioSmsCredentials({
        databaseUrl: options.databaseUrl,
        installFeatures: options.installFeatures,
        tenantId: message.tenantId,
        fallback: options.fallback,
        includeEnv: options.includeEnv,
      })
      if (!credentials) {
        return { retry: false, errorCode: 'PROVIDER_NOT_CONFIGURED' }
      }
      return postTwilioSms({ fetch: fetchImpl, credentials, message })
    },
  }
}
