import { randomUUID } from 'node:crypto'
import { isoNow, systemClock, type Clock } from './clock.js'
import { NotivoraError } from './errors.js'
import type { FeatureId } from './features/ids.js'
import { withDriver, withDriverRead } from './runtime/config-store.js'
import { resolveEffectiveFeatures } from './runtime/secrets.js'
import { tableExists } from './storage/migrate.js'

export const CONNECTION_FEATURE_IDS = ['telegram', 'slack', 'discord', 'web-push'] as const satisfies readonly FeatureId[]

export type EndpointRole = 'owner' | 'member'
export type EndpointScopeName = 'subject' | 'tenant' | 'install'
export type RegisterChannel = 'slack' | 'discord'

export interface EndpointView {
  id: string
  scope: EndpointScopeName
  channel: string
  tenantId: string | null
  revokedAt: string | null
  connected: true
  chat?: string
}

export interface EndpointsApi {
  list(input: { subjectId: string; tenantId?: string; role?: EndpointRole }): Promise<{ items: EndpointView[] }>
  revoke(input: {
    id: string
    subjectId: string
    tenantId?: string
    role?: EndpointRole
  }): Promise<{ id: string; revokedAt: string }>
  register(input: { tenantId?: string; channel: string; url: string }): Promise<EndpointView>
}

interface EndpointRow {
  id: string
  scope: string
  subject_id: string | null
  tenant_id: string | null
  channel: string
  address: string
  revoked_at: string | null
}

export function hasConnectionFeature(features: readonly FeatureId[]): boolean {
  return CONNECTION_FEATURE_IDS.some((id) => features.includes(id))
}

export async function isEndpointsEnabled(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  tenantId?: string
}): Promise<boolean> {
  const resolved = await resolveEffectiveFeatures({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
  })
  return hasConnectionFeature(resolved.features)
}

function redactChat(address: string): string {
  const digits = address.replace(/\D/g, '')
  if (digits.length >= 2) return digits.slice(-2)
  if (address.length >= 2) return address.slice(-2)
  return address
}

function toView(row: EndpointRow): EndpointView {
  const view: EndpointView = {
    id: row.id,
    scope: row.scope === 'tenant' ? 'tenant' : row.scope === 'install' ? 'install' : 'subject',
    channel: row.channel,
    tenantId: row.tenant_id,
    revokedAt: row.revoked_at,
    connected: true,
  }
  if (row.channel === 'telegram') view.chat = redactChat(row.address)
  return view
}

function requireHttpsUrl(url: string): string {
  const trimmed = url.trim()
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new NotivoraError('INVALID_INPUT', 'Webhook URL must be https.')
  }
  if (parsed.protocol !== 'https:') {
    throw new NotivoraError('INVALID_INPUT', 'Webhook URL must be https.')
  }
  return trimmed
}

function canAccess(row: EndpointRow, input: { subjectId: string; tenantId?: string; role?: EndpointRole }): boolean {
  if (row.scope === 'subject') return row.subject_id === input.subjectId
  if (row.scope === 'tenant') {
    return input.role === 'owner' && Boolean(input.tenantId) && row.tenant_id === input.tenantId
  }
  if (row.scope === 'install') return input.role === 'owner' && !input.tenantId
  return false
}

export function createEndpoints(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  clock?: Clock
}): EndpointsApi {
  const clock = options.clock ?? systemClock

  async function requireEnabled(tenantId?: string): Promise<FeatureId[]> {
    const resolved = await resolveEffectiveFeatures({
      databaseUrl: options.databaseUrl,
      installFeatures: options.installFeatures,
      tenantId,
    })
    if (!hasConnectionFeature(resolved.features)) {
      throw new NotivoraError('FEATURE_NOT_ENABLED', 'Connection endpoints are not enabled.')
    }
    return resolved.features
  }

  return {
    async list(input) {
      const subjectId = input.subjectId.trim()
      if (!subjectId) throw new NotivoraError('INVALID_INPUT', 'subjectId is required.')
      await requireEnabled(input.tenantId)
      return withDriverRead(options.databaseUrl, async (driver) => {
        if (!(await tableExists(driver, 'notivora_endpoints'))) return { items: [] }
        const subjectRows = await driver.all<EndpointRow>(
          `SELECT id, scope, subject_id, tenant_id, channel, address, revoked_at
           FROM notivora_endpoints
           WHERE scope = 'subject' AND subject_id = ?
           ORDER BY id`,
          [subjectId],
        )
        const items = subjectRows.map(toView)
        if (input.role === 'owner' && input.tenantId) {
          const tenantRows = await driver.all<EndpointRow>(
            `SELECT id, scope, subject_id, tenant_id, channel, address, revoked_at
             FROM notivora_endpoints
             WHERE scope = 'tenant' AND tenant_id = ?
             ORDER BY id`,
            [input.tenantId],
          )
          items.push(...tenantRows.map(toView))
        }
        if (input.role === 'owner' && !input.tenantId) {
          const installRows = await driver.all<EndpointRow>(
            `SELECT id, scope, subject_id, tenant_id, channel, address, revoked_at
             FROM notivora_endpoints
             WHERE scope = 'install'
             ORDER BY id`,
          )
          items.push(...installRows.map(toView))
        }
        return { items }
      })
    },

    async revoke(input) {
      const id = input.id.trim()
      const subjectId = input.subjectId.trim()
      if (!id || !subjectId) throw new NotivoraError('NOT_FOUND', 'Endpoint was not found.')
      await requireEnabled(input.tenantId)
      return withDriver(options.databaseUrl, async (driver) => {
        if (!(await tableExists(driver, 'notivora_endpoints'))) {
          throw new NotivoraError('NOT_FOUND', 'Endpoint was not found.')
        }
        const row = await driver.get<EndpointRow>(
          `SELECT id, scope, subject_id, tenant_id, channel, address, revoked_at
           FROM notivora_endpoints WHERE id = ?`,
          [id],
        )
        if (!row || !canAccess(row, input)) {
          throw new NotivoraError('NOT_FOUND', 'Endpoint was not found.')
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

    async register(input) {
      const tenantId = input.tenantId?.trim() || undefined
      const channel = input.channel.trim()
      if (channel !== 'slack' && channel !== 'discord') {
        throw new NotivoraError('INVALID_INPUT', 'channel must be slack or discord.')
      }
      const features = await requireEnabled(tenantId)
      if (!features.includes(channel)) {
        throw new NotivoraError('FEATURE_NOT_ENABLED', `Feature "${channel}" is not enabled.`)
      }
      const address = requireHttpsUrl(input.url)
      const scope = tenantId ? 'tenant' : 'install'
      return withDriver(options.databaseUrl, async (driver) => {
        if (!(await tableExists(driver, 'notivora_endpoints'))) {
          throw new NotivoraError('FEATURE_NOT_ENABLED', 'Connection endpoints are not enabled.')
        }
        const revokedAt = isoNow(clock)
        const id = randomUUID()
        await driver.transaction(async (tx) => {
          if (tenantId) {
            await tx.run(
              `UPDATE notivora_endpoints
               SET revoked_at = ?
               WHERE scope = 'tenant' AND tenant_id = ? AND channel = ? AND revoked_at IS NULL`,
              [revokedAt, tenantId, channel],
            )
          } else {
            await tx.run(
              `UPDATE notivora_endpoints
               SET revoked_at = ?
               WHERE scope = 'install' AND channel = ? AND revoked_at IS NULL`,
              [revokedAt, channel],
            )
          }
          await tx.run(
            `INSERT INTO notivora_endpoints (id, scope, subject_id, tenant_id, channel, address, metadata_json, revoked_at, session_expires_at)
             VALUES (?, ?, NULL, ?, ?, ?, NULL, NULL, NULL)`,
            [id, scope, tenantId ?? null, channel, address],
          )
        })
        return {
          id,
          scope,
          channel,
          tenantId: tenantId ?? null,
          revokedAt: null,
          connected: true,
        }
      })
    },
  }
}