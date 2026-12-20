import { NotivoraError } from '../errors.js'
import type { FeatureId } from '../features/ids.js'
import { resolveEffectiveFeatures, resolveProviderCredentials } from '../runtime/secrets.js'
import { readTenantOnlySecrets } from './tenant-webhook.js'
import type { TransportAdapter, TransportMessage, TransportResult } from '../send/types.js'

export const RESEND_EMAILS_URL = 'https://api.resend.com/emails'
export const RESEND_RECEIVING_URL = 'https://api.resend.com/emails/receiving'

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

export interface ResendCredentials {
  apiKey: string
  from: string
  webhookSecret?: string
  replyDomain?: string
}

function trim(value: string | undefined): string {
  return value?.trim() ?? ''
}

export async function resolveResendCredentials(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  tenantId?: string
  fallback?: Partial<ResendCredentials>
  includeEnv?: boolean
}): Promise<ResendCredentials | null> {
  const stored = await resolveProviderCredentials({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    tenantId: options.tenantId,
    provider: 'resend',
    includeEnv: options.includeEnv,
  })
  const apiKey = trim(stored.NOTIVORA_RESEND_API_KEY) || trim(options.fallback?.apiKey)
  const from = trim(stored.NOTIVORA_EMAIL_FROM) || trim(options.fallback?.from)
  if (!apiKey || !from) return null
  return { apiKey, from }
}

export async function requireResendCredentials(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  tenantId?: string
  fallback?: Partial<ResendCredentials>
  includeEnv?: boolean
}): Promise<ResendCredentials> {
  const credentials = await resolveResendCredentials(options)
  if (!credentials) {
    throw new NotivoraError('PROVIDER_NOT_CONFIGURED', 'Resend is not configured for this workspace.')
  }
  return credentials
}

export async function resolveResendWebhookSecret(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  tenantId?: string
  tenantOnly?: boolean
  fallback?: string
  includeEnv?: boolean
}): Promise<string | null> {
  if (options.tenantOnly) {
    if (!options.tenantId) return null
    const stored = await readTenantOnlySecrets({
      databaseUrl: options.databaseUrl,
      tenantId: options.tenantId,
      provider: 'resend',
    })
    const secret = trim(stored.NOTIVORA_RESEND_WEBHOOK_SECRET)
    return secret || null
  }
  const stored = await resolveProviderCredentials({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    provider: 'resend',
    includeEnv: options.includeEnv,
  })
  const secret = trim(stored.NOTIVORA_RESEND_WEBHOOK_SECRET) || trim(options.fallback)
  return secret || null
}

export async function resolveResendApiKey(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  tenantId?: string
  tenantOnly?: boolean
  fallback?: string
  includeEnv?: boolean
}): Promise<string | null> {
  if (options.tenantOnly) {
    if (!options.tenantId) return null
    const stored = await readTenantOnlySecrets({
      databaseUrl: options.databaseUrl,
      tenantId: options.tenantId,
      provider: 'resend',
    })
    const apiKey = trim(stored.NOTIVORA_RESEND_API_KEY)
    return apiKey || null
  }
  const stored = await resolveProviderCredentials({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    tenantId: options.tenantId,
    provider: 'resend',
    includeEnv: options.includeEnv,
  })
  const apiKey = trim(stored.NOTIVORA_RESEND_API_KEY) || trim(options.fallback)
  return apiKey || null
}

export async function resolveResendReplyDomain(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  tenantId?: string
  fallback?: string
  includeEnv?: boolean
}): Promise<string | null> {
  const stored = await resolveProviderCredentials({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    tenantId: options.tenantId,
    provider: 'resend',
    includeEnv: options.includeEnv,
  })
  const domain = trim(stored.NOTIVORA_REPLY_DOMAIN) || trim(options.fallback)
  return domain || null
}

function errorCodeFromBody(body: unknown, apiKey: string): string {
  if (body !== null && typeof body === 'object' && !Array.isArray(body)) {
    const record = body as { name?: unknown; code?: unknown }
    const raw =
      typeof record.name === 'string' && record.name.trim() !== ''
        ? record.name.trim()
        : typeof record.code === 'string' && record.code.trim() !== ''
          ? record.code.trim()
          : ''
    if (raw) {
      if (apiKey && raw.includes(apiKey)) return 'PROVIDER_REJECTED'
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

export async function postResendEmail(options: {
  fetch: FetchLike
  credentials: ResendCredentials
  message: TransportMessage
}): Promise<TransportResult & { providerMessageId?: string }> {
  const to = options.message.to.email
  if (!to) {
    return { retry: false, errorCode: 'PROVIDER_REJECTED' }
  }
  if (options.message.providerTemplateId) {
    return { retry: false, errorCode: 'PROVIDER_REJECTED' }
  }
  let response: Response
  try {
    response = await options.fetch(RESEND_EMAILS_URL, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${options.credentials.apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        from: options.credentials.from,
        to,
        subject: options.message.title ?? '',
        text: options.message.body ?? '',
        html: options.message.html ?? '',
        ...(options.message.headers ? { headers: options.message.headers } : {}),
      }),
    })
  } catch {
    return { retry: true, errorCode: 'TRANSPORT_ERROR' }
  }

  const body = await readBody(response)
  if (response.status >= 200 && response.status < 300) {
    const id =
      body !== null && typeof body === 'object' && !Array.isArray(body) && typeof (body as { id?: unknown }).id === 'string'
        ? (body as { id: string }).id
        : undefined
    const safeId = id && options.credentials.apiKey && id.includes(options.credentials.apiKey) ? undefined : id
    return { retry: false, ...(safeId ? { providerMessageId: safeId } : {}) }
  }
  if (response.status >= 400 && response.status < 500) {
    return { retry: false, errorCode: errorCodeFromBody(body, options.credentials.apiKey) }
  }
  return { retry: true, errorCode: `HTTP_${response.status}` }
}

export function createResendTransport(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  fetch?: FetchLike
  fallback?: Partial<ResendCredentials>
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
      if (!resolved.features.includes('resend')) {
        return { retry: false, errorCode: 'NO_ADAPTER' }
      }
      const credentials = await resolveResendCredentials({
        databaseUrl: options.databaseUrl,
        installFeatures: options.installFeatures,
        tenantId: message.tenantId,
        fallback: options.fallback,
        includeEnv: options.includeEnv,
      })
      if (!credentials) {
        return { retry: false, errorCode: 'PROVIDER_NOT_CONFIGURED' }
      }
      return postResendEmail({ fetch: fetchImpl, credentials, message })
    },
  }
}
