import type { SchemaDialect } from './sql.js'

export const TABLE_SQL: Record<string, string> = {
  notivora_schema_migrations: `CREATE TABLE IF NOT EXISTS notivora_schema_migrations (
    id TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL
  )`,
  notivora_features: `CREATE TABLE IF NOT EXISTS notivora_features (
    feature_id TEXT PRIMARY KEY,
    baseline INTEGER NOT NULL,
    migrated_at TEXT NOT NULL
  )`,
  notivora_feature_config: `CREATE TABLE IF NOT EXISTS notivora_feature_config (
    scope TEXT NOT NULL,
    tenant_id TEXT NOT NULL,
    features TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by TEXT,
    PRIMARY KEY (scope, tenant_id)
  )`,
  notivora_provider_secrets: `CREATE TABLE IF NOT EXISTS notivora_provider_secrets (
    scope TEXT NOT NULL,
    tenant_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    ciphertext TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (scope, tenant_id, provider)
  )`,
  notivora_notifications: `CREATE TABLE IF NOT EXISTS notivora_notifications (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    category TEXT NOT NULL,
    template_id TEXT,
    data_json TEXT NOT NULL,
    actor_subject_id TEXT,
    tenant_id TEXT,
    created_at TEXT NOT NULL
  )`,
  notivora_deliveries: `CREATE TABLE IF NOT EXISTS notivora_deliveries (
    id TEXT PRIMARY KEY,
    notification_id TEXT NOT NULL REFERENCES notivora_notifications(id),
    subject_id TEXT NOT NULL,
    channel TEXT NOT NULL,
    address TEXT,
    status TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TEXT NOT NULL,
    provider_message_id TEXT,
    last_error_code TEXT,
    read_at TEXT,
    sent_at TEXT,
    created_at TEXT NOT NULL,
    claimed_at TEXT,
    accepted_at TEXT,
    UNIQUE (notification_id, subject_id, channel)
  )`,
  notivora_preferences: `CREATE TABLE IF NOT EXISTS notivora_preferences (
    subject_id TEXT NOT NULL,
    tenant_id TEXT NOT NULL,
    category TEXT NOT NULL,
    channel TEXT NOT NULL,
    state TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (subject_id, tenant_id, category, channel)
  )`,
  notivora_suppressions: `CREATE TABLE IF NOT EXISTS notivora_suppressions (
    address TEXT NOT NULL,
    kind TEXT NOT NULL,
    reason TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (kind, address)
  )`,
  notivora_provider_events: `CREATE TABLE IF NOT EXISTS notivora_provider_events (
    provider TEXT NOT NULL,
    event_id TEXT NOT NULL,
    received_at TEXT NOT NULL,
    UNIQUE (provider, event_id)
  )`,
  notivora_endpoints: `CREATE TABLE IF NOT EXISTS notivora_endpoints (
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL,
    subject_id TEXT,
    tenant_id TEXT,
    channel TEXT NOT NULL,
    address TEXT NOT NULL,
    metadata_json TEXT,
    revoked_at TEXT,
    session_expires_at TEXT
  )`,
  notivora_link_tokens: `CREATE TABLE IF NOT EXISTS notivora_link_tokens (
    token_hash TEXT PRIMARY KEY,
    subject_id TEXT NOT NULL,
    channel TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    consumed_at TEXT
  )`,
  notivora_actions: `CREATE TABLE IF NOT EXISTS notivora_actions (
    token_hash TEXT PRIMARY KEY,
    notification_id TEXT NOT NULL,
    action_id TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    consumed_at TEXT
  )`,
  notivora_reply_windows: `CREATE TABLE IF NOT EXISTS notivora_reply_windows (
    id TEXT PRIMARY KEY,
    notification_id TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    channel TEXT NOT NULL,
    address TEXT,
    provider_message_id TEXT,
    reply_token TEXT,
    policy TEXT NOT NULL,
    accept TEXT NOT NULL,
    status TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    session_expires_at TEXT,
    created_at TEXT NOT NULL
  )`,
  notivora_inbound_messages: `CREATE TABLE IF NOT EXISTS notivora_inbound_messages (
    id TEXT PRIMARY KEY,
    window_id TEXT,
    notification_id TEXT,
    subject_id TEXT NOT NULL,
    channel TEXT NOT NULL,
    correlation TEXT NOT NULL,
    "text" TEXT,
    media_json TEXT,
    provider TEXT,
    provider_event_id TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (provider, provider_event_id)
  )`,
}

export const MYSQL_KEY_COLUMNS: Record<string, readonly string[]> = {
  notivora_schema_migrations: ['id'],
  notivora_features: ['feature_id'],
  notivora_feature_config: ['scope', 'tenant_id'],
  notivora_provider_secrets: ['scope', 'tenant_id', 'provider'],
  notivora_notifications: ['id', 'idempotency_key'],
  notivora_deliveries: [
    'id',
    'notification_id',
    'subject_id',
    'channel',
    'address',
    'status',
    'next_attempt_at',
    'claimed_at',
    'accepted_at',
  ],
  notivora_preferences: ['subject_id', 'tenant_id', 'category', 'channel'],
  notivora_suppressions: ['address', 'kind'],
  notivora_provider_events: ['provider', 'event_id'],
  notivora_endpoints: ['id', 'address'],
  notivora_link_tokens: ['token_hash'],
  notivora_actions: ['token_hash'],
  notivora_reply_windows: ['id', 'address'],
  notivora_inbound_messages: ['id', 'provider', 'provider_event_id'],
}

const MYSQL_VARCHAR_LENGTH: Record<string, number> = {
  idempotency_key: 255,
  address: 320,
}

export function mysqlVarcharLength(column: string): number {
  return MYSQL_VARCHAR_LENGTH[column] ?? 191
}

export function inboundTextColumn(dialect: SchemaDialect): string {
  return dialect === 'mysql' ? '`text`' : '"text"'
}

export function inboundInsertColumns(dialect: SchemaDialect): string {
  return `id, window_id, notification_id, subject_id, channel, correlation, ${inboundTextColumn(dialect)}, media_json, provider, provider_event_id, created_at`
}

export function schemaSql(table: string, dialect: SchemaDialect = 'sqlite'): string {
  const sql = TABLE_SQL[table]
  if (!sql) throw new Error(`No baseline SQL for ${table}.`)
  if (dialect !== 'mysql') return sql
  let output = sql.replace(/"text"/g, '`text`')
  for (const column of MYSQL_KEY_COLUMNS[table] ?? []) {
    const length = mysqlVarcharLength(column)
    output = output.replace(new RegExp(`\\b${column} TEXT\\b`, 'g'), `${column} VARCHAR(${length})`)
  }
  return output
}

export const DELIVERY_STATUSES = [
  'queued',
  'sending',
  'sent',
  'delivered',
  'bounced',
  'failed',
  'suppressed',
  'cancelled',
] as const
