import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import * as server from '../dist/server/index.js'
import { FeatureSelectionError } from '../dist/features/registry.js'
import { openDriver, sqliteMemoryUrl } from '../dist/storage/driver.js'
import { listNotivoraTables, migrate, migrateStatus } from '../dist/storage/migrate.js'
import { DELIVERY_STATUSES } from '../dist/storage/schema.js'
import * as migrateModule from '../dist/storage/migrate.js'

const CORE_TABLES = [
  'notivora_deliveries',
  'notivora_feature_config',
  'notivora_features',
  'notivora_notifications',
  'notivora_provider_secrets',
  'notivora_schema_migrations',
]

let memorySeq = 0

function sqliteUrl(): string {
  memorySeq += 1
  return sqliteMemoryUrl(`migrate-${memorySeq}-${Date.now()}`)
}

async function tablesAfter(features: string | readonly string[], databaseUrl = sqliteUrl()): Promise<string[]> {
  await migrate({ databaseUrl, features })
  const driver = await openDriver(databaseUrl)
  try {
    return await listNotivoraTables(driver)
  } finally {
    await driver.close()
  }
}

async function columnsOf(databaseUrl: string, table: string): Promise<string[]> {
  const driver = await openDriver(databaseUrl)
  try {
    const rows = await driver.all<{ name: string }>(`PRAGMA table_info(${table})`)
    return rows.map((row) => row.name)
  } finally {
    await driver.close()
  }
}

test('empty selection creates core tables only', async () => {
  assert.deepEqual(await tablesAfter([]), CORE_TABLES)
})

test('inbox creates core tables and does not create preferences', async () => {
  assert.deepEqual(await tablesAfter('inbox'), CORE_TABLES)
})

test('templates adds no table', async () => {
  assert.deepEqual(await tablesAfter('inbox,templates'), CORE_TABLES)
})

test('routing adds no table', async () => {
  assert.deepEqual(await tablesAfter('inbox,routing'), CORE_TABLES)
})

test('audiences adds no table', async () => {
  assert.deepEqual(await tablesAfter('inbox,audiences'), CORE_TABLES)
})

test('inbox,preferences creates notivora_preferences', async () => {
  assert.deepEqual(await tablesAfter('inbox,preferences'), [...CORE_TABLES, 'notivora_preferences'].sort())
})

test('migrate twice does not throw or duplicate feature rows', async () => {
  const databaseUrl = sqliteUrl()
  await migrate({ databaseUrl, features: 'inbox' })
  await migrate({ databaseUrl, features: 'inbox' })
  const driver = await openDriver(databaseUrl)
  try {
    const rows = await driver.all<{ feature_id: string }>('SELECT feature_id FROM notivora_features')
    const ids = rows.map((row) => row.feature_id).sort()
    assert.deepEqual(ids, ['core', 'in-app'])
  } finally {
    await driver.close()
  }
})

test('resend creates suppressions and provider events', async () => {
  assert.deepEqual(await tablesAfter('resend'), [...CORE_TABLES, 'notivora_provider_events', 'notivora_suppressions'].sort())
})

test('smtp-only creates suppressions and does not create provider events', async () => {
  assert.deepEqual(await tablesAfter('smtp'), [...CORE_TABLES, 'notivora_suppressions'].sort())
})

test('adding smtp beside resend is a selection error', () => {
  assert.throws(() => server.resolveFeatureSelection('resend,smtp'), (error: unknown) => {
    assert.equal(error instanceof FeatureSelectionError && error.code === 'PROVIDER_GROUP_CONFLICT', true)
    return true
  })
})

test('telegram creates endpoints, link tokens, and provider events only', async () => {
  assert.deepEqual(
    await tablesAfter('telegram'),
    [...CORE_TABLES, 'notivora_endpoints', 'notivora_link_tokens', 'notivora_provider_events'].sort(),
  )
})

test('discord creates endpoints and provider events and does not create link tokens', async () => {
  assert.deepEqual(
    await tablesAfter('discord'),
    [...CORE_TABLES, 'notivora_endpoints', 'notivora_provider_events'].sort(),
  )
})

test('core notification and delivery columns match the migrate plan', async () => {
  const databaseUrl = sqliteUrl()
  await migrate({ databaseUrl, features: 'inbox' })
  assert.deepEqual(await columnsOf(databaseUrl, 'notivora_notifications'), [
    'id',
    'idempotency_key',
    'category',
    'template_id',
    'data_json',
    'actor_subject_id',
    'tenant_id',
    'created_at',
  ])
  assert.deepEqual(await columnsOf(databaseUrl, 'notivora_deliveries'), [
    'id',
    'notification_id',
    'subject_id',
    'channel',
    'address',
    'status',
    'attempts',
    'next_attempt_at',
    'provider_message_id',
    'last_error_code',
    'read_at',
    'sent_at',
    'created_at',
    'claimed_at',
    'accepted_at',
  ])
  const driver = await openDriver(databaseUrl)
  try {
    const indexes = await driver.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'notivora_deliveries'",
    )
    const names = indexes.map((row) => row.name)
    assert.equal(names.includes('notivora_deliveries_due'), true)
    assert.equal(names.includes('notivora_deliveries_sending'), true)
  } finally {
    await driver.close()
  }
  assert.deepEqual([...DELIVERY_STATUSES], [
    'queued',
    'sending',
    'sent',
    'delivered',
    'bounced',
    'failed',
    'suppressed',
    'cancelled',
  ])
})

test('feature tables have the planned columns', async () => {
  const preferencesUrl = sqliteUrl()
  await migrate({ databaseUrl: preferencesUrl, features: 'inbox,preferences' })
  assert.deepEqual(await columnsOf(preferencesUrl, 'notivora_preferences'), [
    'subject_id',
    'tenant_id',
    'category',
    'channel',
    'state',
    'updated_at',
  ])

  const telegramUrl = sqliteUrl()
  await migrate({ databaseUrl: telegramUrl, features: 'telegram' })
  assert.deepEqual(await columnsOf(telegramUrl, 'notivora_endpoints'), [
    'id',
    'scope',
    'subject_id',
    'tenant_id',
    'channel',
    'address',
    'metadata_json',
    'revoked_at',
    'session_expires_at',
  ])
  assert.deepEqual(await columnsOf(telegramUrl, 'notivora_link_tokens'), [
    'token_hash',
    'subject_id',
    'channel',
    'expires_at',
    'consumed_at',
  ])

  const resendUrl = sqliteUrl()
  await migrate({ databaseUrl: resendUrl, features: 'resend' })
  assert.deepEqual(await columnsOf(resendUrl, 'notivora_suppressions'), ['address', 'kind', 'reason', 'created_at'])
  assert.deepEqual(await columnsOf(resendUrl, 'notivora_provider_events'), ['provider', 'event_id', 'received_at'])

  const interactiveUrl = sqliteUrl()
  await migrate({ databaseUrl: interactiveUrl, features: 'inbox,actions,replies' })
  assert.deepEqual(await columnsOf(interactiveUrl, 'notivora_actions'), [
    'token_hash',
    'notification_id',
    'action_id',
    'subject_id',
    'expires_at',
    'consumed_at',
  ])
  assert.deepEqual(await columnsOf(interactiveUrl, 'notivora_reply_windows'), [
    'id',
    'notification_id',
    'subject_id',
    'channel',
    'address',
    'provider_message_id',
    'reply_token',
    'policy',
    'accept',
    'status',
    'expires_at',
    'session_expires_at',
    'created_at',
  ])
  assert.deepEqual(await columnsOf(interactiveUrl, 'notivora_inbound_messages'), [
    'id',
    'window_id',
    'notification_id',
    'subject_id',
    'channel',
    'correlation',
    'text',
    'media_json',
    'provider',
    'provider_event_id',
    'created_at',
  ])
})

test('no drop API is exported', () => {
  const names = [...Object.keys(server), ...Object.keys(migrateModule)]
  assert.equal(names.some((name) => /drop/i.test(name)), false)
})

test('postgres URL without pg throws PEER_MISSING', async () => {
  await assert.rejects(
    () =>
      openDriver('postgres://127.0.0.1/notivora', {
        load: async () => {
          throw new Error('missing')
        },
      }),
    (error: unknown) => {
      assert.equal((error as { code?: string }).code, 'PEER_MISSING')
      assert.match(String(error), /pg/)
      return true
    },
  )
})

test('mysql URL without mysql2 throws PEER_MISSING', async () => {
  await assert.rejects(
    () =>
      openDriver('mysql://127.0.0.1/notivora', {
        load: async () => {
          throw new Error('missing')
        },
      }),
    (error: unknown) => {
      assert.equal((error as { code?: string }).code, 'PEER_MISSING')
      assert.match(String(error), /mysql2/)
      return true
    },
  )
})

test('migrate status reports the selected set', async () => {
  const databaseUrl = sqliteUrl()
  const before = await migrateStatus({ databaseUrl, features: 'inbox' })
  assert.equal(before.migrated, false)
  assert.deepEqual(before.features, [])
  assert.deepEqual(before.pending, ['core', 'in-app'])
  await migrate({ databaseUrl, features: 'inbox' })
  const after = await migrateStatus({ databaseUrl, features: 'inbox' })
  assert.equal(after.migrated, true)
  assert.deepEqual(after.features, ['core', 'in-app'])
  assert.deepEqual(after.pending, [])
})

test('migrate on an existing database adds claimed_at, accepted_at, and the dispatch indexes', async () => {
  const databaseUrl = sqliteUrl()
  const driver = await openDriver(databaseUrl)
  try {
    await driver.exec(`CREATE TABLE notivora_notifications (
      id TEXT PRIMARY KEY,
      idempotency_key TEXT NOT NULL UNIQUE,
      category TEXT NOT NULL,
      template_id TEXT,
      data_json TEXT NOT NULL,
      actor_subject_id TEXT,
      tenant_id TEXT,
      created_at TEXT NOT NULL
    )`)
    await driver.exec(`CREATE TABLE notivora_deliveries (
      id TEXT PRIMARY KEY,
      notification_id TEXT NOT NULL,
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
      UNIQUE (notification_id, subject_id, channel)
    )`)
  } finally {
    await driver.close()
  }

  await migrate({ databaseUrl, features: 'inbox' })
  assert.equal((await columnsOf(databaseUrl, 'notivora_deliveries')).includes('claimed_at'), true)
  assert.equal((await columnsOf(databaseUrl, 'notivora_deliveries')).includes('accepted_at'), true)

  const after = await openDriver(databaseUrl)
  try {
    const indexes = await after.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'notivora_deliveries'",
    )
    const names = indexes.map((row) => row.name)
    assert.equal(names.includes('notivora_deliveries_due'), true)
    assert.equal(names.includes('notivora_deliveries_sending'), true)
  } finally {
    await after.close()
  }
})

test('file SQLite uses WAL', async () => {
  const databaseUrl = `sqlite:${path.join(mkdtempSync(path.join(tmpdir(), 'notivora-wal-')), 'notivora.sqlite')}`
  await migrate({ databaseUrl, features: 'inbox' })
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ journal_mode: string }>('PRAGMA journal_mode')
    assert.equal(String(row?.journal_mode).toLowerCase(), 'wal')
  } finally {
    await driver.close()
  }
})

test('unique constraints reject duplicate notification, delivery, preference, suppression, and event rows', async () => {
  const inboxUrl = sqliteUrl()
  await migrate({ databaseUrl: inboxUrl, features: 'inbox' })
  const inbox = await openDriver(inboxUrl)
  try {
    await inbox.run(
      `INSERT INTO notivora_notifications (id, idempotency_key, category, data_json, created_at)
       VALUES ('n1', 'same-key', 'system', '{}', '2026-12-19T00:00:00.000Z')`,
    )
    await assert.rejects(() =>
      inbox.run(
        `INSERT INTO notivora_notifications (id, idempotency_key, category, data_json, created_at)
         VALUES ('n2', 'same-key', 'system', '{}', '2026-12-19T00:00:00.000Z')`,
      ),
    )
    await inbox.run(
      `INSERT INTO notivora_deliveries (id, notification_id, subject_id, channel, status, next_attempt_at, created_at)
       VALUES ('d1', 'n1', 'user-1', 'in_app', 'queued', '2026-12-19T00:00:00.000Z', '2026-12-19T00:00:00.000Z')`,
    )
    await assert.rejects(() =>
      inbox.run(
        `INSERT INTO notivora_deliveries (id, notification_id, subject_id, channel, status, next_attempt_at, created_at)
         VALUES ('d2', 'n1', 'user-1', 'in_app', 'queued', '2026-12-19T00:00:00.000Z', '2026-12-19T00:00:00.000Z')`,
      ),
    )
  } finally {
    await inbox.close()
  }

  const preferencesUrl = sqliteUrl()
  await migrate({ databaseUrl: preferencesUrl, features: 'inbox,preferences' })
  const preferences = await openDriver(preferencesUrl)
  try {
    await preferences.run(
      `INSERT INTO notivora_preferences (subject_id, tenant_id, category, channel, state, updated_at)
       VALUES ('user-1', '', 'product', 'in_app', 'opted_out', '2026-12-19T00:00:00.000Z')`,
    )
    await assert.rejects(() =>
      preferences.run(
        `INSERT INTO notivora_preferences (subject_id, tenant_id, category, channel, state, updated_at)
         VALUES ('user-1', '', 'product', 'in_app', 'opted_in', '2026-12-19T00:00:00.000Z')`,
      ),
    )
  } finally {
    await preferences.close()
  }

  const resendUrl = sqliteUrl()
  await migrate({ databaseUrl: resendUrl, features: 'resend' })
  const resend = await openDriver(resendUrl)
  try {
    await resend.run(
      `INSERT INTO notivora_suppressions (address, kind, reason, created_at)
       VALUES ('a@example.com', 'email', 'bounce', '2026-12-19T00:00:00.000Z')`,
    )
    await assert.rejects(() =>
      resend.run(
        `INSERT INTO notivora_suppressions (address, kind, reason, created_at)
         VALUES ('a@example.com', 'email', 'manual', '2026-12-19T00:00:00.000Z')`,
      ),
    )
    await resend.run(
      `INSERT INTO notivora_provider_events (provider, event_id, received_at)
       VALUES ('resend', 'evt-1', '2026-12-19T00:00:00.000Z')`,
    )
    await assert.rejects(() =>
      resend.run(
        `INSERT INTO notivora_provider_events (provider, event_id, received_at)
         VALUES ('resend', 'evt-1', '2026-12-19T00:00:00.000Z')`,
      ),
    )
  } finally {
    await resend.close()
  }
})

test('constructing the client does not create tables', async () => {
  const databaseUrl = sqliteUrl()
  server.createNotivora({ databaseUrl, features: 'inbox' })
  const driver = await openDriver(databaseUrl)
  try {
    assert.deepEqual(await listNotivoraTables(driver), [])
  } finally {
    await driver.close()
  }
})
