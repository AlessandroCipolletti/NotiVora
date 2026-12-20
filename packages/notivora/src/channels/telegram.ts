import { NotivoraError } from '../errors.js'
import type { FeatureId } from '../features/ids.js'
import { resolveEffectiveFeatures, resolveProviderCredentials } from '../runtime/secrets.js'
import { readTenantOnlySecrets } from './tenant-webhook.js'
import { withDriver } from '../runtime/config-store.js'
import { tableExists } from '../storage/migrate.js'
import type { TransportAdapter, TransportMessage, TransportResult } from '../send/types.js'
import type { FetchLike } from './resend.js'

export interface TelegramCredentials {
  botToken: string
  webhookSecret: string
  botUsername: string
}

function trim(value: string | undefined): string {
  return value?.trim() ?? ''
}

export function telegramSendUrl(botToken: string): string {
  return `https://api.telegram.org/bot${botToken}/sendMessage`
}

function leaksToken(value: string, token: string): boolean {
  return token !== '' && value.includes(token)
}

export async function resolveTelegramCredentials(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  tenantId?: string
  fallback?: Partial<TelegramCredentials>
  includeEnv?: boolean
}): Promise<TelegramCredentials | null> {
  const stored = await resolveProviderCredentials({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    tenantId: options.tenantId,
    provider: 'telegram',
    includeEnv: options.includeEnv,
  })
  const botToken = trim(stored.NOTIVORA_TELEGRAM_BOT_TOKEN) || trim(options.fallback?.botToken)
  const webhookSecret = trim(stored.NOTIVORA_TELEGRAM_WEBHOOK_SECRET) || trim(options.fallback?.webhookSecret)
  const botUsername = trim(stored.NOTIVORA_TELEGRAM_BOT_USERNAME) || trim(options.fallback?.botUsername)
  if (!botToken || !webhookSecret) return null
  return { botToken, webhookSecret, botUsername }
}

export async function resolveTelegramInstallWebhookSecret(options: {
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
      provider: 'telegram',
    })
    const secret = trim(stored.NOTIVORA_TELEGRAM_WEBHOOK_SECRET)
    return secret || null
  }
  const stored = await resolveProviderCredentials({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    provider: 'telegram',
    includeEnv: options.includeEnv,
  })
  const secret = trim(stored.NOTIVORA_TELEGRAM_WEBHOOK_SECRET) || trim(options.fallback)
  return secret || null
}

export async function requireTelegramCredentials(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  tenantId?: string
  fallback?: Partial<TelegramCredentials>
  includeEnv?: boolean
}): Promise<TelegramCredentials> {
  const credentials = await resolveTelegramCredentials(options)
  if (!credentials) {
    throw new NotivoraError('PROVIDER_NOT_CONFIGURED', 'Telegram is not configured for this workspace.')
  }
  return credentials
}

export async function lookupTelegramChat(options: {
  databaseUrl: string
  subjectId: string
}): Promise<string | null> {
  return withDriver(options.databaseUrl, async (driver) => {
    if (!(await tableExists(driver, 'notivora_endpoints'))) return null
    const row = await driver.get<{ address: string }>(
      `SELECT address FROM notivora_endpoints
       WHERE scope = 'subject' AND subject_id = ? AND channel = 'telegram' AND revoked_at IS NULL
       ORDER BY id DESC`,
      [options.subjectId],
    )
    const chatId = row?.address?.trim()
    return chatId ? chatId : null
  })
}

async function readBody(response: Response): Promise<unknown> {
  const text = await response.text()
  if (!text) return null
  try {
    return JSON.parse(text) as unknown
  } catch {
    return { description: text }
  }
}

function messageIdOf(body: unknown): string | undefined {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return undefined
  const result = (body as { result?: { message_id?: unknown } }).result
  if (typeof result?.message_id === 'number') return String(result.message_id)
  if (typeof result?.message_id === 'string' && result.message_id.trim() !== '') return result.message_id.trim()
  return undefined
}

function errorCodeFromBody(body: unknown, token: string): string {
  if (body !== null && typeof body === 'object' && !Array.isArray(body)) {
    const description = (body as { description?: unknown }).description
    if (typeof description === 'string' && description.trim() !== '') {
      return leaksToken(description, token) ? 'PROVIDER_REJECTED' : description.trim()
    }
  }
  return 'PROVIDER_REJECTED'
}

export async function postTelegramMessage(options: {
  fetch: FetchLike
  credentials: TelegramCredentials
  chatId: string
  text: string
}): Promise<TransportResult & { providerMessageId?: string }> {
  let response: Response
  try {
    response = await options.fetch(telegramSendUrl(options.credentials.botToken), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: options.chatId, text: options.text }),
    })
  } catch {
    return { retry: true, errorCode: 'TRANSPORT_ERROR' }
  }
  const parsed = await readBody(response)
  if (response.status >= 200 && response.status < 300) {
    const ok = parsed !== null && typeof parsed === 'object' && (parsed as { ok?: unknown }).ok === true
    if (!ok) return { retry: false, errorCode: errorCodeFromBody(parsed, options.credentials.botToken) }
    const messageId = messageIdOf(parsed)
    const safeId = messageId && leaksToken(messageId, options.credentials.botToken) ? undefined : messageId
    return { retry: false, ...(safeId ? { providerMessageId: safeId } : {}) }
  }
  if (response.status === 429) {
    return { retry: true, errorCode: 'HTTP_429' }
  }
  if (response.status >= 400 && response.status < 500) {
    return { retry: false, errorCode: errorCodeFromBody(parsed, options.credentials.botToken) }
  }
  return { retry: true, errorCode: `HTTP_${response.status}` }
}

export function createTelegramTransport(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  fetch?: FetchLike
  fallback?: Partial<TelegramCredentials>
  includeEnv?: boolean
}): TransportAdapter {
  const fetchImpl = options.fetch ?? fetch
  return {
    async send(message: TransportMessage) {
      if (message.channel !== 'telegram') {
        return { retry: false, errorCode: 'NO_ADAPTER' }
      }
      const resolved = await resolveEffectiveFeatures({
        databaseUrl: options.databaseUrl,
        installFeatures: options.installFeatures,
        tenantId: message.tenantId,
      })
      if (!resolved.features.includes('telegram')) {
        return { retry: false, errorCode: 'NO_ADAPTER' }
      }
      const chatId = await lookupTelegramChat({
        databaseUrl: options.databaseUrl,
        subjectId: message.to.subjectId,
      })
      if (!chatId) return { retry: false, errorCode: 'ADDRESS_MISSING' }
      const credentials = await resolveTelegramCredentials({
        databaseUrl: options.databaseUrl,
        installFeatures: options.installFeatures,
        tenantId: message.tenantId,
        fallback: options.fallback,
        includeEnv: options.includeEnv,
      })
      if (!credentials) {
        return { retry: false, errorCode: 'PROVIDER_NOT_CONFIGURED' }
      }
      return postTelegramMessage({
        fetch: fetchImpl,
        credentials,
        chatId,
        text: message.body ?? message.title ?? '',
      })
    },
  }
}
