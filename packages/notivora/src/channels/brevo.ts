import { NotivoraError } from '../errors.js'
import type { FeatureId } from '../features/ids.js'
import { resolveEffectiveFeatures, resolveProviderCredentials } from '../runtime/secrets.js'
import type { TransportAdapter, TransportMessage, TransportResult } from '../send/types.js'
import type { FetchLike } from './resend.js'

export const BREVO_SMTP_EMAIL_URL = 'https://api.brevo.com/v3/smtp/email'

export interface BrevoCredentials {
  apiKey: string
  from: string
  fromName?: string
}

function trim(value: string | undefined): string {
  return value?.trim() ?? ''
}

function sanitizeAddress(value: string): string {
  return value.replace(/[\r\n]/g, '').trim()
}

export function parseBrevoTemplateId(value: string | undefined): number | null {
  if (!value || !/^[0-9]+$/.test(value.trim())) return null
  const id = Number(value.trim())
  return Number.isInteger(id) && id > 0 ? id : null
}

export async function resolveBrevoCredentials(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  tenantId?: string
  fallback?: Partial<BrevoCredentials>
  includeEnv?: boolean
}): Promise<BrevoCredentials | null> {
  const stored = await resolveProviderCredentials({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    tenantId: options.tenantId,
    provider: 'brevo',
    includeEnv: options.includeEnv,
  })
  const apiKey = trim(stored.NOTIVORA_BREVO_API_KEY) || trim(options.fallback?.apiKey)
  const from = sanitizeAddress(trim(stored.NOTIVORA_EMAIL_FROM) || trim(options.fallback?.from))
  const fromName = sanitizeAddress(trim(stored.NOTIVORA_EMAIL_FROM_NAME) || trim(options.fallback?.fromName))
  if (!apiKey || !from) return null
  return { apiKey, from, ...(fromName ? { fromName } : {}) }
}

export async function requireBrevoCredentials(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  tenantId?: string
  fallback?: Partial<BrevoCredentials>
  includeEnv?: boolean
}): Promise<BrevoCredentials> {
  const credentials = await resolveBrevoCredentials(options)
  if (!credentials) {
    throw new NotivoraError('PROVIDER_NOT_CONFIGURED', 'Brevo is not configured for this workspace.')
  }
  return credentials
}

function errorCodeFromBody(body: unknown, apiKey: string): string {
  if (body !== null && typeof body === 'object' && !Array.isArray(body)) {
    const record = body as { code?: unknown; message?: unknown }
    if (typeof record.code === 'string' && record.code.trim() !== '') {
      const code = record.code.trim()
      if (apiKey && code.includes(apiKey)) return 'PROVIDER_REJECTED'
      return code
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
    return null
  }
}

function senderFor(credentials: BrevoCredentials): { email: string; name?: string } {
  return credentials.fromName ? { email: credentials.from, name: credentials.fromName } : { email: credentials.from }
}

export async function postBrevoEmail(options: {
  fetch: FetchLike
  credentials: BrevoCredentials
  message: TransportMessage
}): Promise<TransportResult & { providerMessageId?: string }> {
  const to = options.message.to.email ? sanitizeAddress(options.message.to.email) : ''
  if (!to) return { retry: false, errorCode: 'PROVIDER_REJECTED' }
  const templateId = parseBrevoTemplateId(options.message.providerTemplateId)
  if (!templateId || options.message.body || options.message.html) {
    throw new NotivoraError('TEMPLATE_DATA_INVALID', 'Brevo sends a numeric template id and params.')
  }
  let response: Response
  try {
    response = await options.fetch(BREVO_SMTP_EMAIL_URL, {
      method: 'POST',
      headers: {
        'api-key': options.credentials.apiKey,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        sender: senderFor(options.credentials),
        to: [{ email: to }],
        templateId,
        params: options.message.data ?? {},
        ...(options.message.headers ? { headers: options.message.headers } : {}),
      }),
    })
  } catch {
    return { retry: true, errorCode: 'TRANSPORT_ERROR' }
  }

  const body = await readBody(response)
  if (response.status >= 200 && response.status < 300) {
    const id =
      body !== null &&
      typeof body === 'object' &&
      !Array.isArray(body) &&
      typeof (body as { messageId?: unknown }).messageId === 'string'
        ? (body as { messageId: string }).messageId
        : undefined
    const safeId = id && options.credentials.apiKey && id.includes(options.credentials.apiKey) ? undefined : id
    return { retry: false, ...(safeId ? { providerMessageId: safeId } : {}) }
  }
  if (response.status >= 400 && response.status < 500) {
    return { retry: false, errorCode: errorCodeFromBody(body, options.credentials.apiKey) }
  }
  return { retry: true, errorCode: `HTTP_${response.status}` }
}

export function createBrevoTransport(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  fetch?: FetchLike
  fallback?: Partial<BrevoCredentials>
  includeEnv?: boolean
}): TransportAdapter {
  const fetchImpl = options.fetch ?? fetch
  return {
    async send(message) {
      if (message.channel !== 'email') {
        return { retry: false, errorCode: 'NO_ADAPTER' }
      }
      const resolved = await resolveEffectiveFeatures({
        databaseUrl: options.databaseUrl,
        installFeatures: options.installFeatures,
        tenantId: message.tenantId,
      })
      if (!resolved.features.includes('brevo')) {
        return { retry: false, errorCode: 'NO_ADAPTER' }
      }
      const credentials = await resolveBrevoCredentials({
        databaseUrl: options.databaseUrl,
        installFeatures: options.installFeatures,
        tenantId: message.tenantId,
        fallback: options.fallback,
        includeEnv: options.includeEnv,
      })
      if (!credentials) {
        return { retry: false, errorCode: 'PROVIDER_NOT_CONFIGURED' }
      }
      return postBrevoEmail({ fetch: fetchImpl, credentials, message })
    },
  }
}
