import { CORE_FEATURE, FEATURES, resolveFeatureSelection, type FeatureId } from '../features/registry.js'
import { type SqlDriver } from './driver.js'
import { MYSQL_KEY_COLUMNS, mysqlVarcharLength, schemaSql, TABLE_SQL } from './schema.js'
import { withDatabaseDriver, withDatabaseRead } from './shared.js'

export interface MigrateOptions {
  databaseUrl: string
  features: string | readonly string[]
}

export interface MigrateStatus {
  migrated: boolean
  features: string[]
  pending: string[]
}

const BASELINE = 1

function nowIso(): string {
  return new Date().toISOString()
}

function tablesFor(features: readonly FeatureId[]): string[] {
  const tables = new Set<string>(CORE_FEATURE.tables)
  for (const id of features) {
    for (const table of FEATURES[id].tables) tables.add(table)
  }
  return [...tables]
}

function catalogScope(driver: SqlDriver): { sql: string; params: string[] } {
  if (driver.dialect === 'postgres') return { sql: 'table_schema = ?', params: ['public'] }
  if (driver.dialect === 'mysql') return { sql: 'table_schema = DATABASE()', params: [] }
  return { sql: '1 = 1', params: [] }
}

async function listMigratedFeatures(driver: SqlDriver): Promise<string[]> {
  const exists = await tableExists(driver, 'notivora_features')
  if (!exists) return []
  const rows = await driver.all<{ feature_id: string }>('SELECT feature_id FROM notivora_features')
  return rows.map((row) => row.feature_id)
}

export async function tableExists(driver: SqlDriver, name: string): Promise<boolean> {
  if (driver.dialect === 'sqlite') {
    const row = await driver.get<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
      [name],
    )
    return Boolean(row)
  }
  const scope = catalogScope(driver)
  const row = await driver.get<{ name: string }>(
    `SELECT table_name AS name FROM information_schema.tables WHERE ${scope.sql} AND table_name = ?`,
    [...scope.params, name],
  )
  return Boolean(row)
}

export async function listNotivoraTables(driver: SqlDriver): Promise<string[]> {
  if (driver.dialect === 'sqlite') {
    const rows = await driver.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'notivora_%' ORDER BY name",
    )
    return rows.map((row) => row.name)
  }
  const scope = catalogScope(driver)
  const rows = await driver.all<{ name: string }>(
    `SELECT table_name AS name FROM information_schema.tables WHERE ${scope.sql} AND table_name LIKE 'notivora_%' ORDER BY table_name`,
    scope.params,
  )
  return rows.map((row) => row.name)
}

async function applyTables(driver: SqlDriver, tables: readonly string[]): Promise<void> {
  for (const table of tables) {
    if (!TABLE_SQL[table]) throw new Error(`No baseline SQL for ${table}.`)
    await driver.exec(schemaSql(table, driver.dialect))
  }
}

async function columnExists(driver: SqlDriver, table: string, column: string): Promise<boolean> {
  if (driver.dialect === 'sqlite') {
    const rows = await driver.all<{ name: string }>(`PRAGMA table_info(${table})`)
    return rows.some((row) => row.name === column)
  }
  const scope = catalogScope(driver)
  const row = await driver.get<{ name: string }>(
    `SELECT column_name AS name FROM information_schema.columns WHERE ${scope.sql} AND table_name = ? AND column_name = ?`,
    [...scope.params, table, column],
  )
  return Boolean(row)
}

async function indexExists(driver: SqlDriver, table: string, name: string): Promise<boolean> {
  if (driver.dialect === 'sqlite') {
    const row = await driver.get<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?",
      [name],
    )
    return Boolean(row)
  }
  if (driver.dialect === 'postgres') {
    const row = await driver.get<{ name: string }>(
      "SELECT indexname AS name FROM pg_indexes WHERE schemaname = 'public' AND indexname = ?",
      [name],
    )
    return Boolean(row)
  }
  const row = await driver.get<{ name: string }>(
    'SELECT index_name AS name FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ?',
    [table, name],
  )
  return Boolean(row)
}

function isMysqlTextType(dataType: string): boolean {
  return dataType === 'text' || dataType === 'tinytext' || dataType === 'mediumtext' || dataType === 'longtext'
}

async function rewriteMysqlTextKeys(driver: SqlDriver): Promise<void> {
  if (driver.dialect !== 'mysql') return
  await driver.exec('SET FOREIGN_KEY_CHECKS = 0')
  try {
    for (const table of Object.keys(TABLE_SQL)) {
      if (!(await tableExists(driver, table))) continue
      for (const column of MYSQL_KEY_COLUMNS[table] ?? []) {
        const info = await driver.get<Record<string, string>>(
          `SELECT data_type AS data_type, is_nullable AS is_nullable
           FROM information_schema.columns
           WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?`,
          [table, column],
        )
        const dataType = String(info?.data_type ?? info?.DATA_TYPE ?? '')
        const isNullable = String(info?.is_nullable ?? info?.IS_NULLABLE ?? '')
        if (!info || !isMysqlTextType(dataType.toLowerCase())) continue
        const nullable = isNullable.toUpperCase() === 'YES' ? 'NULL' : 'NOT NULL'
        await driver.exec(
          `ALTER TABLE ${table} MODIFY COLUMN ${column} VARCHAR(${mysqlVarcharLength(column)}) ${nullable}`,
        )
      }
    }
  } finally {
    await driver.exec('SET FOREIGN_KEY_CHECKS = 1')
  }
}

async function applyDeliveryDispatchSchema(driver: SqlDriver): Promise<void> {
  if (!(await tableExists(driver, 'notivora_deliveries'))) return
  if (!(await columnExists(driver, 'notivora_deliveries', 'claimed_at'))) {
    const claimedAtType = driver.dialect === 'mysql' ? 'VARCHAR(191)' : 'TEXT'
    await driver.exec(`ALTER TABLE notivora_deliveries ADD COLUMN claimed_at ${claimedAtType}`)
  }
  if (!(await columnExists(driver, 'notivora_deliveries', 'accepted_at'))) {
    const acceptedAtType = driver.dialect === 'mysql' ? 'VARCHAR(191)' : 'TEXT'
    await driver.exec(`ALTER TABLE notivora_deliveries ADD COLUMN accepted_at ${acceptedAtType}`)
  }
  if (driver.dialect === 'mysql') {
    if (!(await indexExists(driver, 'notivora_deliveries', 'notivora_deliveries_due'))) {
      await driver.exec(
        'CREATE INDEX notivora_deliveries_due ON notivora_deliveries (status, next_attempt_at, id)',
      )
    }
    if (!(await indexExists(driver, 'notivora_deliveries', 'notivora_deliveries_sending'))) {
      await driver.exec('CREATE INDEX notivora_deliveries_sending ON notivora_deliveries (status, claimed_at)')
    }
    return
  }
  await driver.exec(
    'CREATE INDEX IF NOT EXISTS notivora_deliveries_due ON notivora_deliveries (status, next_attempt_at, id)',
  )
  await driver.exec(
    'CREATE INDEX IF NOT EXISTS notivora_deliveries_sending ON notivora_deliveries (status, claimed_at)',
  )
}

async function recordFeature(driver: SqlDriver, featureId: string): Promise<void> {
  const existing = await driver.get<{ feature_id: string }>(
    'SELECT feature_id FROM notivora_features WHERE feature_id = ?',
    [featureId],
  )
  if (existing) return
  const appliedAt = nowIso()
  await driver.run('INSERT INTO notivora_features (feature_id, baseline, migrated_at) VALUES (?, ?, ?)', [
    featureId,
    BASELINE,
    appliedAt,
  ])
  await driver.run('INSERT INTO notivora_schema_migrations (id, applied_at) VALUES (?, ?)', [
    `${featureId}:${BASELINE}`,
    appliedAt,
  ])
}

async function applySchema(driver: SqlDriver, selected: readonly FeatureId[]): Promise<void> {
  await applyTables(driver, tablesFor(selected))
  await rewriteMysqlTextKeys(driver)
  await applyDeliveryDispatchSchema(driver)
  await recordFeature(driver, 'core')
  for (const id of selected) await recordFeature(driver, id)
}

export async function migrateResolved(databaseUrl: string, selected: readonly FeatureId[]): Promise<void> {
  await withDatabaseDriver(databaseUrl, async (driver) => {
    await applySchema(driver, selected)
  })
}

export async function migrate(options: MigrateOptions): Promise<MigrateStatus> {
  const selected = resolveFeatureSelection(options.features)
  return withDatabaseDriver(options.databaseUrl, async (driver) => {
    await applySchema(driver, selected)
    return migrateStatusOn(driver, selected)
  })
}

async function migrateStatusOn(driver: SqlDriver, selected: readonly FeatureId[]): Promise<MigrateStatus> {
  const migratedIds = await listMigratedFeatures(driver)
  const expected = ['core', ...selected]
  const pending = expected.filter((id) => !migratedIds.includes(id))
  return {
    migrated: pending.length === 0,
    features: expected.filter((id) => migratedIds.includes(id)),
    pending,
  }
}

export async function migrateStatus(options: MigrateOptions): Promise<MigrateStatus> {
  const selected = resolveFeatureSelection(options.features)
  return withDatabaseRead(options.databaseUrl, (driver) => migrateStatusOn(driver, selected))
}
