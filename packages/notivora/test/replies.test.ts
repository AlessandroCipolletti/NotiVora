import assert from 'node:assert/strict'
import test from 'node:test'
import type { Clock } from '../dist/clock.js'
import { createNotivora } from '../dist/server/index.js'
import { createNotivoraForTests } from '../dist/testing/index.js'
import { listNotivoraTables, migrate } from '../dist/storage/migrate.js'
import { openDriver, sqliteMemoryUrl } from '../dist/storage/driver.js'

const FEATURES = ['in-app', 'replies'] as const

async function inboxDeliveryId(
  notifications: { inbox: { list(input: { subjectId: string }): Promise<{ items: Array<{ id: string }> }> } },
  subjectId: string,
): Promise<string> {
  const inbox = await notifications.inbox.list({ subjectId })
  const id = inbox.items[0]?.id
  assert.ok(id)
  return id
}

test('selecting replies migrates reply windows and inbound messages', async () => {
  const databaseUrl = sqliteMemoryUrl(`replies-migrate-${Date.now()}`)
  await migrate({ databaseUrl, features: 'replies' })
  const driver = await openDriver(databaseUrl)
  try {
    const tables = await listNotivoraTables(driver)
    assert.equal(tables.includes('notivora_reply_windows'), true)
    assert.equal(tables.includes('notivora_inbound_messages'), true)
  } finally {
    await driver.close()
  }
})

test('policy first calls onReply once and the second post does not', async () => {
  const { notifications, handler, replies, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const sent = await notifications.send({
    idempotencyKey: 'reply-first',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app'],
    inline: { title: 'Question', body: 'Can you confirm?' },
    expectsReply: true,
  })
  const deliveryId = await inboxDeliveryId(notifications, 'user-1')
  const first = await handler(
    new Request(`http://notivora.local/notivora/inbox/${deliveryId}/reply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-subject-id': 'user-1' },
      body: JSON.stringify({ text: 'Yes.' }),
    }),
  )
  assert.equal(first.status, 200)
  assert.equal(replies.calls.length, 1)
  assert.equal(replies.calls[0]?.notificationId, sent.notificationId)
  assert.equal(replies.calls[0]?.subjectId, 'user-1')
  assert.equal(replies.calls[0]?.correlation, 'in_app')
  assert.equal(replies.calls[0]?.text, 'Yes.')

  const second = await handler(
    new Request(`http://notivora.local/notivora/inbox/${deliveryId}/reply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-subject-id': 'user-1' },
      body: JSON.stringify({ text: 'Again.' }),
    }),
  )
  assert.equal(second.status, 409)
  assert.equal(((await second.json()) as { code: string }).code, 'REPLY_WINDOW_EXPIRED')
  assert.equal(replies.calls.length, 1)

  const driver = await openDriver(databaseUrl)
  try {
    const window = await driver.get<{ status: string; policy: string }>(
      'SELECT status, policy FROM notivora_reply_windows WHERE notification_id = ?',
      [sent.notificationId],
    )
    assert.equal(window?.policy, 'first')
    assert.equal(window?.status, 'answered')
    const inbound = await driver.get<{ count: number }>('SELECT COUNT(*) AS count FROM notivora_inbound_messages')
    assert.equal(inbound?.count, 1)
  } finally {
    await driver.close()
  }
})

test('policy until_expiry calls onReply twice and leaves the window open', async () => {
  const { notifications, handler, replies, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const sent = await notifications.send({
    idempotencyKey: 'reply-until',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app'],
    inline: { title: 'Question', body: 'Any update?' },
    expectsReply: { policy: 'until_expiry' },
  })
  const deliveryId = await inboxDeliveryId(notifications, 'user-1')
  for (const text of ['First.', 'Second.']) {
    const response = await handler(
      new Request(`http://notivora.local/notivora/inbox/${deliveryId}/reply`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-subject-id': 'user-1' },
        body: JSON.stringify({ text }),
      }),
    )
    assert.equal(response.status, 200)
  }
  assert.equal(replies.calls.length, 2)
  const driver = await openDriver(databaseUrl)
  try {
    const window = await driver.get<{ status: string; expires_at: string }>(
      'SELECT status, expires_at FROM notivora_reply_windows WHERE notification_id = ?',
      [sent.notificationId],
    )
    assert.equal(window?.status, 'open')
    assert.equal((window?.expires_at ?? '') > new Date().toISOString(), true)
  } finally {
    await driver.close()
  }
})

test('text of 8193 characters is 400 and writes nothing', async () => {
  const { notifications, handler, replies, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  await notifications.send({
    idempotencyKey: 'reply-cap',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app'],
    inline: { title: 'Question', body: 'Write a lot.' },
    expectsReply: true,
  })
  const deliveryId = await inboxDeliveryId(notifications, 'user-1')
  const response = await handler(
    new Request(`http://notivora.local/notivora/inbox/${deliveryId}/reply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-subject-id': 'user-1' },
      body: JSON.stringify({ text: 'x'.repeat(8193) }),
    }),
  )
  assert.equal(response.status, 400)
  assert.equal(replies.calls.length, 0)
  const driver = await openDriver(databaseUrl)
  try {
    const inbound = await driver.get<{ count: number }>('SELECT COUNT(*) AS count FROM notivora_inbound_messages')
    assert.equal(inbound?.count, 0)
    const window = await driver.get<{ status: string }>('SELECT status FROM notivora_reply_windows')
    assert.equal(window?.status, 'open')
  } finally {
    await driver.close()
  }
})

test('another subject delivery id is 404', async () => {
  const { notifications, handler, replies } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  await notifications.send({
    idempotencyKey: 'reply-other',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app'],
    inline: { title: 'Question', body: 'Private.' },
    expectsReply: true,
  })
  const deliveryId = await inboxDeliveryId(notifications, 'user-1')
  const response = await handler(
    new Request(`http://notivora.local/notivora/inbox/${deliveryId}/reply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-subject-id': 'user-2' },
      body: JSON.stringify({ text: 'Nope.' }),
    }),
  )
  assert.equal(response.status, 404)
  assert.equal(replies.calls.length, 0)
})

test('expectsReply on an audience of two throws and inserts no window', async () => {
  const { notifications, databaseUrl } = await createNotivoraForTests({
    features: ['in-app', 'replies', 'audiences'],
  })
  await assert.rejects(
    () =>
      notifications.send({
        idempotencyKey: 'reply-audience',
        audience: { subjectIds: ['user-1', 'user-2'] },
        category: 'transactional',
        channels: ['in_app'],
        inline: { title: 'Question', body: 'Everyone?' },
        expectsReply: true,
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'REPLY_REQUIRES_SINGLE_RECIPIENT',
  )
  const driver = await openDriver(databaseUrl)
  try {
    const windows = await driver.get<{ count: number }>('SELECT COUNT(*) AS count FROM notivora_reply_windows')
    const notificationsCount = await driver.get<{ count: number }>('SELECT COUNT(*) AS count FROM notivora_notifications')
    assert.equal(windows?.count, 0)
    assert.equal(notificationsCount?.count, 0)
  } finally {
    await driver.close()
  }
})

test('expectsReply throws FEATURE_NOT_ENABLED when replies is off', async () => {
  const { notifications } = await createNotivoraForTests({ features: 'inbox' })
  await assert.rejects(
    () =>
      notifications.send({
        idempotencyKey: 'reply-off',
        to: { subjectId: 'user-1' },
        category: 'transactional',
        channels: ['in_app'],
        inline: { title: 'Question', body: 'No replies.' },
        expectsReply: true,
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'FEATURE_NOT_ENABLED',
  )
})

test('inbox plus replies does not warn and replies without an inbound channel does', async () => {
  const inbox = await createNotivoraForTests({ features: [...FEATURES] })
  const inboxReport = await inbox.notifications.doctor()
  assert.equal(inboxReport.ok, true)
  assert.equal(inboxReport.next.includes('INBOUND_CHANNEL_MISSING'), false)

  const missing = createNotivora({
    databaseUrl: sqliteMemoryUrl(`replies-doctor-${Date.now()}`),
    features: ['replies'],
  })
  await missing.migrate()
  const missingReport = await missing.doctor()
  assert.equal(missingReport.ok, false)
  assert.equal(missingReport.next.includes('INBOUND_CHANNEL_MISSING'), true)
})

test('a throwing onReply leaves the inbound row and a second first-policy post does not call again', async () => {
  const { notifications, handler, replies, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
    onReply: async () => {
      throw new Error('host failed')
    },
  })
  await notifications.send({
    idempotencyKey: 'reply-throw',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app'],
    inline: { title: 'Question', body: 'Still store?' },
    expectsReply: true,
  })
  const deliveryId = await inboxDeliveryId(notifications, 'user-1')
  const first = await handler(
    new Request(`http://notivora.local/notivora/inbox/${deliveryId}/reply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-subject-id': 'user-1' },
      body: JSON.stringify({ text: 'Stored.' }),
    }),
  )
  assert.equal(first.status, 400)
  assert.equal(replies.calls.length, 1)
  const driver = await openDriver(databaseUrl)
  try {
    const inbound = await driver.get<{ count: number }>('SELECT COUNT(*) AS count FROM notivora_inbound_messages')
    assert.equal(inbound?.count, 1)
  } finally {
    await driver.close()
  }
  const second = await handler(
    new Request(`http://notivora.local/notivora/inbox/${deliveryId}/reply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-subject-id': 'user-1' },
      body: JSON.stringify({ text: 'Retry.' }),
    }),
  )
  assert.equal(second.status, 409)
  assert.equal(replies.calls.length, 1)
})

test('expectsReply true stores the default window', async () => {
  const { notifications, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const sent = await notifications.send({
    idempotencyKey: 'reply-defaults',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app'],
    inline: { title: 'Question', body: 'Defaults?' },
    expectsReply: true,
  })
  const driver = await openDriver(databaseUrl)
  try {
    const window = await driver.get<{
      policy: string
      accept: string
      status: string
      created_at: string
      expires_at: string
    }>('SELECT policy, accept, status, created_at, expires_at FROM notivora_reply_windows WHERE notification_id = ?', [
      sent.notificationId,
    ])
    assert.equal(window?.policy, 'first')
    assert.deepEqual(JSON.parse(window?.accept ?? '[]'), ['text'])
    assert.equal(window?.status, 'open')
    const ttlMs = Date.parse(window?.expires_at ?? '') - Date.parse(window?.created_at ?? '')
    assert.equal(ttlMs, 7 * 24 * 60 * 60 * 1000)
  } finally {
    await driver.close()
  }
})

test('text of 8192 characters is accepted', async () => {
  const { notifications, handler, replies } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  await notifications.send({
    idempotencyKey: 'reply-max',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app'],
    inline: { title: 'Question', body: 'Write a lot.' },
    expectsReply: true,
  })
  const deliveryId = await inboxDeliveryId(notifications, 'user-1')
  const text = 'x'.repeat(8192)
  const response = await handler(
    new Request(`http://notivora.local/notivora/inbox/${deliveryId}/reply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-subject-id': 'user-1' },
      body: JSON.stringify({ text }),
    }),
  )
  assert.equal(response.status, 200)
  assert.equal(replies.calls[0]?.text, text)
})

test('audio is rejected when the window accepts text only', async () => {
  const { notifications, handler, replies, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  await notifications.send({
    idempotencyKey: 'reply-audio-off',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app'],
    inline: { title: 'Question', body: 'Text only.' },
    expectsReply: true,
  })
  const deliveryId = await inboxDeliveryId(notifications, 'user-1')
  const response = await handler(
    new Request(`http://notivora.local/notivora/inbox/${deliveryId}/reply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-subject-id': 'user-1' },
      body: JSON.stringify({
        audio: { contentType: 'audio/ogg', providerMediaId: 'media-1', byteLength: 12 },
      }),
    }),
  )
  assert.equal(response.status, 400)
  assert.equal(replies.calls.length, 0)
  const driver = await openDriver(databaseUrl)
  try {
    const inbound = await driver.get<{ count: number }>('SELECT COUNT(*) AS count FROM notivora_inbound_messages')
    assert.equal(inbound?.count, 0)
  } finally {
    await driver.close()
  }
})

test('an accepted audio reply stores the pointer and not the bytes', async () => {
  const { notifications, handler, replies, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  await notifications.send({
    idempotencyKey: 'reply-audio-on',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app'],
    inline: { title: 'Question', body: 'Send audio.' },
    expectsReply: { accept: ['text', 'audio'] },
  })
  const deliveryId = await inboxDeliveryId(notifications, 'user-1')
  const audio = { contentType: 'audio/ogg', providerMediaId: 'media-1', byteLength: 12 }
  const response = await handler(
    new Request(`http://notivora.local/notivora/inbox/${deliveryId}/reply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-subject-id': 'user-1' },
      body: JSON.stringify({ audio }),
    }),
  )
  assert.equal(response.status, 200)
  assert.deepEqual(replies.calls[0]?.media, audio)
  assert.equal(replies.calls[0]?.text, null)
  const driver = await openDriver(databaseUrl)
  try {
    const inbound = await driver.get<{ media_json: string | null; text: string | null }>(
      'SELECT media_json, text FROM notivora_inbound_messages',
    )
    assert.equal(inbound?.text, null)
    assert.deepEqual(JSON.parse(inbound?.media_json ?? 'null'), audio)
    assert.equal(JSON.stringify(inbound).includes('AUDIO_BYTES_MARKER'), false)
  } finally {
    await driver.close()
  }
})

test('an expired window returns 409 and is marked expired', async () => {
  let current = new Date('2026-01-01T00:00:00.000Z')
  const clock: Clock = {
    now() {
      return current
    },
  }
  const { notifications, handler, replies, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
    clock,
  })
  await notifications.send({
    idempotencyKey: 'reply-expired',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app'],
    inline: { title: 'Question', body: 'Still open?' },
    expectsReply: { ttlSeconds: 60 },
  })
  const deliveryId = await inboxDeliveryId(notifications, 'user-1')
  current = new Date('2026-01-01T00:02:00.000Z')
  const response = await handler(
    new Request(`http://notivora.local/notivora/inbox/${deliveryId}/reply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-subject-id': 'user-1' },
      body: JSON.stringify({ text: 'Late.' }),
    }),
  )
  assert.equal(response.status, 409)
  assert.equal(((await response.json()) as { code: string }).code, 'REPLY_WINDOW_EXPIRED')
  assert.equal(replies.calls.length, 0)
  const driver = await openDriver(databaseUrl)
  try {
    const window = await driver.get<{ status: string }>('SELECT status FROM notivora_reply_windows')
    assert.equal(window?.status, 'expired')
    const inbound = await driver.get<{ count: number }>('SELECT COUNT(*) AS count FROM notivora_inbound_messages')
    assert.equal(inbound?.count, 0)
  } finally {
    await driver.close()
  }
})

test('another tenant delivery id is 404', async () => {
  const { notifications, handler, replies } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const sent = await notifications.send({
    idempotencyKey: 'reply-tenant',
    tenantId: 'ten_2',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app'],
    inline: { title: 'Question', body: 'Hidden.' },
    expectsReply: true,
  })
  const response = await handler(
    new Request(`http://notivora.local/notivora/inbox/${sent.deliveries[0]?.id}/reply`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-subject-id': 'user-1',
        'x-tenant-id': 'ten_1',
      },
      body: JSON.stringify({ text: 'Nope.' }),
    }),
  )
  assert.equal(response.status, 404)
  assert.equal(replies.calls.length, 0)
})

test('a null tenant delivery id is 404 for a workspace reply', async () => {
  const { notifications, handler, replies } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const sent = await notifications.send({
    idempotencyKey: 'reply-null-tenant',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app'],
    inline: { title: 'Question', body: 'Personal.' },
    expectsReply: true,
  })
  const response = await handler(
    new Request(`http://notivora.local/notivora/inbox/${sent.deliveries[0]?.id}/reply`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-subject-id': 'user-1',
        'x-tenant-id': 'ten_1',
      },
      body: JSON.stringify({ text: 'Nope.' }),
    }),
  )
  assert.equal(response.status, 404)
  assert.equal(replies.calls.length, 0)
})

test('a queued delivery cannot be answered', async () => {
  const current = new Date('2026-01-01T00:00:00.000Z')
  const clock: Clock = {
    now() {
      return current
    },
  }
  const { notifications, handler, replies } = await createNotivoraForTests({
    features: [...FEATURES],
    clock,
  })
  const sent = await notifications.send({
    idempotencyKey: 'reply-queued',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app'],
    inline: { title: 'Question', body: 'Later.' },
    sendAt: '2026-01-01T01:00:00.000Z',
    expectsReply: true,
  })
  const response = await handler(
    new Request(`http://notivora.local/notivora/inbox/${sent.deliveries[0]?.id}/reply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-subject-id': 'user-1' },
      body: JSON.stringify({ text: 'Early.' }),
    }),
  )
  assert.equal(response.status, 404)
  assert.equal(replies.calls.length, 0)
})

test('a cancelled delivery is 404', async () => {
  const { notifications, handler, replies, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const sent = await notifications.send({
    idempotencyKey: 'reply-cancelled',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app'],
    inline: { title: 'Question', body: 'Gone.' },
    expectsReply: true,
  })
  const driver = await openDriver(databaseUrl)
  try {
    await driver.run(`UPDATE notivora_deliveries SET status = 'cancelled' WHERE id = ?`, [sent.deliveries[0]?.id])
  } finally {
    await driver.close()
  }
  const response = await handler(
    new Request(`http://notivora.local/notivora/inbox/${sent.deliveries[0]?.id}/reply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-subject-id': 'user-1' },
      body: JSON.stringify({ text: 'Nope.' }),
    }),
  )
  assert.equal(response.status, 404)
  assert.equal(replies.calls.length, 0)
})

test('reply without authenticate is 401 and replies off is 404', async () => {
  const inbox = await createNotivoraForTests({ features: 'inbox' })
  const missing = await inbox.handler(
    new Request('http://notivora.local/notivora/inbox/any/reply', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'Hi.' }),
    }),
  )
  assert.equal(missing.status, 401)

  const off = await inbox.handler(
    new Request('http://notivora.local/notivora/inbox/any/reply', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-subject-id': 'user-1' },
      body: JSON.stringify({ text: 'Hi.' }),
    }),
  )
  assert.equal(off.status, 404)
})

test('replay does not insert a second window', async () => {
  const { notifications, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const input = {
    idempotencyKey: 'reply-replay',
    to: { subjectId: 'user-1' },
    category: 'transactional' as const,
    channels: ['in_app'] as Array<'in_app'>,
    inline: { title: 'Question', body: 'Once.' },
    expectsReply: true,
  }
  const first = await notifications.send(input)
  const replay = await notifications.send(input)
  assert.equal(replay.notificationId, first.notificationId)
  const driver = await openDriver(databaseUrl)
  try {
    const windows = await driver.get<{ count: number }>('SELECT COUNT(*) AS count FROM notivora_reply_windows')
    assert.equal(windows?.count, 1)
  } finally {
    await driver.close()
  }
})

test('the reply body cannot choose subjectId', async () => {
  const { notifications, handler, replies } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  await notifications.send({
    idempotencyKey: 'reply-body-subject',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app'],
    inline: { title: 'Question', body: 'Who?' },
    expectsReply: true,
  })
  const deliveryId = await inboxDeliveryId(notifications, 'user-1')
  const response = await handler(
    new Request(`http://notivora.local/notivora/inbox/${deliveryId}/reply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-subject-id': 'user-1' },
      body: JSON.stringify({ text: 'Me.', subjectId: 'user-2' }),
    }),
  )
  assert.equal(response.status, 200)
  assert.equal(replies.calls[0]?.subjectId, 'user-1')
})

test('a custom prefix serves the inbox reply route', async () => {
  const { notifications, handler, replies } = await createNotivoraForTests({
    features: [...FEATURES],
    prefix: '/hooks',
  })
  const sent = await notifications.send({
    idempotencyKey: 'reply-prefix',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app'],
    inline: { title: 'Question', body: 'Prefixed?' },
    expectsReply: true,
  })
  const deliveryId = await inboxDeliveryId(notifications, 'user-1')
  const response = await handler(
    new Request(`http://notivora.local/hooks/inbox/${deliveryId}/reply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-subject-id': 'user-1' },
      body: JSON.stringify({ text: 'Yes.' }),
    }),
  )
  assert.equal(response.status, 200)
  assert.equal(replies.calls[0]?.notificationId, sent.notificationId)
})

test('replies plus resend does not warn INBOUND_CHANNEL_MISSING', async () => {
  const missing = createNotivora({
    databaseUrl: sqliteMemoryUrl(`replies-resend-${Date.now()}`),
    features: ['replies', 'resend'],
  })
  await missing.migrate()
  const report = await missing.doctor()
  assert.equal(report.next.includes('INBOUND_CHANNEL_MISSING'), false)
})

test('expectsReply ttl 24h stores a one-day window', async () => {
  const clock: Clock = { now: () => new Date('2026-01-01T00:00:00.000Z') }
  const { notifications, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
    clock,
  })
  await notifications.send({
    idempotencyKey: 'reply-ttl-24h',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app'],
    inline: { title: 'Question', body: 'Still open?' },
    expectsReply: { ttl: '24h' },
  })
  const driver = await openDriver(databaseUrl)
  try {
    const window = await driver.get<{ expires_at: string }>('SELECT expires_at FROM notivora_reply_windows')
    assert.equal(window?.expires_at, '2026-01-02T00:00:00.000Z')
  } finally {
    await driver.close()
  }
})
