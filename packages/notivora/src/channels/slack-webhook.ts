import { isoNow, systemClock, type Clock } from '../clock.js'
import type { FeatureId } from '../features/ids.js'
import type { OnReply, ReplyEvent } from '../replies.js'
import { listTenantOverrides, withDriver } from '../runtime/config-store.js'
import { resolveEffectiveFeatures, resolveProviderCredentials } from '../runtime/secrets.js'
import { tableExists } from '../storage/migrate.js'
import { storeChatInbound } from './chat-inbound.js'
import { verifySlackSignature } from './slack-signature.js'
import { readTenantOnlySecrets } from './tenant-webhook.js'

export interface SlackWebhookResult {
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

export async function isSlackWebhookEnabled(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
}): Promise<boolean> {
  return featureSelected({ ...options, feature: 'slack' })
}

async function resolveSlackSecret(options: {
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
      provider: 'slack',
    })
    return stored.NOTIVORA_SLACK_SIGNING_SECRET?.trim() || null
  }
  const stored = await resolveProviderCredentials({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    provider: 'slack',
    includeEnv: options.includeEnv,
  })
  return stored.NOTIVORA_SLACK_SIGNING_SECRET?.trim() || options.fallback?.trim() || null
}

function slackEvent(payload: unknown): { eventId: string; text: string; challenge?: string } | null {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return null
  const body = payload as {
    type?: unknown
    challenge?: unknown
    event_id?: unknown
    event?: { type?: unknown; text?: unknown; subtype?: unknown; bot_id?: unknown }
  }
  if (body.type === 'url_verification' && typeof body.challenge === 'string') {
    return { eventId: '', text: '', challenge: body.challenge }
  }
  if (body.type !== 'event_callback' || !body.event || typeof body.event !== 'object') return null
  if (body.event.type !== 'message') return null
  if (body.event.subtype || body.event.bot_id) return null
  const eventId = typeof body.event_id === 'string' ? body.event_id.trim() : ''
  const text = typeof body.event.text === 'string' ? body.event.text : ''
  if (!eventId) return null
  return { eventId, text }
}

export async function handleSlackWebhook(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  rawBody: string
  headers: Headers
  clock?: Clock
  fallback?: string
  includeEnv?: boolean
  onReply?: OnReply
  tenantId?: string
}): Promise<SlackWebhookResult> {
  const clock = options.clock ?? systemClock
  const enabled = await isSlackWebhookEnabled({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
  })
  if (!enabled) return { status: 404, body: { code: 'NOT_FOUND' } }

  const secret = await resolveSlackSecret({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    tenantId: options.tenantId,
    fallback: options.tenantId !== undefined ? undefined : options.fallback,
    includeEnv: options.tenantId !== undefined ? false : options.includeEnv,
  })
  const valid =
    Boolean(secret) &&
    verifySlackSignature({
      signingSecret: secret ?? '',
      timestamp: header(options.headers, 'x-slack-request-timestamp'),
      rawBody: options.rawBody,
      signature: header(options.headers, 'x-slack-signature'),
      nowSeconds: Math.floor(clock.now().getTime() / 1000),
    })
  if (!valid) return { status: 401, body: { code: 'INBOUND_SIGNATURE_INVALID' } }

  let payload: unknown
  try {
    payload = JSON.parse(options.rawBody) as unknown
  } catch {
    return { status: 400, body: { code: 'INVALID_INPUT' } }
  }
  const event = slackEvent(payload)
  if (event?.challenge) return { status: 200, body: { challenge: event.challenge } }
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
          'slack',
          event.eventId,
          receivedAt,
        ])
        if (!correlate) return
        const stored = await storeChatInbound({
          driver: tx,
          channel: 'slack',
          provider: 'slack',
          body: event.text,
          eventId: event.eventId,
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
