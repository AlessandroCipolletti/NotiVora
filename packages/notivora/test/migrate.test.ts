import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import * as server from '../dist/server/index.js'
import { FeatureSelectionError } from '../dist/features/registry.js'
import { openDriver } from '../dist/storage/driver.js'
import { listNotivoraTables, migrate, migrateStatus } from '../dist/storage/migrate.js'

const CORE_TABLES = [
  'notivora_deliveries',
  'notivora_feature_config',
  'notivora_features',
  'notivora_notifications',
  'notivora_provider_secrets',
  'notivora_schema_migrations',
]

function sqliteUrl(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'notivora-migrate-'))
  return `sqlite:${path.join(dir, 'test.sqlite')}`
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

test('empty selection creates core tables only', async () => {
  const tables = await tablesAfter([])
  for (const table of CORE_TABLES) assert.equal(tables.includes(table), true)
  assert.equal(tables.includes('notivora_preferences'), false)
  assert.equal(tables.includes('notivora_suppressions'), false)
})

test('inbox creates core tables and does not create preferences', async () => {
  const tables = await tablesAfter('inbox')
  for (const table of CORE_TABLES) assert.equal(tables.includes(table), true)
  assert.equal(tables.includes('notivora_preferences'), false)
})

test('inbox,preferences creates notivora_preferences', async () => {
  const tables = await tablesAfter('inbox,preferences')
  assert.equal(tables.includes('notivora_preferences'), true)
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
  const tables = await tablesAfter('resend')
  assert.equal(tables.includes('notivora_suppressions'), true)
  assert.equal(tables.includes('notivora_provider_events'), true)
})

test('smtp-only creates suppressions and does not create provider events', async () => {
  const tables = await tablesAfter('smtp')
  assert.equal(tables.includes('notivora_suppressions'), true)
  assert.equal(tables.includes('notivora_provider_events'), false)
})

test('adding smtp beside resend is a selection error', () => {
  assert.throws(() => server.resolveFeatureSelection('resend,smtp'), (error: unknown) => {
    assert.equal(error instanceof FeatureSelectionError && error.code === 'PROVIDER_GROUP_CONFLICT', true)
    return true
  })
})

test('telegram creates endpoints, link tokens, and provider events only', async () => {
  const tables = await tablesAfter('telegram')
  assert.equal(tables.includes('notivora_endpoints'), true)
  assert.equal(tables.includes('notivora_link_tokens'), true)
  assert.equal(tables.includes('notivora_provider_events'), true)
  assert.equal(tables.includes('notivora_preferences'), false)
  assert.equal(tables.includes('notivora_suppressions'), false)
})

test('no drop API is exported', () => {
  const names = Object.keys(server)
  assert.equal(names.some((name) => /drop/i.test(name)), false)
})

test('postgres URL without pg throws PEER_MISSING', async () => {
  const { openDriver } = await import('../dist/storage/driver.js')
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

test('migrate status reports the selected set', async () => {
  const databaseUrl = sqliteUrl()
  const before = await migrateStatus({ databaseUrl, features: 'inbox' })
  assert.equal(before.migrated, false)
  await migrate({ databaseUrl, features: 'inbox' })
  const after = await migrateStatus({ databaseUrl, features: 'inbox' })
  assert.equal(after.migrated, true)
  assert.deepEqual(after.pending, [])
})
