import assert from 'node:assert/strict'
import test from 'node:test'
import { createNotivoraHandler } from '../dist/http/index.js'
import { createNotivora } from '../dist/server/index.js'
import { createNotivoraForTests } from '../dist/testing/index.js'
import { openDriver, sqliteMemoryUrl } from '../dist/storage/driver.js'

test('first send returns one delivery and replay keeps the same notification', async () => {
  const { client, capture } = await createNotivoraForTests({ features: 'inbox' })
  const first = await client.send({
    idempotencyKey: 'invoice-paid:inv_1',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    inline: { title: 'Invoice paid', body: 'Thanks' },
  })
  assert.equal(first.deliveries.length, 1)
  assert.equal(first.deliveries[0]?.channel, 'in_app')
  assert.equal(first.status, 'sent')
  assert.equal(first.deliveries[0]?.status, 'sent')
  assert.equal(capture.messages.length, 0)

  const replay = await client.send({
    idempotencyKey: 'invoice-paid:inv_1',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    inline: { title: 'Invoice paid', body: 'Thanks' },
  })
  assert.equal(replay.notificationId, first.notificationId)
  assert.equal(replay.deliveries[0]?.id, first.deliveries[0]?.id)
  assert.equal(capture.messages.length, 0)
})

test('a second idempotency key creates a second notification', async () => {
  const { client, databaseUrl } = await createNotivoraForTests({ features: 'inbox' })
  await client.send({
    idempotencyKey: 'event-a',
    to: { subjectId: 'user-1' },
    category: 'product',
    inline: { title: 'A' },
  })
  await client.send({
    idempotencyKey: 'event-b',
    to: { subjectId: 'user-1' },
    category: 'product',
    inline: { title: 'B' },
  })
  const driver = await openDriver(databaseUrl)
  try {
    const rows = await driver.all<{ id: string }>('SELECT id FROM notivora_notifications')
    assert.equal(rows.length, 2)
  } finally {
    await driver.close()
  }
})

test('channels email with only in-app selected throws CHANNEL_NOT_ENABLED', async () => {
  const { client } = await createNotivoraForTests({ features: 'inbox' })
  await assert.rejects(
    () =>
      client.send({
        idempotencyKey: 'email-only',
        to: { subjectId: 'user-1', email: 'a@example.com' },
        category: 'transactional',
        channels: ['email'],
        inline: { title: 'Nope' },
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'CHANNEL_NOT_ENABLED',
  )
})

test('two deliveries are not created for the same subject and channel', async () => {
  const { client, databaseUrl } = await createNotivoraForTests({ features: 'inbox' })
  const first = await client.send({
    idempotencyKey: 'once',
    to: { subjectId: 'user-1' },
    category: 'security',
    channels: ['in_app', 'in_app'],
    inline: { title: 'Once' },
  })
  assert.equal(first.deliveries.length, 1)
  const driver = await openDriver(databaseUrl)
  try {
    const rows = await driver.all<{ id: string }>('SELECT id FROM notivora_deliveries')
    assert.equal(rows.length, 1)
  } finally {
    await driver.close()
  }
})

test('missing idempotencyKey throws at runtime', async () => {
  const { client } = await createNotivoraForTests({ features: 'inbox' })
  await assert.rejects(
    () =>
      client.send({
        idempotencyKey: '',
        to: { subjectId: 'user-1' },
        category: 'transactional',
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'IDEMPOTENCY_KEY_REQUIRED',
  )
  await assert.rejects(
    () =>
      client.send({
        to: { subjectId: 'user-1' },
        category: 'transactional',
      } as never),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'IDEMPOTENCY_KEY_REQUIRED',
  )
})

test('no channels and no in-app throws NO_ROUTE', async () => {
  const { client } = await createNotivoraForTests({ features: 'telegram' })
  await assert.rejects(
    () =>
      client.send({
        idempotencyKey: 'no-route',
        to: { subjectId: 'user-1' },
        category: 'transactional',
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'NO_ROUTE',
  )
})

test('production email send throws PROVIDER_NOT_CONFIGURED when the Resend key is empty', async () => {
  const previousKey = process.env.NOTIVORA_RESEND_API_KEY
  const previousFrom = process.env.NOTIVORA_EMAIL_FROM
  delete process.env.NOTIVORA_RESEND_API_KEY
  delete process.env.NOTIVORA_EMAIL_FROM
  const databaseUrl = sqliteMemoryUrl(`queued-${Date.now()}`)
  const client = createNotivora({ databaseUrl, features: ['in-app', 'resend'] })
  await client.migrate()
  try {
    await assert.rejects(
      () =>
        client.send({
          idempotencyKey: 'queued-only',
          to: { subjectId: 'user-1', email: 'a@example.com' },
          category: 'transactional',
          channels: ['email'],
          inline: { title: 'Queued' },
        }),
      (error: unknown) => error instanceof Error && 'code' in error && error.code === 'PROVIDER_NOT_CONFIGURED',
    )
  } finally {
    if (previousKey === undefined) delete process.env.NOTIVORA_RESEND_API_KEY
    else process.env.NOTIVORA_RESEND_API_KEY = previousKey
    if (previousFrom === undefined) delete process.env.NOTIVORA_EMAIL_FROM
    else process.env.NOTIVORA_EMAIL_FROM = previousFrom
  }
})

test('in-app send is sent immediately and read_at stays null', async () => {
  const databaseUrl = sqliteMemoryUrl(`in-app-sent-${Date.now()}`)
  const client = createNotivora({ databaseUrl, features: 'inbox' })
  await client.migrate()
  const result = await client.send({
    idempotencyKey: 'in-app-now',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    inline: { title: 'Hello', body: 'Inbox' },
  })
  assert.equal(result.status, 'sent')
  assert.equal(result.deliveries[0]?.status, 'sent')
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ status: string; read_at: string | null; sent_at: string | null }>(
      'SELECT status, read_at, sent_at FROM notivora_deliveries WHERE notification_id = ?',
      [result.notificationId],
    )
    assert.equal(row?.status, 'sent')
    assert.equal(row?.read_at, null)
    assert.equal(typeof row?.sent_at, 'string')
  } finally {
    await driver.close()
  }
})

test('sendAt is stored on next_attempt_at and a future row stays queued', async () => {
  const { client, capture, databaseUrl } = await createNotivoraForTests({ features: 'inbox' })
  const sendAt = '2099-01-01T00:00:00.000Z'
  const result = await client.send({
    idempotencyKey: 'later',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    inline: { title: 'Later' },
    sendAt,
  })
  assert.equal(result.status, 'queued')
  assert.equal(capture.messages.length, 0)
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ next_attempt_at: string; status: string }>(
      'SELECT next_attempt_at, status FROM notivora_deliveries WHERE notification_id = ?',
      [result.notificationId],
    )
    assert.equal(row?.next_attempt_at, sendAt)
    assert.equal(row?.status, 'queued')
    const notification = await driver.get<{ data_json: string }>(
      'SELECT data_json FROM notivora_notifications WHERE id = ?',
      [result.notificationId],
    )
    const payload = JSON.parse(notification?.data_json ?? '{}') as {
      data: Record<string, string>
      inline: { title?: string }
      to: { subjectId: string }
    }
    assert.deepEqual(payload.data, {})
    assert.equal(payload.inline.title, 'Later')
    assert.equal(payload.to.subjectId, 'user-1')
  } finally {
    await driver.close()
  }
})

test('install runtime features decide CHANNEL_NOT_ENABLED', async () => {
  const { client } = await createNotivoraForTests({ features: 'inbox' })
  await client.config.setFeatures({
    features: ['in-app', 'resend'],
    actorSubjectId: 'admin-1',
  })
  const sent = await client.send({
    idempotencyKey: 'tenant-email',
    tenantId: 'acme',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    inline: { title: 'Mail', body: 'Hi' },
  })
  assert.equal(sent.deliveries[0]?.channel, 'email')
  await client.config.setFeatures({
    features: ['in-app'],
    actorSubjectId: 'admin-1',
  })
  await assert.rejects(
    () =>
      client.send({
        idempotencyKey: 'other-email',
        tenantId: 'globex',
        to: { subjectId: 'user-2', email: 'b@example.com' },
        category: 'transactional',
        channels: ['email'],
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'CHANNEL_NOT_ENABLED',
  )
})

test('replay returns the original notification after the channel is disabled', async () => {
  const { client, capture } = await createNotivoraForTests({ features: 'inbox' })
  const first = await client.send({
    idempotencyKey: 'replay-after-disable',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    inline: { title: 'Keep' },
  })
  await client.config.setFeatures({
    features: ['telegram'],
    actorSubjectId: 'admin-1',
  })
  const replay = await client.send({
    idempotencyKey: 'replay-after-disable',
    tenantId: 'acme',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app'],
  })
  assert.equal(replay.notificationId, first.notificationId)
  assert.equal(capture.messages.length, 0)
})

test('a past sendAt is attempted immediately and data is stored', async () => {
  const { client, capture, databaseUrl } = await createNotivoraForTests({ features: 'inbox' })
  const result = await client.send({
    idempotencyKey: 'past-send-at',
    to: { subjectId: 'user-1' },
    category: 'product',
    inline: { title: 'Now', body: 'Go' },
    data: { invoiceId: 'inv_1' },
    sendAt: '2020-01-01T00:00:00.000Z',
  })
  assert.equal(result.status, 'sent')
  assert.equal(capture.messages.length, 0)
  const driver = await openDriver(databaseUrl)
  try {
    const notification = await driver.get<{ data_json: string }>(
      'SELECT data_json FROM notivora_notifications WHERE id = ?',
      [result.notificationId],
    )
    const payload = JSON.parse(notification?.data_json ?? '{}') as {
      data: Record<string, string>
      inline: { title?: string; body?: string }
    }
    assert.deepEqual(payload.data, { invoiceId: 'inv_1' })
    assert.equal(payload.inline.title, 'Now')
  } finally {
    await driver.close()
  }
})

test('a successful send sets sent_at', async () => {
  const { client, databaseUrl } = await createNotivoraForTests({ features: 'inbox' })
  const result = await client.send({
    idempotencyKey: 'sent-at',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    inline: { title: 'Sent' },
  })
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ status: string; sent_at: string | null }>(
      'SELECT status, sent_at FROM notivora_deliveries WHERE notification_id = ?',
      [result.notificationId],
    )
    assert.equal(row?.status, 'sent')
    assert.equal(typeof row?.sent_at, 'string')
  } finally {
    await driver.close()
  }
})

test('replay returns the original notification even if the replay payload is invalid', async () => {
  const { client, capture } = await createNotivoraForTests({ features: 'inbox' })
  const first = await client.send({
    idempotencyKey: 'replay-invalid',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    inline: { title: 'Keep' },
  })
  const replay = await client.send({
    idempotencyKey: 'replay-invalid',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['email'],
  })
  assert.equal(replay.notificationId, first.notificationId)
  assert.equal(capture.messages.length, 0)
})

test('install runtime features decide the default route', async () => {
  const { client } = await createNotivoraForTests({ features: 'inbox' })
  await client.config.setFeatures({
    features: ['telegram'],
    actorSubjectId: 'admin-1',
  })
  await assert.rejects(
    () =>
      client.send({
        idempotencyKey: 'install-route',
        to: { subjectId: 'user-1' },
        category: 'transactional',
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'NO_ROUTE',
  )
})

test('invalid sendAt throws INVALID_INPUT', async () => {
  const { client } = await createNotivoraForTests({ features: 'inbox' })
  await assert.rejects(
    () =>
      client.send({
        idempotencyKey: 'bad-send-at',
        to: { subjectId: 'user-1' },
        category: 'transactional',
        sendAt: 'tomorrow',
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'INVALID_INPUT',
  )
})

test('send still works when a stored secret cannot be read', async () => {
  const previous = process.env.NOTIVORA_CONFIG_SECRET
  process.env.NOTIVORA_CONFIG_SECRET = 'notivora-config-secret-for-tests'
  const databaseUrl = sqliteMemoryUrl(`send-secret-${Date.now()}`)
  const client = createNotivora({ databaseUrl, features: 'inbox' })
  await client.migrate()
  try {
    await client.config.setFeatures({
      features: ['in-app', 'resend'],
      actorSubjectId: 'admin-1',
    })
    await client.config.setSecret({
      provider: 'resend',
      values: {
        NOTIVORA_RESEND_API_KEY: 're_test_send_secret',
        NOTIVORA_EMAIL_FROM: 'noreply@example.com',
      },
      actorSubjectId: 'admin-1',
    })
    delete process.env.NOTIVORA_CONFIG_SECRET
    const result = await client.send({
      idempotencyKey: 'send-without-config-secret',
      to: { subjectId: 'user-1' },
      category: 'transactional',
      inline: { title: 'Queued' },
    })
    assert.equal(result.status, 'sent')
    await assert.rejects(
      () => client.config.get(),
      (error: unknown) => error instanceof Error && 'code' in error && error.code === 'CONFIG_SECRET_MISSING',
    )
  } finally {
    if (previous === undefined) delete process.env.NOTIVORA_CONFIG_SECRET
    else process.env.NOTIVORA_CONFIG_SECRET = previous
  }
})

test('dispatch keeps email, phone, and locale from the stored recipient', async () => {
  const { client, capture } = await createNotivoraForTests({ features: ['in-app', 'resend'] })
  await client.send({
    idempotencyKey: 'recipient-snapshot',
    to: { subjectId: 'user-1', email: 'a@example.com', phone: '+15555550100', locale: 'it' },
    category: 'transactional',
    channels: ['email'],
    inline: { title: 'Mail', body: 'Hi' },
  })
  assert.deepEqual(capture.messages[0]?.to, {
    subjectId: 'user-1',
    email: 'a@example.com',
    phone: '+15555550100',
    locale: 'it',
  })
})

test('GET /notivora/health returns ok without auth', async () => {
  const client = createNotivora({
    databaseUrl: sqliteMemoryUrl(`health-${Date.now()}`),
    features: 'inbox',
  })
  const handler = createNotivoraHandler({
    notivora: client,
    authenticate: async () => null,
  })
  const response = await handler(new Request('http://notivora.local/notivora/health'))
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { ok: true })
})
