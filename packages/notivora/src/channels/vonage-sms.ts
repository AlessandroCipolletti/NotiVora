import { NotivoraError } from '../errors.js'
import type { FeatureId } from '../features/ids.js'
import { resolveEffectiveFeatures, resolveProviderCredentials } from '../runtime/secrets.js'
import type { TransportAdapter, TransportMessage, TransportResult } from '../send/types.js'
import type { FetchLike } from './resend.js'

export interface VonageSmsCredentials {
  apiKey: string
  apiSecret: string
  from: string
}

const RETRY_STATUSES = new Set(['1', '5', '9', '10'])

const GSM_TEXT = new Set(
  (
    '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞ\u001bÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?' +
    '¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà' +
    '\f^{}\\[~]|€'
  ).split(''),
)

function trim(value: string | undefined): string {
  return value?.trim() ?? ''
}

export function vonageSmsUrl(): string {
  return 'https://rest.nexmo.com/sms/json'
}

function vonageDestination(phone: string | undefined): string {
  return (phone ?? '').replace(/[\r\n]/g, '').replace(/\D/g, '')
}

function vonageFrom(from: string): string {
  const cleaned = from.replace(/[\r\n]/g, '').trim()
  if (/^[+\d\s().-]+$/.test(cleaned) && /\d/.test(cleaned)) {
    return cleaned.replace(/\D/g, '')
  }
  return cleaned
}

function leaksCredential(value: string, credentials: VonageSmsCredentials): boolean {
  return (
    (credentials.apiSecret !== '' && value.includes(credentials.apiSecret)) ||
    (credentials.apiKey !== '' && value.includes(credentials.apiKey))
  )
}

export async function resolveVonageSmsCredentials(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  tenantId?: string
  fallback?: Partial<VonageSmsCredentials>
  includeEnv?: boolean
}): Promise<VonageSmsCredentials | null> {
  const stored = await resolveProviderCredentials({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    tenantId: options.tenantId,
    provider: 'vonage-sms',
    includeEnv: options.includeEnv,
  })
  const apiKey = trim(stored.NOTIVORA_VONAGE_API_KEY) || trim(options.fallback?.apiKey)
  const apiSecret = trim(stored.NOTIVORA_VONAGE_API_SECRET) || trim(options.fallback?.apiSecret)
  const from = trim(stored.NOTIVORA_VONAGE_SMS_FROM) || trim(options.fallback?.from)
  if (!apiKey || !apiSecret || !from) return null
  return { apiKey, apiSecret, from }
}

export async function requireVonageSmsCredentials(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  tenantId?: string
  fallback?: Partial<VonageSmsCredentials>
  includeEnv?: boolean
}): Promise<VonageSmsCredentials> {
  const credentials = await resolveVonageSmsCredentials(options)
  if (!credentials) {
    throw new NotivoraError('PROVIDER_NOT_CONFIGURED', 'Vonage SMS is not configured for this workspace.')
  }
  return credentials
}

function firstMessage(body: unknown): { status?: unknown; messageId?: unknown; errorText?: unknown } | null {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return null
  const messages = (body as { messages?: unknown }).messages
  if (!Array.isArray(messages) || messages.length === 0) return null
  const first = messages[0]
  if (first === null || typeof first !== 'object' || Array.isArray(first)) return null
  const record = first as { status?: unknown; 'message-id'?: unknown; 'error-text'?: unknown }
  return { status: record.status, messageId: record['message-id'], errorText: record['error-text'] }
}

function errorCodeFromBody(body: unknown, credentials: VonageSmsCredentials): string {
  const message = firstMessage(body)
  const raw =
    typeof message?.status === 'string' && message.status.trim() !== ''
      ? message.status.trim()
      : typeof message?.status === 'number'
        ? String(message.status)
        : typeof message?.errorText === 'string' && message.errorText.trim() !== ''
          ? message.errorText.trim()
          : ''
  if (raw) {
    if (leaksCredential(raw, credentials) || leaksCredential(JSON.stringify(body), credentials)) {
      return 'PROVIDER_REJECTED'
    }
    return raw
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

function basicAuth(apiKey: string, apiSecret: string): string {
  return `Basic ${Buffer.from(`${apiKey}:${apiSecret}`).toString('base64')}`
}

function needsUnicode(text: string): boolean {
  for (const char of text) {
    if (!GSM_TEXT.has(char)) return true
  }
  return false
}

export async function postVonageSms(options: {
  fetch: FetchLike
  credentials: VonageSmsCredentials
  message: TransportMessage
}): Promise<TransportResult & { providerMessageId?: string }> {
  const to = vonageDestination(options.message.to.phone)
  if (!to) {
    return { retry: false, errorCode: 'PROVIDER_REJECTED' }
  }
  const from = vonageFrom(options.credentials.from)
  const text = options.message.body ?? options.message.title ?? ''
  const body = new URLSearchParams({
    from,
    to,
    text,
    ...(needsUnicode(text) ? { type: 'unicode' } : {}),
  })
  let response: Response
  try {
    response = await options.fetch(vonageSmsUrl(), {
      method: 'POST',
      headers: {
        authorization: basicAuth(options.credentials.apiKey, options.credentials.apiSecret),
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    })
  } catch {
    return { retry: true, errorCode: 'TRANSPORT_ERROR' }
  }

  const parsed = await readBody(response)
  if (response.status >= 200 && response.status < 300) {
    const message = firstMessage(parsed)
    const status =
      typeof message?.status === 'number'
        ? String(message.status)
        : typeof message?.status === 'string'
          ? message.status.trim()
          : ''
    if (status === '0') {
      const messageId = typeof message?.messageId === 'string' ? message.messageId : undefined
      const safeId = messageId && leaksCredential(messageId, options.credentials) ? undefined : messageId
      return { retry: false, ...(safeId ? { providerMessageId: safeId } : {}) }
    }
    if (RETRY_STATUSES.has(status)) {
      return { retry: true, errorCode: status }
    }
    return { retry: false, errorCode: errorCodeFromBody(parsed, options.credentials) }
  }
  if (response.status >= 400 && response.status < 500) {
    return { retry: false, errorCode: errorCodeFromBody(parsed, options.credentials) }
  }
  return { retry: true, errorCode: `HTTP_${response.status}` }
}

export function createVonageSmsTransport(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  fetch?: FetchLike
  fallback?: Partial<VonageSmsCredentials>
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
      if (!resolved.features.includes('vonage-sms')) {
        return { retry: false, errorCode: 'NO_ADAPTER' }
      }
      const credentials = await resolveVonageSmsCredentials({
        databaseUrl: options.databaseUrl,
        installFeatures: options.installFeatures,
        tenantId: message.tenantId,
        fallback: options.fallback,
        includeEnv: options.includeEnv,
      })
      if (!credentials) {
        return { retry: false, errorCode: 'PROVIDER_NOT_CONFIGURED' }
      }
      return postVonageSms({ fetch: fetchImpl, credentials, message })
    },
  }
}
