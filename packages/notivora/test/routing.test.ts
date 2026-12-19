import assert from 'node:assert/strict'
import test from 'node:test'
import type { Clock } from '../dist/clock.js'
import { createNotivora, defineTemplates } from '../dist/server/index.js'
import { createNotivoraWithOptions } from '../dist/server/create.js'
import { createNotivoraForTests } from '../dist/testing/index.js'
import { listNotivoraTables, migrate } from '../dist/storage/migrate.js'
import { openDriver, sqliteMemoryUrl } from '../dist/storage/driver.js'

const FEATURES = ['in-app', 'resend', 'routing'] as const

const templates = defineTemplates({
  'invoice-paid': {
    defaultLocale: 'en',
    data: {} as { invoiceId: string },
    channels: {
      email: { subject: 'Invoice {{invoiceId}}', text: 'Paid {{invoiceId}}' },
      inApp: { title: 'Invoice {{invoiceId}}', body: 'Paid {{invoiceId}}' },
    },
  },
  welcome: {
    defaultLocale: 'en',
    data: {} as Record<string, never>,
    channels: {
      email: { subject: 'Welcome', text: 'Hello' },
      inApp: { title: 'Welcome', body: 'Hello' },
    },
  },
})

function createClock(start = '2026-01-01T00:00:00.000Z'): Clock {
  const current = new Date(start)
  return {
    now() {
      return current
    },
  }
}

const CORE_TABLES = [
  'notivora_deliveries',
  'notivora_feature_config',
  'notivora_features',
  'notivora_notifications',
  'notivora_provider_secrets',
  'notivora_schema_migrations',
]

test('fallback with email 500 and in-app available creates only the in-app delivery as sent', async () => {
  const { notifications, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
    fetch: async () => new Response(JSON.stringify({ message: 'unavailable' }), { status: 500 }),
    routing: {
      transactional: { mode: 'fallback', channels: ['email', 'in_app'] },
    },
  })
  const sent = await notifications.send({
    idempotencyKey: 'fallback-500',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(sent.deliveries.length, 1)
  assert.equal(sent.deliveries[0]?.channel, 'in_app')
  assert.equal(sent.deliveries[0]?.status, 'sent')
  assert.equal(sent.status, 'sent')
  const driver = await openDriver(databaseUrl)
  try {
    const rows = await driver.all<{ channel: string; status: string }>(
      'SELECT channel, status FROM notivora_deliveries',
    )
    assert.equal(rows.length, 1)
    assert.equal(rows[0]?.channel, 'in_app')
    assert.equal(rows[0]?.status, 'sent')
  } finally {
    await driver.close()
  }
})

test('fallback stops after the first accepted send and does not create later rows', async () => {
  const { notifications, resend } = await createNotivoraForTests({
    features: [...FEATURES],
    routing: {
      transactional: { mode: 'fallback', channels: ['email', 'in_app'] },
    },
  })
  const sent = await notifications.send({
    idempotencyKey: 'fallback-first-sent',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(sent.deliveries.length, 1)
  assert.equal(sent.deliveries[0]?.channel, 'email')
  assert.equal(sent.deliveries[0]?.status, 'sent')
  assert.equal(resend.requests.length, 1)
})

test('fallback keeps the first retryable delivery queued and does not create later rows', async () => {
  const { notifications, databaseUrl } = await createNotivoraForTests({
    features: ['resend', 'telegram', 'routing'],
    fetch: async () => new Response(JSON.stringify({ message: 'unavailable' }), { status: 500 }),
    routing: {
      transactional: { mode: 'fallback', channels: ['email', 'telegram'] },
    },
  })
  const sent = await notifications.send({
    idempotencyKey: 'fallback-all-retryable',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(sent.deliveries.some((delivery) => delivery.channel === 'email' && delivery.status === 'queued'), true)
  assert.equal(
    sent.deliveries.some(
      (delivery) => delivery.channel === 'telegram' && delivery.status === 'skipped' && delivery.code === 'ADDRESS_MISSING',
    ),
    true,
  )
  assert.equal(sent.status, 'queued')
  const driver = await openDriver(databaseUrl)
  try {
    const rows = await driver.all<{ channel: string }>('SELECT channel FROM notivora_deliveries')
    assert.deepEqual(
      rows.map((row) => row.channel),
      ['email'],
    )
  } finally {
    await driver.close()
  }
})

test('all with both channels healthy creates two deliveries', async () => {
  const { notifications } = await createNotivoraForTests({
    features: [...FEATURES],
    routing: {
      transactional: { mode: 'all', channels: ['email', 'in_app'] },
    },
  })
  const sent = await notifications.send({
    idempotencyKey: 'all-healthy',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(sent.deliveries.length, 2)
  assert.deepEqual(
    sent.deliveries.map((delivery) => delivery.channel).sort(),
    ['email', 'in_app'],
  )
  assert.equal(sent.deliveries.every((delivery) => delivery.status === 'sent'), true)
  assert.equal(sent.status, 'sent')
})

test('explicit channels in_app ignores a policy that lists email', async () => {
  const { notifications, resend } = await createNotivoraForTests({
    features: [...FEATURES],
    routing: {
      transactional: { mode: 'all', channels: ['email', 'in_app'] },
    },
  })
  const sent = await notifications.send({
    idempotencyKey: 'explicit-in-app',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    channels: ['in_app'],
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(sent.deliveries.length, 1)
  assert.equal(sent.deliveries[0]?.channel, 'in_app')
  assert.equal(resend.requests.length, 0)
})

test('template override beats the category policy', async () => {
  const { notifications, resend } = await createNotivoraForTests({
    features: [...FEATURES, 'templates'],
    templates,
    routing: {
      transactional: { mode: 'all', channels: ['email', 'in_app'] },
      byTemplate: {
        'invoice-paid': { mode: 'fallback', channels: ['email'] },
      },
    },
  })
  const sent = await notifications.send({
    idempotencyKey: 'template-override',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    template: 'invoice-paid',
    data: { invoiceId: 'inv_1' },
  })
  assert.equal(sent.deliveries.length, 1)
  assert.equal(sent.deliveries[0]?.channel, 'email')
  assert.equal(sent.deliveries[0]?.status, 'sent')
  assert.equal(resend.requests.length, 1)

  const welcome = await notifications.send({
    idempotencyKey: 'category-policy',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    template: 'welcome',
    data: {},
  })
  assert.equal(welcome.deliveries.length, 2)
})

test('opted-out email in an all policy still creates the in-app delivery', async () => {
  const { notifications, handler } = await createNotivoraForTests({
    features: [...FEATURES, 'preferences'],
    routing: {
      product: { mode: 'all', channels: ['email', 'in_app'] },
    },
  })
  const put = await handler(
    new Request('http://notivora.local/notivora/preferences', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'x-subject-id': 'user-1' },
      body: JSON.stringify({ category: 'product', channel: 'email', state: 'opted_out' }),
    }),
  )
  assert.equal(put.status, 200)
  const sent = await notifications.send({
    idempotencyKey: 'all-opt-out',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'product',
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(sent.deliveries.length, 1)
  assert.equal(sent.deliveries[0]?.channel, 'in_app')
  assert.equal(sent.deliveries[0]?.status, 'sent')
})

test('an empty channels list throws NO_ROUTE', async () => {
  const { notifications } = await createNotivoraForTests({
    features: [...FEATURES],
    routing: {
      transactional: { mode: 'all', channels: ['in_app'] },
    },
  })
  await assert.rejects(
    () =>
      notifications.send({
        idempotencyKey: 'empty-channels',
        to: { subjectId: 'user-1' },
        category: 'transactional',
        channels: [],
        inline: { title: 'Hello' },
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'NO_ROUTE',
  )
})

test('a policy channel whose feature is off is skipped', async () => {
  const { notifications } = await createNotivoraForTests({
    features: [...FEATURES],
    routing: {
      transactional: { mode: 'all', channels: ['web_push', 'in_app'] },
    },
  })
  const sent = await notifications.send({
    idempotencyKey: 'skip-off',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    inline: { title: 'Hello' },
  })
  assert.equal(sent.deliveries.length, 1)
  assert.equal(sent.deliveries[0]?.channel, 'in_app')
})

test('a policy that only lists a disabled channel throws NO_ROUTE', async () => {
  const { notifications } = await createNotivoraForTests({
    features: [...FEATURES],
    routing: {
      transactional: { mode: 'all', channels: ['web_push'] },
    },
  })
  await assert.rejects(
    () =>
      notifications.send({
        idempotencyKey: 'all-off',
        to: { subjectId: 'user-1' },
        category: 'transactional',
        inline: { title: 'Hello' },
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'NO_ROUTE',
  )
})

test('routing without a matching policy throws NO_ROUTE', async () => {
  const { notifications } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  await assert.rejects(
    () =>
      notifications.send({
        idempotencyKey: 'no-policy',
        to: { subjectId: 'user-1' },
        category: 'transactional',
        inline: { title: 'Hello' },
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'NO_ROUTE',
  )
})

test('invalid routing mode throws INVALID_INPUT at create', () => {
  assert.throws(
    () =>
      createNotivora({
        databaseUrl: sqliteMemoryUrl(`routing-invalid-${Date.now()}`),
        features: [...FEATURES],
        routing: {
          transactional: { mode: 'once' as never, channels: ['in_app'] },
        },
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'INVALID_INPUT',
  )
})

test('fallback continues to in-app when email is not configured', async () => {
  const databaseUrl = sqliteMemoryUrl(`routing-unconfigured-${Date.now()}`)
  const notifications = createNotivoraWithOptions({
    databaseUrl,
    features: [...FEATURES],
    resendIncludeEnv: false,
    routing: {
      transactional: { mode: 'fallback', channels: ['email', 'in_app'] },
    },
  })
  await notifications.migrate()
  const sent = await notifications.send({
    idempotencyKey: 'fallback-unconfigured',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(sent.deliveries.length, 1)
  assert.equal(sent.deliveries[0]?.channel, 'in_app')
  assert.equal(sent.deliveries[0]?.status, 'sent')
})

test('all still throws PROVIDER_NOT_CONFIGURED when email is not configured', async () => {
  const databaseUrl = sqliteMemoryUrl(`routing-all-unconfigured-${Date.now()}`)
  const notifications = createNotivoraWithOptions({
    databaseUrl,
    features: [...FEATURES],
    resendIncludeEnv: false,
    routing: {
      transactional: { mode: 'all', channels: ['email', 'in_app'] },
    },
  })
  await notifications.migrate()
  await assert.rejects(
    () =>
      notifications.send({
        idempotencyKey: 'all-unconfigured',
        to: { subjectId: 'user-1', email: 'a@example.com' },
        category: 'transactional',
        inline: { title: 'Hello', body: 'World' },
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'PROVIDER_NOT_CONFIGURED',
  )
})

test('fallback continues to in-app when email is opted out', async () => {
  const { notifications, handler } = await createNotivoraForTests({
    features: [...FEATURES, 'preferences'],
    routing: {
      transactional: { mode: 'fallback', channels: ['email', 'in_app'] },
    },
  })
  const put = await handler(
    new Request('http://notivora.local/notivora/preferences', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'x-subject-id': 'user-1' },
      body: JSON.stringify({ category: 'transactional', channel: 'email', state: 'opted_out' }),
    }),
  )
  assert.equal(put.status, 200)
  const sent = await notifications.send({
    idempotencyKey: 'fallback-opt-out',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(sent.deliveries.length, 1)
  assert.equal(sent.deliveries[0]?.channel, 'in_app')
  assert.equal(sent.deliveries[0]?.status, 'sent')
})

test('fallback continues to in-app after a non-retryable email failure', async () => {
  const { notifications } = await createNotivoraForTests({
    features: [...FEATURES],
    fetch: async () => new Response(JSON.stringify({ message: 'rejected' }), { status: 400 }),
    routing: {
      transactional: { mode: 'fallback', channels: ['email', 'in_app'] },
    },
  })
  const sent = await notifications.send({
    idempotencyKey: 'fallback-400',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(sent.deliveries.some((delivery) => delivery.channel === 'in_app' && delivery.status === 'sent'), true)
})

test('replay of a fallback send returns the original notification', async () => {
  const { notifications, resend } = await createNotivoraForTests({
    features: [...FEATURES],
    routing: {
      transactional: { mode: 'fallback', channels: ['email', 'in_app'] },
    },
  })
  const first = await notifications.send({
    idempotencyKey: 'fallback-replay',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    inline: { title: 'Hello', body: 'World' },
  })
  const replay = await notifications.send({
    idempotencyKey: 'fallback-replay',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(replay.notificationId, first.notificationId)
  assert.equal(replay.deliveries[0]?.id, first.deliveries[0]?.id)
  assert.equal(resend.requests.length, 1)
})

test('an empty channels list throws NO_ROUTE when routing is off', async () => {
  const { notifications } = await createNotivoraForTests({ features: 'inbox' })
  await assert.rejects(
    () =>
      notifications.send({
        idempotencyKey: 'inbox-empty-channels',
        to: { subjectId: 'user-1' },
        category: 'transactional',
        channels: [],
        inline: { title: 'Hello' },
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'NO_ROUTE',
  )
})

test('fallback with a future sendAt creates only the first channel queued', async () => {
  const clock = createClock()
  const { notifications } = await createNotivoraForTests({
    features: [...FEATURES],
    clock,
    routing: {
      transactional: { mode: 'fallback', channels: ['email', 'in_app'] },
    },
  })
  const sent = await notifications.send({
    idempotencyKey: 'fallback-scheduled',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    sendAt: '2026-01-01T01:00:00.000Z',
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(sent.deliveries.length, 1)
  assert.equal(sent.deliveries[0]?.channel, 'email')
  assert.equal(sent.deliveries[0]?.status, 'queued')
})

test('routing adds no table', async () => {
  const databaseUrl = sqliteMemoryUrl(`routing-tables-${Date.now()}`)
  await migrate({ databaseUrl, features: 'inbox,routing' })
  const driver = await openDriver(databaseUrl)
  try {
    assert.deepEqual(await listNotivoraTables(driver), CORE_TABLES)
  } finally {
    await driver.close()
  }
})
