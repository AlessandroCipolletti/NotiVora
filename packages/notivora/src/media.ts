import { NotivoraError } from './errors.js'
import type { FeatureId } from './features/ids.js'
import { listTenantOverrides, withDriver } from './runtime/config-store.js'
import { resolveEffectiveFeatures } from './runtime/secrets.js'
import { tableExists } from './storage/migrate.js'
import type { FetchLike } from './channels/resend.js'
import {
  resolveTwilioWhatsAppCredentials,
  type TwilioWhatsAppCredentials,
} from './channels/twilio-whatsapp.js'
import type { ReplyMedia } from './replies.js'

export interface MediaFetchResult {
  contentType: string
  bytes: Uint8Array
}

function parseMedia(value: string | null): ReplyMedia | null {
  if (!value) return null
  try {
    const parsed = JSON.parse(value) as ReplyMedia
    if (!parsed || typeof parsed !== 'object') return null
    if (typeof parsed.providerMediaId !== 'string' || parsed.providerMediaId.trim() === '') return null
    return parsed
  } catch {
    return null
  }
}

async function mediaFetchEnabled(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  tenantId?: string
}): Promise<boolean> {
  const enabled = (features: readonly FeatureId[]) =>
    features.includes('twilio-whatsapp') && features.includes('replies')
  if (options.tenantId) {
    const resolved = await resolveEffectiveFeatures({
      databaseUrl: options.databaseUrl,
      installFeatures: options.installFeatures,
      tenantId: options.tenantId,
    })
    return enabled(resolved.features)
  }
  const install = await resolveEffectiveFeatures({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
  })
  if (enabled(install.features)) return true
  return withDriver(options.databaseUrl, async (driver) => {
    if (!(await tableExists(driver, 'notivora_feature_config'))) return false
    const tenants = await listTenantOverrides(driver)
    for (const tenantId of tenants) {
      const resolved = await resolveEffectiveFeatures({
        databaseUrl: options.databaseUrl,
        installFeatures: options.installFeatures,
        tenantId,
      })
      if (enabled(resolved.features)) return true
    }
    return false
  })
}

function isTwilioMediaUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && (url.hostname === 'api.twilio.com' || url.hostname.endsWith('.twilio.com'))
  } catch {
    return false
  }
}

export async function fetchInboundMedia(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  inboundId: string
  fetch?: FetchLike
  fallback?: Partial<TwilioWhatsAppCredentials>
  includeEnv?: boolean
}): Promise<MediaFetchResult> {
  const row = await withDriver(options.databaseUrl, async (driver) => {
    if (!(await tableExists(driver, 'notivora_inbound_messages'))) {
      throw new NotivoraError('FEATURE_NOT_ENABLED', 'Feature "replies" is not enabled.')
    }
    const inbound = await driver.get<{
      media_json: string | null
      provider: string | null
      subject_id: string | null
      tenant_id: string | null
    }>(
      `SELECT i.media_json, i.provider, i.subject_id, n.tenant_id
       FROM notivora_inbound_messages i
       LEFT JOIN notivora_notifications n ON n.id = i.notification_id
       WHERE i.id = ?`,
      [options.inboundId],
    )
    if (!inbound) return null
    if (inbound.tenant_id || !inbound.subject_id) return inbound
    const tenants = await driver.all<{ tenant_id: string | null }>(
      `SELECT DISTINCT n.tenant_id
       FROM notivora_deliveries d
       JOIN notivora_notifications n ON n.id = d.notification_id
       WHERE d.channel = 'whatsapp' AND d.subject_id = ?`,
      [inbound.subject_id],
    )
    const unique = [...new Set(tenants.map((item) => item.tenant_id).filter((value): value is string => Boolean(value)))]
    return { ...inbound, tenant_id: unique.length === 1 ? unique[0] ?? null : null }
  })
  if (!row) throw new NotivoraError('NOT_FOUND', 'Inbound message was not found.')
  if (!(await mediaFetchEnabled({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    tenantId: row.tenant_id ?? undefined,
  }))) {
    throw new NotivoraError('FEATURE_NOT_ENABLED', 'Feature "twilio-whatsapp" is not enabled.')
  }
  const media = parseMedia(row.media_json)
  if (!media) throw new NotivoraError('NOT_FOUND', 'Inbound media was not found.')
  if (row.provider !== 'twilio-whatsapp') {
    throw new NotivoraError('FEATURE_NOT_ENABLED', 'Media fetch is not available for this channel.')
  }
  if (!isTwilioMediaUrl(media.providerMediaId)) {
    throw new NotivoraError('PROVIDER_REJECTED', 'WhatsApp media could not be fetched.')
  }
  const credentials = await resolveTwilioWhatsAppCredentials({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    tenantId: row.tenant_id ?? undefined,
    fallback: options.fallback,
    includeEnv: options.includeEnv,
  })
  if (!credentials) {
    throw new NotivoraError('PROVIDER_NOT_CONFIGURED', 'Twilio WhatsApp is not configured for this workspace.')
  }
  const fetchImpl = options.fetch ?? fetch
  const response = await fetchImpl(media.providerMediaId, {
    method: 'GET',
    headers: {
      authorization: `Basic ${Buffer.from(`${credentials.accountSid}:${credentials.authToken}`).toString('base64')}`,
    },
  })
  if (!response.ok) {
    throw new NotivoraError('PROVIDER_REJECTED', 'WhatsApp media could not be fetched.')
  }
  const bytes = new Uint8Array(await response.arrayBuffer())
  return {
    contentType: media.contentType || response.headers.get('content-type') || 'application/octet-stream',
    bytes,
  }
}
