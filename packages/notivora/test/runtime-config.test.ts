import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createNotivoraHandler } from '../dist/http/index.js'
import { createNotivora } from '../dist/server/index.js'
import { openDriver, sqliteMemoryUrl } from '../dist/storage/driver.js'
import { listNotivoraTables } from '../dist/storage/migrate.js'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..')

let memorySeq = 0

function sqliteUrl(): string {
  memorySeq += 1
  return sqliteMemoryUrl(`runtime-${memorySeq}-${Date.now()}`)
}

async function ready(features = 'inbox') {
  const databaseUrl = sqliteUrl()
  const notivora = createNotivora({ databaseUrl, features })
  await notivora.migrate()
  return { databaseUrl, notivora }
}

test('a workspace read uses the install selection', async () => {
  const { notivora } = await ready('inbox')
  const result = await notivora.config.get({ tenantId: 'acme' })
  assert.deepEqual(result.features, ['in-app'])
  assert.equal(result.source, 'env')
})

test('install setFeatures enables replies for every workspace', async () => {
  const { databaseUrl, notivora } = await ready('inbox')
  await notivora.config.setFeatures({
    features: ['in-app', 'replies'],
    actorSubjectId: 'admin-1',
  })
  const acme = await notivora.config.get({ tenantId: 'acme' })
  const other = await notivora.config.get({ tenantId: 'other' })
  assert.equal(acme.features.includes('replies'), true)
  assert.equal(acme.source, 'install')
  assert.equal(other.features.includes('replies'), true)
  const driver = await openDriver(databaseUrl)
  try {
    const tables = await listNotivoraTables(driver)
    assert.equal(tables.includes('notivora_reply_windows'), true)
  } finally {
    await driver.close()
  }
})

test('install set with resend and smtp throws PROVIDER_GROUP_CONFLICT and writes nothing', async () => {
  const { notivora } = await ready('inbox')
  await assert.rejects(
    () =>
      notivora.config.setFeatures({
        features: ['resend', 'smtp'],
        actorSubjectId: 'admin-1',
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'PROVIDER_GROUP_CONFLICT',
  )
  const result = await notivora.config.get({ tenantId: 'acme' })
  assert.equal(result.source, 'env')
  assert.deepEqual(result.features, ['in-app'])
})

test('workspace setFeatures is rejected and writes nothing', async () => {
  const { notivora } = await ready('inbox')
  await assert.rejects(
    () =>
      notivora.config.setFeatures({
        tenantId: 'acme',
        features: ['in-app', 'resend'],
        actorSubjectId: 'admin-1',
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'INVALID_INPUT',
  )
  const acme = await notivora.config.get({ tenantId: 'acme' })
  const globex = await notivora.config.get({ tenantId: 'globex' })
  assert.equal(acme.features.includes('resend'), false)
  assert.equal(globex.features.includes('smtp'), false)
  assert.equal(acme.source, 'env')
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
  assert.equal(((await member.json()) as { code: string }).code, 'FORBIDDEN')

  const other = await handler(
    new Request('http://notivora.local/notivora/config/tenants/globex/features', {
      method: 'PUT',
      headers: { 'x-role': 'tenant', 'content-type': 'application/json' },
      body: JSON.stringify({ features: ['in-app', 'replies'] }),
    }),
  )
  assert.equal(other.status, 404)

  const renamed = await handler(
    new Request('http://notivora.local/notivora/config/tenants/acme/features', {
      method: 'PUT',
      headers: { 'x-role': 'tenant', 'content-type': 'application/json' },
      body: JSON.stringify({ tenantId: 'globex', features: ['in-app', 'replies'] }),
    }),
  )
  assert.equal(renamed.status, 404)

  const install = await notivora.config.get()
  const acme = await notivora.config.get({ tenantId: 'acme' })
  const globex = await notivora.config.get({ tenantId: 'globex' })
  assert.equal(install.source, 'env')
  assert.equal(acme.source, 'env')
  assert.equal(globex.source, 'env')
  assert.deepEqual(install.features, ['in-app'])
})

test('unsupported runtime feature throws UNSUPPORTED_FEATURE and writes nothing', async () => {
  const { notivora } = await ready('inbox')
  await assert.rejects(
    () =>
      notivora.config.setFeatures({
        features: ['in-app', 'marketing'],
        actorSubjectId: 'admin-1',
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'UNSUPPORTED_FEATURE',
  )
  const result = await notivora.config.get()
  assert.equal(result.source, 'env')
})

test('install override is visible on the next read', async () => {
  const { notivora } = await ready('inbox')
  await notivora.config.setFeatures({ features: ['in-app', 'replies'], actorSubjectId: 'admin-1' })
  const result = await notivora.config.get()
  assert.equal(result.source, 'install')
  assert.equal(result.features.includes('replies'), true)
})

test('a workspace read uses the install override', async () => {
  const { notivora } = await ready('inbox')
  await notivora.config.setFeatures({ features: ['in-app', 'replies'], actorSubjectId: 'admin-1' })
  const tenant = await notivora.config.get({ tenantId: 'acme' })
  assert.equal(tenant.source, 'install')
  assert.equal(tenant.features.includes('replies'), true)
})

test('a leftover workspace feature row is ignored', async () => {
  const { databaseUrl, notivora } = await ready('inbox')
  await notivora.config.setFeatures({ features: ['in-app', 'replies'], actorSubjectId: 'admin-1' })
  const driver = await openDriver(databaseUrl)
  try {
    await driver.run(
      'INSERT INTO notivora_feature_config (scope, tenant_id, features, updated_at, updated_by) VALUES (?, ?, ?, ?, ?)',
      ['tenant', 'acme', JSON.stringify(['in-app', 'smtp']), '2026-12-21T00:00:00.000Z', 'admin-1'],
    )
  } finally {
    await driver.close()
  }
  const tenant = await notivora.config.get({ tenantId: 'acme' })
  assert.equal(tenant.source, 'install')
  assert.equal(tenant.features.includes('replies'), true)
  assert.equal(tenant.features.includes('smtp'), false)
})

test('install routing without a channel throws FEATURE_DEPENDENCY_MISSING and writes nothing', async () => {
  const { notivora } = await ready('inbox')
  await assert.rejects(
    () =>
      notivora.config.setFeatures({
        features: ['routing'],
        actorSubjectId: 'admin-1',
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'FEATURE_DEPENDENCY_MISSING',
  )
  const result = await notivora.config.get()
  assert.equal(result.source, 'env')
})

test('disable in-app cancels queued in-app rows and leaves the table', async () => {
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

  await notivora.config.setFeatures({ features: [], actorSubjectId: 'admin-1' })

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

test('authenticated HTTP GET and PUT read and write install config', async () => {
  const { notivora } = await ready('inbox')
  const handler = createNotivoraHandler({
    notivora,
    authenticate: async (request) => {
      const role = request.headers.get('x-role')
      if (role === 'tenant') return { subjectId: 'a1', tenantId: 'acme', configureScope: 'tenant' }
      return { subjectId: 'root', configureScope: 'install' }
    },
  })

  const installGet = await handler(new Request('http://notivora.local/notivora/config'))
  assert.equal(installGet.status, 200)
  assert.deepEqual(((await installGet.json()) as { features: string[]; source: string }).features, ['in-app'])

  const installPut = await handler(
    new Request('http://notivora.local/notivora/config/features', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ features: ['in-app', 'replies'] }),
    }),
  )
  assert.equal(installPut.status, 200)
  const installBody = (await installPut.json()) as { features: string[]; source: string }
  assert.equal(installBody.source, 'install')
  assert.equal(installBody.features.includes('replies'), true)

  const tenantPut = await handler(
    new Request('http://notivora.local/notivora/config/tenants/acme/features', {
      method: 'PUT',
      headers: { 'x-role': 'tenant', 'content-type': 'application/json' },
      body: JSON.stringify({ features: ['in-app', 'actions'] }),
    }),
  )
  assert.equal(tenantPut.status, 404)
  const tenantGet = await handler(
    new Request('http://notivora.local/notivora/config/tenants/acme', { headers: { 'x-role': 'tenant' } }),
  )
  assert.equal(tenantGet.status, 200)
  const tenantBody = (await tenantGet.json()) as { features: string[]; source: string }
  assert.equal(tenantBody.source, 'install')
  assert.equal(tenantBody.features.includes('replies'), true)
  assert.equal(tenantBody.features.includes('actions'), false)
})

test('a tenant admin cannot change install features over HTTP', async () => {
  const { notivora } = await ready('inbox')
  const handler = createNotivoraHandler({
    notivora,
    authenticate: async (request) => {
      const role = request.headers.get('x-role')
      if (role === 'tenant') return { subjectId: 'a1', tenantId: 'acme', configureScope: 'tenant' }
      return { subjectId: 'root', configureScope: 'install' }
    },
  })

  const tenantDenied = await handler(
    new Request('http://notivora.local/notivora/config/features', {
      method: 'PUT',
      headers: { 'x-role': 'tenant', 'content-type': 'application/json' },
      body: JSON.stringify({ features: ['in-app'] }),
    }),
  )
  assert.equal(tenantDenied.status, 403)
})

test('personal install send needs no tenant id', async () => {
  const { notivora } = await ready('inbox')
  const sent = await notivora.send({
    idempotencyKey: 'personal-admin',
    to: { subjectId: 'admin-1' },
    category: 'security',
    channels: ['in_app'],
    inline: { title: 'Login', body: 'New sign-in' },
  })
  assert.equal(sent.deliveries[0]?.status, 'sent')
  const inbox = await notivora.inbox.list({ subjectId: 'admin-1' })
  assert.equal(inbox.items.length, 1)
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
    for (const key of feature.secretKeys) {
      assert.equal(doc.includes(key), true)
    }
    if (feature.secretKeys.length > 0) {
      assert.deepEqual(
        [...feature.secretKeys],
        [...feature.env].filter((key) => key !== 'NOTIVORA_PUBLIC_BASE_URL'),
      )
    }
    if (feature.webhookPath) assert.equal(doc.includes(feature.webhookPath), true)
    if (feature.tenantWebhookPath) assert.equal(doc.includes(feature.tenantWebhookPath), true)
  }
  assert.match(doc, /install secret, then the environment/)
  assert.match(doc, /configured: true/)
  assert.match(doc, /NOTIVORA_CONFIG_SECRET/)
  assert.match(doc, /CONFIG_SECRET_MISSING/)
})
