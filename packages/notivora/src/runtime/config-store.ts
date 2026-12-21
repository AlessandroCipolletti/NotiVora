import { openDriver, type SqlDriver } from '../storage/driver.js'
import { tableExists } from '../storage/migrate.js'

export type ConfigScope = 'install' | 'tenant'
export type FeatureConfigScope = ConfigScope | 'available'
export type ConfigSource = 'tenant' | 'install' | 'env'

export interface FeatureConfigRow {
  scope: ConfigScope
  tenantId: string
  features: string[]
}

const INSTALL_TENANT = ''

function parseFeatures(raw: string): string[] {
  const parsed = JSON.parse(raw) as unknown
  return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
}

export async function withDriver<T>(databaseUrl: string, run: (driver: SqlDriver) => Promise<T>): Promise<T> {
  const driver = await openDriver(databaseUrl)
  try {
    return await run(driver)
  } finally {
    await driver.close()
  }
}

export async function readFeatureConfig(
  driver: SqlDriver,
  scope: FeatureConfigScope,
  tenantId: string,
): Promise<FeatureConfigRow | null> {
  if (!(await tableExists(driver, 'notivora_feature_config'))) return null
  const row = await driver.get<{ scope: FeatureConfigScope; tenant_id: string; features: string }>(
    'SELECT scope, tenant_id, features FROM notivora_feature_config WHERE scope = ? AND tenant_id = ?',
    [scope, tenantId],
  )
  if (!row) return null
  return {
    scope: row.scope === 'available' ? 'install' : row.scope,
    tenantId: row.tenant_id,
    features: parseFeatures(row.features),
  }
}

export async function writeFeatureConfig(
  driver: SqlDriver,
  scope: FeatureConfigScope,
  tenantId: string,
  features: readonly string[],
  actorSubjectId: string,
): Promise<void> {
  const updatedAt = new Date().toISOString()
  const existing = await readFeatureConfig(driver, scope, tenantId)
  if (existing) {
    await driver.run(
      'UPDATE notivora_feature_config SET features = ?, updated_at = ?, updated_by = ? WHERE scope = ? AND tenant_id = ?',
      [JSON.stringify(features), updatedAt, actorSubjectId, scope, tenantId],
    )
    return
  }
  await driver.run(
    'INSERT INTO notivora_feature_config (scope, tenant_id, features, updated_at, updated_by) VALUES (?, ?, ?, ?, ?)',
    [scope, tenantId, JSON.stringify(features), updatedAt, actorSubjectId],
  )
}

export async function listTenantOverrides(driver: SqlDriver): Promise<string[]> {
  const rows = await driver.all<{ tenant_id: string }>(
    "SELECT tenant_id FROM notivora_feature_config WHERE scope = 'tenant'",
  )
  return rows.map((row) => row.tenant_id)
}

export async function cancelQueuedDeliveries(
  driver: SqlDriver,
  channels: readonly string[],
  tenantId: string | null,
  inheritedTenantIds: readonly string[] | null,
): Promise<void> {
  if (channels.length === 0) return
  for (const channel of channels) {
    if (tenantId) {
      await driver.run(
        `UPDATE notivora_deliveries
         SET status = 'cancelled'
         WHERE status = 'queued' AND channel = ?
           AND notification_id IN (SELECT id FROM notivora_notifications WHERE tenant_id = ?)`,
        [channel, tenantId],
      )
      continue
    }
    const excluded = inheritedTenantIds ?? []
    if (excluded.length === 0) {
      await driver.run(
        `UPDATE notivora_deliveries SET status = 'cancelled' WHERE status = 'queued' AND channel = ?`,
        [channel],
      )
      continue
    }
    const placeholders = excluded.map(() => '?').join(', ')
    await driver.run(
      `UPDATE notivora_deliveries
       SET status = 'cancelled'
       WHERE status = 'queued' AND channel = ?
         AND notification_id IN (
           SELECT id FROM notivora_notifications
           WHERE tenant_id IS NULL OR tenant_id NOT IN (${placeholders})
         )`,
      [channel, ...excluded],
    )
  }
}

export { INSTALL_TENANT }
