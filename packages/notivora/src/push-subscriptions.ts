import { randomUUID } from 'node:crypto'
import { isoNow, systemClock, type Clock } from './clock.js'
import { decodeBase64Url } from './channels/web-push.js'
import { NotivoraError } from './errors.js'
import type { FeatureId } from './features/ids.js'
import { withDriver } from './runtime/config-store.js'
import { resolveEffectiveFeatures } from './runtime/secrets.js'
import { tableExists } from './storage/migrate.js'
import type { EndpointView } from './endpoints.js'

export interface PushSubscriptionInput {
  endpoint: string
  keys: { p256dh: string; auth: string }
}

export interface PushSubscriptionsApi {
  put(input: { subjectId: string; tenantId?: string; subscription: PushSubscriptionInput }): Promise<EndpointView>
  revoke(input: { id: string; subjectId: string; tenantId?: string }): Promise<{ id: string; revokedAt: string }>
}

export async function isWebPushEnabled(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  tenantId?: string
}): Promise<boolean> {
  const resolved = await resolveEffectiveFeatures({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    tenantId: options.tenantId,
  })
  if (resolved.features.includes('web-push')) return true
  if (options.tenantId) return false
  return withDriver(options.databaseUrl, async (driver) => {
    if (!(await tableExists(driver, 'notivora_feature_config'))) return false
    const tenants = await driver.all<{ tenant_id: string }>(
      "SELECT tenant_id FROM notivora_feature_config WHERE scope = 'tenant'",
    )
    for (const row of tenants) {
      const tenant = await resolveEffectiveFeatures({
        databaseUrl: options.databaseUrl,
        installFeatures: options.installFeatures,
        tenantId: row.tenant_id,
      })
      if (tenant.features.includes('web-push')) return true
    }
    return false
  })
}

function requireHttpsEndpoint(endpoint: string): string {
  const trimmed = endpoint.trim()
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new NotivoraError('INVALID_INPUT', 'Push endpoint must be https.')
  }
  if (parsed.protocol !== 'https:') {
    throw new NotivoraError('INVALID_INPUT', 'Push endpoint must be https.')
  }
  return trimmed
}

function requireKeys(keys: { p256dh?: unknown; auth?: unknown }): { p256dh: string; auth: string } {
  const p256dh = typeof keys.p256dh === 'string' ? keys.p256dh.trim() : ''
  const auth = typeof keys.auth === 'string' ? keys.auth.trim() : ''
  const publicKey = decodeBase64Url(p256dh)
  const authSecret = decodeBase64Url(auth)
  if (publicKey.length !== 65 || publicKey[0] !== 0x04 || authSecret.length !== 16) {
    throw new NotivoraError('INVALID_INPUT', 'Push subscription keys are not valid.')
  }
  return { p256dh, auth }
}

export function createPushSubscriptions(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  clock?: Clock
}): PushSubscriptionsApi {
  const clock = options.clock ?? systemClock

  async function requireEnabled(tenantId?: string): Promise<void> {
    const resolved = await resolveEffectiveFeatures({
      databaseUrl: options.databaseUrl,
      installFeatures: options.installFeatures,
      tenantId,
    })
    if (!resolved.features.includes('web-push')) {
      throw new NotivoraError('FEATURE_NOT_ENABLED', 'Feature "web-push" is not enabled.')
    }
  }

  return {
    async put(input) {
      const subjectId = input.subjectId.trim()
      if (!subjectId) throw new NotivoraError('INVALID_INPUT', 'subjectId is required.')
      await requireEnabled(input.tenantId)
      const endpoint = requireHttpsEndpoint(input.subscription.endpoint)
      const keys = requireKeys(input.subscription.keys ?? {})
      return withDriver(options.databaseUrl, async (driver) => {
        if (!(await tableExists(driver, 'notivora_endpoints'))) {
          throw new NotivoraError('FEATURE_NOT_ENABLED', 'Feature "web-push" is not enabled.')
        }
        const revokedAt = isoNow(clock)
        const id = randomUUID()
        await driver.transaction(async (tx) => {
          await tx.run(
            `UPDATE notivora_endpoints
             SET revoked_at = ?
             WHERE scope = 'subject' AND subject_id = ? AND channel = 'web_push' AND revoked_at IS NULL`,
            [revokedAt, subjectId],
          )
          await tx.run(
            `INSERT INTO notivora_endpoints (id, scope, subject_id, tenant_id, channel, address, metadata_json, revoked_at, session_expires_at)
             VALUES (?, 'subject', ?, NULL, 'web_push', ?, ?, NULL, NULL)`,
            [id, subjectId, endpoint, JSON.stringify(keys)],
          )
        })
        return {
          id,
          scope: 'subject',
          channel: 'web_push',
          tenantId: null,
          revokedAt: null,
          connected: true,
        }
      })
    },

    async revoke(input) {
      const id = input.id.trim()
      const subjectId = input.subjectId.trim()
      if (!id || !subjectId) throw new NotivoraError('NOT_FOUND', 'Push subscription was not found.')
      await requireEnabled(input.tenantId)
      return withDriver(options.databaseUrl, async (driver) => {
        if (!(await tableExists(driver, 'notivora_endpoints'))) {
          throw new NotivoraError('NOT_FOUND', 'Push subscription was not found.')
        }
        const row = await driver.get<{
          id: string
          subject_id: string | null
          channel: string
          revoked_at: string | null
        }>(
          `SELECT id, subject_id, channel, revoked_at FROM notivora_endpoints WHERE id = ?`,
          [id],
        )
        if (!row || row.channel !== 'web_push' || row.subject_id !== subjectId) {
          throw new NotivoraError('NOT_FOUND', 'Push subscription was not found.')
        }
        if (row.revoked_at) return { id: row.id, revokedAt: row.revoked_at }
        const revokedAt = isoNow(clock)
        await driver.run('UPDATE notivora_endpoints SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', [
          revokedAt,
          row.id,
        ])
        const stored = await driver.get<{ revoked_at: string | null }>(
          'SELECT revoked_at FROM notivora_endpoints WHERE id = ?',
          [row.id],
        )
        return { id: row.id, revokedAt: stored?.revoked_at ?? revokedAt }
      })
    },
  }
}
