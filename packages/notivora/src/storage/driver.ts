import { DatabaseSync } from 'node:sqlite'
import { peerMissing, StorageError } from './errors.js'
import {
  bindParams,
  normalizeRow,
  splitStatements,
  toPg,
  type SchemaDialect,
} from './sql.js'

export type SqliteImplementation = 'better-sqlite3' | 'node:sqlite'

export interface SqlDriver {
  dialect: SchemaDialect
  sqliteImplementation?: SqliteImplementation
  exec(sql: string): Promise<void>
  get<T>(sql: string, params?: unknown[]): Promise<T | undefined>
  all<T>(sql: string, params?: unknown[]): Promise<T[]>
  run(sql: string, params?: unknown[]): Promise<{ changes: number }>
  close(): Promise<void>
}

export function sqlitePath(databaseUrl: string): string {
  if (databaseUrl === ':memory:' || databaseUrl === 'sqlite::memory:' || databaseUrl === 'sqlite://:memory:') {
    return ':memory:'
  }
  if (databaseUrl.startsWith('sqlite://')) return databaseUrl.slice('sqlite://'.length)
  if (databaseUrl.startsWith('sqlite:')) return databaseUrl.slice('sqlite:'.length)
  return databaseUrl
}

export function isMysqlUrl(databaseUrl: string): boolean {
  return databaseUrl.startsWith('mysql:') || databaseUrl.startsWith('mariadb:')
}

export function isPostgresUrl(databaseUrl: string): boolean {
  return databaseUrl.startsWith('postgres:') || databaseUrl.startsWith('postgresql:')
}

export function isSqliteUrl(databaseUrl: string): boolean {
  if (isPostgresUrl(databaseUrl) || isMysqlUrl(databaseUrl)) return false
  return (
    databaseUrl === ':memory:' ||
    databaseUrl.startsWith('sqlite:') ||
    databaseUrl.startsWith('file:') ||
    databaseUrl.endsWith('.sqlite')
  )
}

export function mysqlConnectionUrl(databaseUrl: string): string {
  return databaseUrl.replace(/^mariadb:/i, 'mysql:')
}

export function assertSupportedDatabaseUrl(databaseUrl: string): void {
  if (!isSqliteUrl(databaseUrl) && !isPostgresUrl(databaseUrl) && !isMysqlUrl(databaseUrl)) {
    throw new StorageError(
      'UNSUPPORTED_DATABASE',
      'Use a sqlite:, postgres:, postgresql:, mysql:, or mariadb: database URL.',
    )
  }
}

interface SyncStatement {
  get(...params: Array<string | number | bigint | null | Uint8Array>): unknown
  all(...params: Array<string | number | bigint | null | Uint8Array>): unknown[]
  run(...params: Array<string | number | bigint | null | Uint8Array>): { changes?: number | bigint }
}

interface SyncDatabase {
  exec(sql: string): unknown
  prepare(sql: string): SyncStatement
  close(): void
}

class SqliteDriver implements SqlDriver {
  dialect = 'sqlite' as const
  readonly sqliteImplementation: SqliteImplementation
  private readonly db: SyncDatabase

  constructor(db: SyncDatabase, implementation: SqliteImplementation, file: boolean) {
    this.db = db
    this.sqliteImplementation = implementation
    db.exec('PRAGMA foreign_keys = ON')
    if (file) db.exec('PRAGMA journal_mode = WAL')
  }

  async exec(sql: string): Promise<void> {
    this.db.exec(sql)
  }

  async get<T>(sql: string, params: unknown[] = []): Promise<T | undefined> {
    return normalizeRow<T>(this.db.prepare(sql).get(...bindParams(params)))
  }

  async all<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.db.prepare(sql).all(...bindParams(params)).map((row) => normalizeRow<T>(row) as T)
  }

  async run(sql: string, params: unknown[] = []): Promise<{ changes: number }> {
    const result = this.db.prepare(sql).run(...bindParams(params))
    return { changes: Number(result.changes ?? 0) }
  }

  async close(): Promise<void> {
    this.db.close()
  }
}

class PostgresDriver implements SqlDriver {
  dialect = 'postgres' as const
  private readonly pool: {
    query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[]; rowCount: number | null }>
    end: () => Promise<void>
  }

  constructor(pool: PostgresDriver['pool']) {
    this.pool = pool
  }

  private query(sql: string, params: unknown[] = []) {
    return this.pool.query(toPg(sql), bindParams(params))
  }

  async exec(sql: string): Promise<void> {
    for (const statement of splitStatements(sql)) await this.query(statement)
  }

  async get<T>(sql: string, params?: unknown[]): Promise<T | undefined> {
    const result = await this.query(sql, params)
    return normalizeRow<T>(result.rows[0])
  }

  async all<T>(sql: string, params?: unknown[]): Promise<T[]> {
    const result = await this.query(sql, params)
    return result.rows.map((row) => normalizeRow<T>(row) as T)
  }

  async run(sql: string, params?: unknown[]): Promise<{ changes: number }> {
    const result = await this.query(sql, params)
    return { changes: result.rowCount ?? 0 }
  }

  async close(): Promise<void> {
    await this.pool.end()
  }
}

type MysqlQueryable = {
  query: (sql: string, params?: unknown[]) => Promise<[unknown, unknown]>
}

class MysqlDriver implements SqlDriver {
  dialect = 'mysql' as const
  private readonly pool: MysqlQueryable & { end: () => Promise<void> }

  constructor(pool: MysqlDriver['pool']) {
    this.pool = pool
  }

  private async queryRows(sql: string, params: unknown[] = []): Promise<unknown[]> {
    const [rows] = await this.pool.query(sql, bindParams(params))
    if (!Array.isArray(rows)) return []
    return rows.map((row) => normalizeRow(row))
  }

  async exec(sql: string): Promise<void> {
    for (const statement of splitStatements(sql)) await this.pool.query(statement)
  }

  async get<T>(sql: string, params: unknown[] = []): Promise<T | undefined> {
    const rows = await this.queryRows(sql, params)
    return rows[0] as T | undefined
  }

  async all<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return (await this.queryRows(sql, params)) as T[]
  }

  async run(sql: string, params: unknown[] = []): Promise<{ changes: number }> {
    const [result] = await this.pool.query(sql, bindParams(params))
    const changes =
      result && typeof result === 'object' && 'affectedRows' in result
        ? Number((result as { affectedRows: number }).affectedRows ?? 0)
        : 0
    return { changes }
  }

  async close(): Promise<void> {
    await this.pool.end()
  }
}

type ModuleLoader = (moduleName: string) => Promise<unknown>

function defaultLoad(moduleName: string): Promise<unknown> {
  const importer = new Function('moduleName', 'return import(moduleName)') as (name: string) => Promise<unknown>
  return importer(moduleName)
}

function moduleExports(loaded: unknown): Record<string, unknown> {
  return loaded !== null && typeof loaded === 'object' ? (loaded as Record<string, unknown>) : {}
}

function exported(record: Record<string, unknown>, name: string): unknown {
  const nested = record.default
  const fromDefault = nested !== null && typeof nested === 'object' ? (nested as Record<string, unknown>)[name] : undefined
  return record[name] ?? fromDefault
}

async function loadOptional(moduleName: string, load: ModuleLoader): Promise<unknown> {
  try {
    return await load(moduleName)
  } catch {
    throw peerMissing(moduleName === 'mysql2/promise' ? 'mysql2' : moduleName)
  }
}

async function openSqlite(databaseUrl: string, implementation: SqliteImplementation, load: ModuleLoader): Promise<SqlDriver> {
  const path = sqlitePath(databaseUrl)
  const file = path !== ':memory:'
  if (implementation === 'better-sqlite3') {
    const loaded = moduleExports(await loadOptional('better-sqlite3', load))
    const Database = (loaded.default ?? loaded) as new (filename: string) => SyncDatabase
    if (typeof Database !== 'function') throw peerMissing('better-sqlite3')
    return new SqliteDriver(new Database(path), implementation, file)
  }
  return new SqliteDriver(new DatabaseSync(path) as unknown as SyncDatabase, implementation, file)
}

export async function openDriver(
  databaseUrl: string,
  options?: { sqlite?: SqliteImplementation; load?: ModuleLoader },
): Promise<SqlDriver> {
  assertSupportedDatabaseUrl(databaseUrl)
  const load = options?.load ?? defaultLoad
  if (isSqliteUrl(databaseUrl)) {
    if (options?.sqlite === 'node:sqlite') return openSqlite(databaseUrl, 'node:sqlite', load)
    try {
      return await openSqlite(databaseUrl, 'better-sqlite3', load)
    } catch (error) {
      if (!(error instanceof StorageError) || error.code !== 'PEER_MISSING') throw error
      return openSqlite(databaseUrl, 'node:sqlite', load)
    }
  }
  if (isPostgresUrl(databaseUrl)) {
    const pg = moduleExports(await loadOptional('pg', load))
    const Pool = exported(pg, 'Pool') as new (config: { connectionString: string }) => PostgresDriver['pool']
    if (typeof Pool !== 'function') throw peerMissing('pg')
    return new PostgresDriver(new Pool({ connectionString: databaseUrl }))
  }
  const mysql = moduleExports(await loadOptional('mysql2/promise', load))
  const createPool = exported(mysql, 'createPool') as (url: string) => MysqlDriver['pool']
  if (typeof createPool !== 'function') throw peerMissing('mysql2')
  return new MysqlDriver(createPool(mysqlConnectionUrl(databaseUrl)))
}
