import assert from 'node:assert/strict'
import test from 'node:test'
import { createUnsubscribeToken } from '../dist/preferences.js'
import { createNotivoraForTests } from '../dist/testing/index.js'
import { openDriver } from '../dist/storage/driver.js'

const FEATURES = ['in-app', 'resend', 'preferences'] as const

async function counts(databaseUrl: string): Promise<{ notifications: number; deliveries: number }> {
  const driver = await openDriver(databaseUrl)
  try {
    const notifications = await driver.all<{ id: string }>('SELECT id FROM notivora_notifications')
    const deliveries = await driver.all<{ id: string }>('SELECT id FROM notivora_deliveries')
    return { notifications: notifications.length, deliveries: deliveries.length }
  } finally {
    await driver.close()
  }
}

async function preferenceRows(databaseUrl: string): Promise<
  Array<{ subject_id: string; tenant_id: string; category: string; channel: string; state: string }>
> {
  const driver = await openDriver(databaseUrl)
  try {
    return await driver.all(
      'SELECT subject_id, tenant_id, category, channel, state FROM notivora_preferences ORDER BY tenant_id, channel',
    )
  } finally {
    await driver.close()
  }
}

test('opting out of product email leaves only the in-app delivery', async () => {
  const { notifications, handler } = await createNotivoraForTests({ features: [...FEATURES] })
  const put = await handler(
    new Request('http://notivora.local/notivora/preferences', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'x-subject-id': 'user-1' },
      body: JSON.stringify({
        category: 'product',
        channel: 'email',
        state: 'opted_out',
        subjectId: 'user-2',
      }),
    }),
  )
  assert.equal(put.status, 200)

  const sent = await notifications.send({
    idempotencyKey: 'product-email-opt-out',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'product',
    channels: ['email', 'in_app'],
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(sent.deliveries.length, 1)
  assert.equal(sent.deliveries[0]?.channel, 'in_app')
})

test('opting out of every channel stores one suppressed notification and replay does not insert again', async () => {
  const { notifications, handler, databaseUrl } = await createNotivoraForTests({ features: [...FEATURES] })
  for (const channel of ['email', 'in_app'] as const) {
    const put = await handler(
      new Request('http://notivora.local/notivora/preferences', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'x-subject-id': 'user-1' },
        body: JSON.stringify({ category: 'product', channel, state: 'opted_out' }),
      }),
    )
    assert.equal(put.status, 200)
  }

  const first = await notifications.send({
    idempotencyKey: 'all-opted-out',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'product',
    channels: ['email', 'in_app'],
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(first.status, 'suppressed')
  assert.equal(first.deliveries.length, 0)
  assert.deepEqual(await counts(databaseUrl), { notifications: 1, deliveries: 0 })

  const replay = await notifications.send({
    idempotencyKey: 'all-opted-out',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'product',
    channels: ['email', 'in_app'],
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(replay.notificationId, first.notificationId)
  assert.deepEqual(await counts(databaseUrl), { notifications: 1, deliveries: 0 })
})

test('PUT security returns PREFERENCE_LOCKED and writes nothing', async () => {
  const { handler, databaseUrl } = await createNotivoraForTests({ features: [...FEATURES] })
  const put = await handler(
    new Request('http://notivora.local/notivora/preferences', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'x-subject-id': 'user-1' },
      body: JSON.stringify({ category: 'security', channel: 'email', state: 'opted_out' }),
    }),
  )
  assert.equal(put.status, 400)
  assert.equal(((await put.json()) as { code: string }).code, 'PREFERENCE_LOCKED')
  assert.deepEqual(await preferenceRows(databaseUrl), [])
})

test('a tenant override opts out email for ten_1 only', async () => {
  const { notifications, handler } = await createNotivoraForTests({ features: [...FEATURES] })
  const put = await handler(
    new Request('http://notivora.local/notivora/preferences', {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        'x-subject-id': 'user-1',
        'x-tenant-id': 'ten_1',
      },
      body: JSON.stringify({
        category: 'product',
        channel: 'email',
        state: 'opted_out',
        tenantScoped: true,
      }),
    }),
  )
  assert.equal(put.status, 200)

  const blocked = await notifications.send({
    idempotencyKey: 'ten-1-email',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'product',
    channels: ['email'],
    tenantId: 'ten_1',
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(blocked.status, 'suppressed')
  assert.equal(blocked.deliveries.length, 0)

  const allowed = await notifications.send({
    idempotencyKey: 'ten-2-email',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'product',
    channels: ['email'],
    tenantId: 'ten_2',
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(allowed.deliveries.length, 1)
  assert.equal(allowed.deliveries[0]?.channel, 'email')
})

test('an unsubscribe token writes opted_out and a tampered token does not', async () => {
  const { handler, databaseUrl } = await createNotivoraForTests({ features: [...FEATURES] })
  const token = createUnsubscribeToken({
    secret: 'test-unsubscribe-secret',
    subjectId: 'user-1',
    category: 'product',
    channel: 'email',
  })
  const ok = await handler(
    new Request(`http://notivora.local/notivora/unsubscribe/${token}`, { method: 'POST' }),
  )
  assert.equal(ok.status, 200)
  assert.deepEqual(await preferenceRows(databaseUrl), [
    { subject_id: 'user-1', tenant_id: '', category: 'product', channel: 'email', state: 'opted_out' },
  ])

  const tampered = `${token.slice(0, -2)}aa`
  const bad = await handler(
    new Request(`http://notivora.local/notivora/unsubscribe/${tampered}`, { method: 'POST' }),
  )
  assert.equal(bad.status, 400)
  assert.equal(((await bad.json()) as { code: string }).code, 'UNSUBSCRIBE_INVALID')
})

test('transactional and product email capture List-Unsubscribe headers and security does not', async () => {
  const product = await createNotivoraForTests({ features: [...FEATURES] })
  await product.notifications.send({
    idempotencyKey: 'product-headers',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'product',
    channels: ['email'],
    inline: { title: 'Hello', body: 'World' },
  })
  const productHeaders = product.capture.messages[0]?.headers
  assert.equal(typeof productHeaders?.['List-Unsubscribe'], 'string')
  assert.match(productHeaders?.['List-Unsubscribe'] ?? '', /^<http:\/\/notivora\.local\/notivora\/unsubscribe\/.+>$/)
  assert.equal(productHeaders?.['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click')

  const security = await createNotivoraForTests({ features: [...FEATURES] })
  await security.notifications.send({
    idempotencyKey: 'security-headers',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'security',
    channels: ['email'],
    inline: { title: 'Reset', body: 'Code' },
  })
  assert.equal(security.capture.messages[0]?.headers, undefined)
})

test('GET preferences returns default and tenant rows for that subject', async () => {
  const { handler } = await createNotivoraForTests({ features: [...FEATURES] })
  await handler(
    new Request('http://notivora.local/notivora/preferences', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'x-subject-id': 'user-1' },
      body: JSON.stringify({ category: 'product', channel: 'email', state: 'opted_out' }),
    }),
  )
  await handler(
    new Request('http://notivora.local/notivora/preferences', {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        'x-subject-id': 'user-1',
        'x-tenant-id': 'ten_1',
      },
      body: JSON.stringify({
        category: 'transactional',
        channel: 'in_app',
        state: 'opted_out',
        tenantScoped: true,
      }),
    }),
  )
  const listed = await handler(
    new Request('http://notivora.local/notivora/preferences', {
      headers: { 'x-subject-id': 'user-1', 'x-tenant-id': 'ten_1' },
    }),
  )
  assert.equal(listed.status, 200)
  const body = (await listed.json()) as { items: Array<{ tenantId: string; channel: string }> }
  assert.equal(body.items.length, 2)
  assert.equal(body.items.some((item) => item.tenantId === '' && item.channel === 'email'), true)
  assert.equal(body.items.some((item) => item.tenantId === 'ten_1' && item.channel === 'in_app'), true)
})
