import { isoNow, systemClock, type Clock } from '../clock.js'
import type { FeatureId } from '../features/ids.js'
import type { OnReply, ReplyEvent } from '../replies.js'
import { listTenantOverrides, withDriver } from '../runtime/config-store.js'
import { resolveEffectiveFeatures, resolveProviderCredentials } from '../runtime/secrets.js'
import { tableExists } from '../storage/migrate.js'
import { storeChatInbound } from './chat-inbound.js'
import { verifyDiscordSignature } from './discord-signature.js'
import { readTenantOnlySecrets } from './tenant-webhook.js'

export interface DiscordWebhookResult {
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

export async function isDiscordWebhookEnabled(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
}): Promise<boolean> {
  return featureSelected({ ...options, feature: 'discord' })
}

async function resolveDiscordKey(options: {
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
      provider: 'discord',
    })
    return stored.NOTIVORA_DISCORD_PUBLIC_KEY?.trim() || null
  }
  const stored = await resolveProviderCredentials({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    provider: 'discord',
    includeEnv: options.includeEnv,
  })
  return stored.NOTIVORA_DISCORD_PUBLIC_KEY?.trim() || options.fallback?.trim() || null
}

function discordEvent(payload: unknown): {
  ping: boolean
  eventId: string
  text: string
  threadMessageId?: string
} | null {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return null
  const body = payload as {
    type?: unknown
    id?: unknown
    content?: unknown
    data?: { custom_id?: unknown; content?: unknown }
    message?: { content?: unknown; id?: unknown }
    message_reference?: { message_id?: unknown }
    referenced_message?: { id?: unknown }
  }
  if (body.type === 1) return { ping: true, eventId: '', text: '' }
  const eventId = typeof body.id === 'string' ? body.id.trim() : ''
  const text =
    (typeof body.content === 'string' && body.content) ||
    (typeof body.data?.content === 'string' && body.data.content) ||
    (typeof body.message?.content === 'string' && body.message.content) ||
    (typeof body.data?.custom_id === 'string' && body.data.custom_id) ||
    ''
  if (!eventId) return null
  const threadMessageId =
    (typeof body.message_reference?.message_id === 'string' && body.message_reference.message_id.trim()) ||
    (typeof body.referenced_message?.id === 'string' && body.referenced_message.id.trim()) ||
    undefined
  return { ping: false, eventId, text, ...(threadMessageId ? { threadMessageId } : {}) }
}

export async function handleDiscordWebhook(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  rawBody: string
  headers: Headers
  clock?: Clock
  fallback?: string
  includeEnv?: boolean
  onReply?: OnReply
  tenantId?: string
}): Promise<DiscordWebhookResult> {
  const clock = options.clock ?? systemClock
  const enabled = await isDiscordWebhookEnabled({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
  })
  if (!enabled) return { status: 404, body: { code: 'NOT_FOUND' } }

  const publicKey = await resolveDiscordKey({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    tenantId: options.tenantId,
    fallback: options.tenantId !== undefined ? undefined : options.fallback,
    includeEnv: options.tenantId !== undefined ? false : options.includeEnv,
  })
  const valid =
    Boolean(publicKey) &&
    verifyDiscordSignature({
      publicKey: publicKey ?? '',
      timestamp: header(options.headers, 'x-signature-timestamp'),
      rawBody: options.rawBody,
      signature: header(options.headers, 'x-signature-ed25519'),
    })
  if (!valid) return { status: 401, body: { code: 'INBOUND_SIGNATURE_INVALID' } }

  let payload: unknown
  try {
    payload = JSON.parse(options.rawBody) as unknown
  } catch {
    return { status: 400, body: { code: 'INVALID_INPUT' } }
  }
  const event = discordEvent(payload)
  if (event?.ping) return { status: 200, body: { type: 1 } }
  if (!event) return { status: 200, body: { ok: true } }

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
          'discord',
          event.eventId,
          receivedAt,
        ])
        if (!correlate) return
        const stored = await storeChatInbound({
          driver: tx,
          channel: 'discord',
          provider: 'discord',
          body: event.text,
          eventId: event.eventId,
          now: receivedAt,
          tenantId: options.tenantId,
          threadMessageId: event.threadMessageId,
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
