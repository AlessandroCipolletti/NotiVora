import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createNotivoraHandler } from '../dist/http/index.js'
import { createNotivora } from '../dist/server/index.js'
import { openDriver } from '../dist/storage/driver.js'
import { listNotivoraTables } from '../dist/storage/migrate.js'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..')

function sqliteUrl(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'notivora-runtime-'))
  return `sqlite:${path.join(dir, 'test.sqlite')}`
}

async function ready(features = 'inbox') {
  const databaseUrl = sqliteUrl()
  const notivora = createNotivora({ databaseUrl, features })
  await notivora.migrate()
  return { databaseUrl, notivora }
}

test('no tenant row: features equal the environment selection', async () => {
  const { notivora } = await ready('inbox')
  const result = await notivora.config.get({ tenantId: 'acme' })
  assert.deepEqual(result.features, ['in-app'])
  assert.equal(result.source, 'env')
})

test('tenant enables replies while install default is inbox', async () => {
  const { databaseUrl, notivora } = await ready('inbox')
  await notivora.config.setFeatures({
    tenantId: 'acme',
    features: ['in-app', 'replies'],
    actorSubjectId: 'admin-1',
  })
  const acme = await notivora.config.get({ tenantId: 'acme' })
  const other = await notivora.config.get({ tenantId: 'other' })
  assert.equal(acme.features.includes('replies'), true)
  assert.equal(acme.source, 'tenant')
  assert.equal(other.features.includes('replies'), false)
  const driver = await openDriver(databaseUrl)
  try {
    const tables = await listNotivoraTables(driver)
    assert.equal(tables.includes('notivora_reply_windows'), true)
  } finally {
    await driver.close()
  }
})

test('tenant set with resend and smtp throws PROVIDER_GROUP_CONFLICT and writes nothing', async () => {
  const { notivora } = await ready('inbox')
  await assert.rejects(
    () =>
      notivora.config.setFeatures({
        tenantId: 'acme',
        features: ['resend', 'smtp'],
        actorSubjectId: 'admin-1',
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'PROVIDER_GROUP_CONFLICT',
  )
  const result = await notivora.config.get({ tenantId: 'acme' })
  assert.equal(result.source, 'env')
  assert.deepEqual(result.features, ['in-app'])
})

test('two tenants store different email providers', async () => {
  const { notivora } = await ready('inbox')
  await notivora.config.setFeatures({
    tenantId: 'acme',
    features: ['in-app', 'resend'],
    actorSubjectId: 'admin-1',
  })
  await notivora.config.setFeatures({
    tenantId: 'globex',
    features: ['in-app', 'smtp'],
    actorSubjectId: 'admin-1',
  })
  const acme = await notivora.config.get({ tenantId: 'acme' })
  const globex = await notivora.config.get({ tenantId: 'globex' })
  assert.equal(acme.features.includes('resend'), true)
  assert.equal(globex.features.includes('smtp'), true)
})

test('member receives 403, missing auth receives 401, tenant admin cannot change another tenant', async () => {
  const { notivora } = await ready('inbox')
  const handler = createNotivoraHandler({
    notivora,
    authenticate: async (request) => {
      const role = request.headers.get('x-role')
      if (role === 'none') return null
      if (role === 'member') return { subjectId: 'm1', tenantId: 'acme', role: 'member' }
      if (role === 'tenant') return { subjectId: 'a1', tenantId: 'acme', configureScope: 'tenant' }
      return { subjectId: 'root', configureScope: 'install' }
    },
  })

  const missing = await handler(new Request('http://notivora.local/notivora/config', { headers: { 'x-role': 'none' } }))
  assert.equal(missing.status, 401)
  assert.equal(((await missing.json()) as { code: string }).code, 'UNAUTHENTICATED')

  const member = await handler(
    new Request('http://notivora.local/notivora/config/features', {
      method: 'PUT',
      headers: { 'x-role': 'member', 'content-type': 'application/json' },
      body: JSON.stringify({ features: 'inbox' }),
    }),
  )
  assert.equal(member.status, 403)

  const other = await handler(
    new Request('http://notivora.local/notivora/config/tenants/globex/features', {
      method: 'PUT',
      headers: { 'x-role': 'tenant', 'content-type': 'application/json' },
      body: JSON.stringify({ features: ['in-app', 'replies'] }),
    }),
  )
  assert.equal(other.status, 403)

  const renamed = await handler(
    new Request('http://notivora.local/notivora/config/tenants/acme/features', {
      method: 'PUT',
      headers: { 'x-role': 'tenant', 'content-type': 'application/json' },
      body: JSON.stringify({ tenantId: 'globex', features: ['in-app', 'replies'] }),
    }),
  )
  assert.equal(renamed.status, 403)
})

test('unsupported runtime feature throws UNSUPPORTED_FEATURE and writes nothing', async () => {
  const { notivora } = await ready('inbox')
  await assert.rejects(
    () =>
      notivora.config.setFeatures({
        tenantId: 'acme',
        features: ['in-app', 'marketing'],
        actorSubjectId: 'admin-1',
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'UNSUPPORTED_FEATURE',
  )
  const result = await notivora.config.get({ tenantId: 'acme' })
  assert.equal(result.source, 'env')
})

test('install override is visible on the next read', async () => {
  const { notivora } = await ready('inbox')
  await notivora.config.setFeatures({ features: ['in-app', 'replies'], actorSubjectId: 'admin-1' })
  const result = await notivora.config.get()
  assert.equal(result.source, 'install')
  assert.equal(result.features.includes('replies'), true)
})

test('disable in-app for one tenant cancels that tenant queued in-app row and leaves the table', async () => {
  const { databaseUrl, notivora } = await ready('inbox')
  const driver = await openDriver(databaseUrl)
  try {
    await driver.run(
      `INSERT INTO notivora_notifications (id, idempotency_key, category, data_json, tenant_id, created_at)
       VALUES ('n1', 'k1', 'system', '{}', 'acme', '2026-12-19T00:00:00.000Z')`,
    )
    await driver.run(
      `INSERT INTO notivora_deliveries (id, notification_id, subject_id, channel, status, next_attempt_at, created_at)
       VALUES ('d1', 'n1', 'user-1', 'in_app', 'queued', '2026-12-19T00:00:00.000Z', '2026-12-19T00:00:00.000Z')`,
    )
    await driver.run(
      `INSERT INTO notivora_notifications (id, idempotency_key, category, data_json, tenant_id, created_at)
       VALUES ('n2', 'k2', 'system', '{}', 'acme', '2026-12-19T00:00:00.000Z')`,
    )
    await driver.run(
      `INSERT INTO notivora_deliveries (id, notification_id, subject_id, channel, status, next_attempt_at, created_at)
       VALUES ('d2', 'n2', 'user-1', 'in_app', 'sent', '2026-12-19T00:00:00.000Z', '2026-12-19T00:00:00.000Z')`,
    )
  } finally {
    await driver.close()
  }

  await notivora.config.setFeatures({ tenantId: 'acme', features: [], actorSubjectId: 'admin-1' })

  const after = await openDriver(databaseUrl)
  try {
    const queued = await after.get<{ status: string }>('SELECT status FROM notivora_deliveries WHERE id = ?', ['d1'])
    const sent = await after.get<{ status: string }>('SELECT status FROM notivora_deliveries WHERE id = ?', ['d2'])
    assert.equal(queued?.status, 'cancelled')
    assert.equal(sent?.status, 'sent')
    const tables = await listNotivoraTables(after)
    assert.equal(tables.includes('notivora_deliveries'), true)
  } finally {
    await after.close()
  }
})

test('runtime-config doc and features list JSON agree', async () => {
  const doc = readFileSync(path.join(root, 'docs/agents/runtime-config.md'), 'utf8')
  const { featureListReport } = await import('../dist/features/list.js')
  const report = featureListReport('inbox')
  assert.match(doc, /does not ship the admin page/)
  assert.match(doc, /configureScope/)
  for (const feature of report.features) {
    assert.equal(feature.runtimeConfigurable, true)
    for (const route of feature.configRoutes) {
      assert.equal(doc.includes(route), true)
    }
  }
})
