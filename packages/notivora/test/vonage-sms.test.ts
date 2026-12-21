import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import type { Clock } from '../dist/clock.js'
import { FeatureSelectionError, resolveFeatureSelection } from '../dist/features/registry.js'
import { createNotivora, defineTemplates } from '../dist/server/index.js'
import { createNotivoraWithOptions } from '../dist/server/create.js'
import { createNotivoraForTests, createVonageFakeFetch } from '../dist/testing/index.js'
import { signVonageRequest } from '../dist/channels/vonage-signature.js'
import { openDriver, sqliteMemoryUrl } from '../dist/storage/driver.js'
import { listNotivoraTables, migrate } from '../dist/storage/migrate.js'

const FEATURES = ['in-app', 'vonage-sms'] as const
const PLANTED = 'vonage_live_planted_api_secret_do_not_leak'
const API_KEY = 'vonageplantedkey'
const FROM = 'NotiVora'

function createClock(start = '2026-01-01T00:00:00.000Z'): Clock & { advance(ms: number): void } {
  let current = new Date(start)
  return {
    now() {
      return current
    },
    advance(ms: number) {
      current = new Date(current.getTime() + ms)
    },
  }
}

async function withEnv(values: Record<string, string | undefined>, run: () => Promise<void>): Promise<void> {
  const previous: Record<string, string | undefined> = {}
  for (const [key, value] of Object.entries(values)) {
    previous[key] = process.env[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  try {
    await run()
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

test('a fake POST records to and text and the delivery is sent', async () => {
  const { notifications, vonage, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const sent = await notifications.send({
    idempotencyKey: 'vonage-once',
    to: { subjectId: 'user-1', phone: '+15555550199' },
    category: 'transactional',
    channels: ['sms'],
    inline: { body: 'Invoice inv_1 is paid.' },
  })
  assert.equal(sent.status, 'sent')
  assert.equal(sent.deliveries[0]?.status, 'sent')
  assert.equal(vonage.requests.length, 1)
  assert.equal(vonage.requests[0]?.url, 'https://rest.nexmo.com/sms/json')
  assert.equal(vonage.requests[0]?.to, '15555550199')
  assert.equal(vonage.requests[0]?.from, 'NotiVora')
  assert.equal(vonage.requests[0]?.text, 'Invoice inv_1 is paid.')
  assert.equal(
    vonage.requests[0]?.authorization,
    `Basic ${Buffer.from('vonage_test_helper_key:vonage_test_helper_secret').toString('base64')}`,
  )
  assert.equal(vonage.requests[0]?.secretInBody, false)

  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ provider_message_id: string | null; status: string }>(
      'SELECT provider_message_id, status FROM notivora_deliveries WHERE notification_id = ?',
      [sent.notificationId],
    )
    assert.equal(row?.status, 'sent')
    assert.equal(row?.provider_message_id, 'vonage_1')
  } finally {
    await driver.close()
  }
})

test('replay does not POST', async () => {
  const { notifications, vonage } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const first = await notifications.send({
    idempotencyKey: 'vonage-replay',
    to: { subjectId: 'user-1', phone: '+15555550199' },
    category: 'transactional',
    channels: ['sms'],
    inline: { body: 'First' },
  })
  const replay = await notifications.send({
    idempotencyKey: 'vonage-replay',
    to: { subjectId: 'user-1', phone: '+15555550199' },
    category: 'transactional',
    channels: ['sms'],
    inline: { body: 'Second' },
  })
  assert.equal(replay.notificationId, first.notificationId)
  assert.equal(vonage.requests.length, 1)
})

test('missing phone with in-app still creates the in-app delivery and reports ADDRESS_MISSING for sms', async () => {
  const { notifications, vonage, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const sent = await notifications.send({
    idempotencyKey: 'vonage-missing-phone',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app', 'sms'],
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(sent.deliveries.some((delivery) => delivery.channel === 'in_app' && delivery.status === 'sent'), true)
  assert.equal(
    sent.deliveries.some(
      (delivery) => delivery.channel === 'sms' && delivery.status === 'skipped' && delivery.code === 'ADDRESS_MISSING',
    ),
    true,
  )
  assert.equal(vonage.requests.length, 0)

  const driver = await openDriver(databaseUrl)
  try {
    const rows = await driver.all<{ channel: string }>(
      'SELECT channel FROM notivora_deliveries WHERE notification_id = ?',
      [sent.notificationId],
    )
    assert.deepEqual(
      rows.map((row) => row.channel),
      ['in_app'],
    )
  } finally {
    await driver.close()
  }
})

test('createNotivora twilio-sms plus vonage-sms throws PROVIDER_GROUP_CONFLICT before migrate', () => {
  assert.throws(
    () =>
      createNotivora({
        databaseUrl: 'postgres://notivora-must-not-open.invalid/db',
        features: ['twilio-sms', 'vonage-sms'],
      }),
    (error: unknown) => error instanceof FeatureSelectionError && error.code === 'PROVIDER_GROUP_CONFLICT',
  )
})

test('vonage-sms does not select twilio-whatsapp or vonage-whatsapp', () => {
  assert.deepEqual(resolveFeatureSelection('vonage-sms'), ['vonage-sms'])
  assert.throws(
    () => resolveFeatureSelection('vonage-whatsapp'),
    (error: unknown) => error instanceof FeatureSelectionError && error.code === 'UNSUPPORTED_FEATURE',
  )
})

test('a Vonage-only selection does not require NOTIVORA_TWILIO_ACCOUNT_SID', async () => {
  await withEnv(
    {
      NOTIVORA_TWILIO_ACCOUNT_SID: undefined,
      NOTIVORA_TWILIO_AUTH_TOKEN: undefined,
      NOTIVORA_TWILIO_SMS_FROM: undefined,
      NOTIVORA_VONAGE_API_KEY: API_KEY,
      NOTIVORA_VONAGE_API_SECRET: PLANTED,
      NOTIVORA_VONAGE_SMS_FROM: FROM,
    },
    async () => {
      const client = createNotivora({
        databaseUrl: sqliteMemoryUrl(`doctor-vonage-only-${Date.now()}`),
        features: [...FEATURES],
      })
      await client.migrate()
      const report = await client.doctor()
      assert.equal(report.ok, true)
      assert.equal(report.vonageConfigured, true)
      assert.equal(report.twilioConfigured, false)
      assert.equal(JSON.stringify(report).includes(PLANTED), false)
    },
  )
})

test('doctor JSON reports vonageConfigured and never prints the API secret', async () => {
  await withEnv(
    {
      NOTIVORA_VONAGE_API_KEY: API_KEY,
      NOTIVORA_VONAGE_API_SECRET: PLANTED,
      NOTIVORA_VONAGE_SMS_FROM: FROM,
    },
    async () => {
      const client = createNotivora({
        databaseUrl: sqliteMemoryUrl(`doctor-vonage-${Date.now()}`),
        features: [...FEATURES],
      })
      await client.migrate()
      const report = await client.doctor()
      assert.equal(report.vonageConfigured, true)
      assert.equal(JSON.stringify(report).includes(PLANTED), false)
    },
  )
})

test('CLI doctor JSON reports vonageConfigured and never prints the env secret', async () => {
  const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '../bin/notivora.js')
  const result = spawnSync(process.execPath, [cli, 'doctor', '--json'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      NOTIVORA_DATABASE_URL: 'sqlite::memory:',
      NOTIVORA_FEATURES: 'in-app,vonage-sms',
      NOTIVORA_VONAGE_API_KEY: API_KEY,
      NOTIVORA_VONAGE_API_SECRET: PLANTED,
      NOTIVORA_VONAGE_SMS_FROM: FROM,
    },
  })
  assert.equal(result.stdout.includes(PLANTED), false)
  const report = JSON.parse(result.stdout) as { vonageConfigured: boolean }
  assert.equal(report.vonageConfigured, true)
})

test('the Vonage webhook rejects a missing signature', async () => {
  const { handler } = await createNotivoraForTests({ features: [...FEATURES] })
  const response = await handler(
    new Request('http://notivora.local/notivora/webhooks/vonage', {
      method: 'POST',
      body: 'text=hi',
    }),
  )
  assert.equal(response.status, 401)
})

test('inbox does not mount the Vonage webhook', async () => {
  const { handler } = await createNotivoraForTests({ features: 'inbox' })
  const response = await handler(
    new Request('http://notivora.local/notivora/webhooks/vonage', {
      method: 'POST',
      body: 'text=hi',
    }),
  )
  assert.equal(response.status, 404)
})

test('selecting vonage-sms migrates suppressions and provider events', async () => {
  const databaseUrl = sqliteMemoryUrl(`vonage-migrate-${Date.now()}`)
  await migrate({ databaseUrl, features: ['vonage-sms'] })
  const driver = await openDriver(databaseUrl)
  try {
    const tables = await listNotivoraTables(driver)
    assert.equal(tables.includes('notivora_suppressions'), true)
    assert.equal(tables.includes('notivora_provider_events'), true)
  } finally {
    await driver.close()
  }
})

test('a fake 500 retries after backoff and posts again', async () => {
  const clock = createClock()
  let calls = 0
  const fetchImpl = async () => {
    calls += 1
    if (calls === 1) {
      return new Response(JSON.stringify({ message: 'unavailable' }), { status: 500 })
    }
    return new Response(
      JSON.stringify({
        'message-count': '1',
        messages: [{ 'message-id': 'vonage_1', status: '0' }],
      }),
      { status: 200 },
    )
  }
  const { notifications } = await createNotivoraForTests({
    features: [...FEATURES],
    clock,
    fetch: fetchImpl,
  })
  const sent = await notifications.send({
    idempotencyKey: 'vonage-500',
    to: { subjectId: 'user-1', phone: '+15555550199' },
    category: 'transactional',
    channels: ['sms'],
    inline: { body: 'Retry' },
  })
  assert.equal(sent.status, 'queued')
  assert.equal(calls, 1)

  clock.advance(60_000)
  const retried = await notifications.dispatch()
  assert.equal(calls, 2)
  assert.equal(retried.sent, 1)
})

test('a Vonage status other than 0 fails the delivery and dispatch does not retry', async () => {
  const fake = createVonageFakeFetch({
    status: 200,
    body: {
      'message-count': '1',
      messages: [{ status: '4', 'error-text': 'Invalid credentials' }],
    },
  })
  const { notifications, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
    fetch: fake.fetch,
  })
  const sent = await notifications.send({
    idempotencyKey: 'vonage-status-4',
    to: { subjectId: 'user-1', phone: '+15555550199' },
    category: 'transactional',
    channels: ['sms'],
    inline: { body: 'Bad' },
  })
  assert.equal(sent.deliveries[0]?.status, 'failed')
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ last_error_code: string | null; status: string }>(
      'SELECT last_error_code, status FROM notivora_deliveries WHERE notification_id = ?',
      [sent.notificationId],
    )
    assert.equal(row?.status, 'failed')
    assert.equal(row?.last_error_code, '4')
  } finally {
    await driver.close()
  }
})

test('a missing workspace secret does not use another workspace secret', async () => {
  const workspaceSecret = 'vonage_workspace_b_only_secret'
  await withEnv(
    {
      NOTIVORA_CONFIG_SECRET: 'notivora-config-secret-for-tests',
      NOTIVORA_VONAGE_API_KEY: undefined,
      NOTIVORA_VONAGE_API_SECRET: undefined,
      NOTIVORA_VONAGE_SMS_FROM: undefined,
    },
    async () => {
      const fake = createVonageFakeFetch()
      const client = createNotivora({
        databaseUrl: sqliteMemoryUrl(`vonage-tenant-${Date.now()}`),
        features: [...FEATURES],
        fetch: fake.fetch,
      })
      await client.migrate()
      await client.config.setSecret({
        provider: 'vonage-sms',
        tenantId: 'ten_b',
        values: {
          NOTIVORA_VONAGE_API_KEY: 'workspaceb',
          NOTIVORA_VONAGE_API_SECRET: workspaceSecret,
          NOTIVORA_VONAGE_SMS_FROM: FROM,
        },
        actorSubjectId: 'admin-1',
      })
      await assert.rejects(
        () =>
          client.send({
            idempotencyKey: 'vonage-tenant-a',
            tenantId: 'ten_a',
            to: { subjectId: 'user-1', phone: '+15555550199' },
            category: 'transactional',
            channels: ['sms'],
            inline: { body: 'Hello' },
          }),
        (error: unknown) => error instanceof Error && 'code' in error && error.code === 'PROVIDER_NOT_CONFIGURED',
      )
      assert.equal(fake.requests.length, 0)

      const sent = await client.send({
        idempotencyKey: 'vonage-tenant-b',
        tenantId: 'ten_b',
        to: { subjectId: 'user-1', phone: '+15555550199' },
        category: 'transactional',
        channels: ['sms'],
        inline: { body: 'Hello' },
      })
      assert.equal(sent.status, 'sent')
      assert.equal(fake.requests.length, 1)
      assert.equal(
        fake.requests[0]?.authorization,
        `Basic ${Buffer.from(`workspaceb:${workspaceSecret}`).toString('base64')}`,
      )
    },
  )
})

test('createNotivora does not throw when vonage-sms is selected and the secret is empty', async () => {
  await withEnv(
    {
      NOTIVORA_VONAGE_API_KEY: undefined,
      NOTIVORA_VONAGE_API_SECRET: undefined,
      NOTIVORA_VONAGE_SMS_FROM: undefined,
    },
    async () => {
      const client = createNotivora({
        databaseUrl: sqliteMemoryUrl(`vonage-construct-${Date.now()}`),
        features: [...FEATURES],
      })
      assert.equal(client.features.includes('vonage-sms'), true)
      assert.equal(client.features.includes('twilio-whatsapp'), false)
    },
  )
})

test('replay of a missing phone still reports ADDRESS_MISSING', async () => {
  const { notifications, vonage } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const first = await notifications.send({
    idempotencyKey: 'vonage-missing-replay',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app', 'sms'],
    inline: { title: 'Hello', body: 'World' },
  })
  const replay = await notifications.send({
    idempotencyKey: 'vonage-missing-replay',
    to: { subjectId: 'user-1', phone: '+15555550199' },
    category: 'transactional',
    channels: ['in_app', 'sms'],
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(replay.notificationId, first.notificationId)
  assert.equal(
    replay.deliveries.some(
      (delivery) => delivery.channel === 'sms' && delivery.status === 'skipped' && delivery.code === 'ADDRESS_MISSING',
    ),
    true,
  )
  assert.equal(vonage.requests.length, 0)
})

test('SMS-only send with a missing phone skips SMS and does not POST', async () => {
  const { notifications, vonage, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const sent = await notifications.send({
    idempotencyKey: 'vonage-sms-only-missing',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['sms'],
    inline: { body: 'Hello' },
  })
  assert.equal(sent.status, 'suppressed')
  assert.equal(
    sent.deliveries.some(
      (delivery) => delivery.channel === 'sms' && delivery.status === 'skipped' && delivery.code === 'ADDRESS_MISSING',
    ),
    true,
  )
  assert.equal(vonage.requests.length, 0)
  const driver = await openDriver(databaseUrl)
  try {
    const rows = await driver.all<{ id: string }>(
      'SELECT id FROM notivora_deliveries WHERE notification_id = ?',
      [sent.notificationId],
    )
    assert.equal(rows.length, 0)
  } finally {
    await driver.close()
  }
})

test('a blank phone is treated as missing', async () => {
  const { notifications, vonage } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const sent = await notifications.send({
    idempotencyKey: 'vonage-blank-phone',
    to: { subjectId: 'user-1', phone: '   ' },
    category: 'transactional',
    channels: ['in_app', 'sms'],
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(
    sent.deliveries.some(
      (delivery) => delivery.channel === 'sms' && delivery.status === 'skipped' && delivery.code === 'ADDRESS_MISSING',
    ),
    true,
  )
  assert.equal(vonage.requests.length, 0)
})

test('resolveRecipient can fill a missing phone', async () => {
  const { notifications, vonage } = await createNotivoraForTests({
    features: [...FEATURES],
    resolveRecipient: async (subjectId) => ({ subjectId, phone: '+15555550177' }),
  })
  const sent = await notifications.send({
    idempotencyKey: 'vonage-resolve-phone',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['sms'],
    inline: { body: 'Filled' },
  })
  assert.equal(sent.status, 'sent')
  assert.equal(vonage.requests[0]?.to, '15555550177')
})

test('a rendered SMS template posts the sms text', async () => {
  const templates = defineTemplates({
    'invoice-paid': {
      defaultLocale: 'en',
      data: {} as { invoiceId: string },
      channels: {
        sms: { text: 'Invoice {{invoiceId}} is paid.' },
      },
    },
  })
  const { notifications, vonage } = await createNotivoraForTests({
    features: ['in-app', 'vonage-sms', 'templates'],
    templates,
  })
  const sent = await notifications.send({
    idempotencyKey: 'vonage-template',
    to: { subjectId: 'user-1', phone: '+15555550199' },
    category: 'transactional',
    channels: ['sms'],
    template: 'invoice-paid',
    data: { invoiceId: 'inv_1' },
  })
  assert.equal(sent.status, 'sent')
  assert.equal(vonage.requests[0]?.text, 'Invoice inv_1 is paid.')
})

test('send data cannot override From', async () => {
  const { notifications, vonage } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  await notifications.send({
    idempotencyKey: 'vonage-from-locked',
    to: { subjectId: 'user-1', phone: '+15555550199' },
    category: 'transactional',
    channels: ['sms'],
    inline: { body: 'Hello' },
    data: { from: 'OtherSender' },
  })
  assert.equal(vonage.requests[0]?.from, 'NotiVora')
})

test('an audience recipient without a phone skips SMS for that person only', async () => {
  const { notifications, vonage } = await createNotivoraForTests({
    features: ['in-app', 'vonage-sms', 'audiences'],
    resolveTenantRecipients: async () => [
      { subjectId: 'user-1', role: 'member', phone: '+15555550111' },
      { subjectId: 'user-2', role: 'member' },
    ],
  })
  const sent = await notifications.send({
    idempotencyKey: 'vonage-audience-phone',
    tenantId: 'tenant-1',
    audience: { roles: ['member'], exceptActor: false },
    category: 'product',
    channels: ['sms'],
    inline: { body: 'Shared' },
  })
  assert.equal(vonage.requests.length, 1)
  assert.equal(vonage.requests[0]?.to, '15555550111')
  assert.equal(
    sent.deliveries.some(
      (delivery) =>
        delivery.subjectId === 'user-2' &&
        delivery.channel === 'sms' &&
        delivery.status === 'skipped' &&
        delivery.code === 'ADDRESS_MISSING',
    ),
    true,
  )
})

test('preset inbox does not require Vonage env and doctor stays ok', async () => {
  await withEnv(
    {
      NOTIVORA_VONAGE_API_KEY: undefined,
      NOTIVORA_VONAGE_API_SECRET: undefined,
      NOTIVORA_VONAGE_SMS_FROM: undefined,
    },
    async () => {
      const { notifications } = await createNotivoraForTests({ features: 'inbox' })
      const report = await notifications.doctor()
      assert.equal(report.ok, true)
      assert.equal(report.vonageConfigured, false)
    },
  )
})

test('features telegram does not require Vonage env and doctor stays ok', async () => {
  await withEnv(
    {
      NOTIVORA_VONAGE_API_KEY: undefined,
      NOTIVORA_VONAGE_API_SECRET: undefined,
      NOTIVORA_VONAGE_SMS_FROM: undefined,
      NOTIVORA_TELEGRAM_BOT_TOKEN: 'telegram-test-token',
      NOTIVORA_TELEGRAM_WEBHOOK_SECRET: 'telegram-test-secret',
      NOTIVORA_TELEGRAM_BOT_USERNAME: 'notivora_test_bot',
    },
    async () => {
      const client = createNotivora({
        databaseUrl: sqliteMemoryUrl(`doctor-telegram-vonage-${Date.now()}`),
        features: 'telegram',
      })
      await client.migrate()
      const report = await client.doctor()
      assert.equal(report.ok, true)
      assert.equal(report.vonageConfigured, false)
    },
  )
})

test('an empty Vonage secret makes doctor not ok when vonage-sms is selected', async () => {
  await withEnv(
    {
      NOTIVORA_VONAGE_API_KEY: API_KEY,
      NOTIVORA_VONAGE_API_SECRET: undefined,
      NOTIVORA_VONAGE_SMS_FROM: FROM,
    },
    async () => {
      const client = createNotivora({
        databaseUrl: sqliteMemoryUrl(`doctor-vonage-missing-${Date.now()}`),
        features: [...FEATURES],
      })
      await client.migrate()
      const report = await client.doctor()
      assert.equal(report.ok, false)
      assert.equal(report.vonageConfigured, false)
    },
  )
})

test('a missing FROM makes doctor not ok even when the Vonage secret is set', async () => {
  await withEnv(
    {
      NOTIVORA_VONAGE_API_KEY: API_KEY,
      NOTIVORA_VONAGE_API_SECRET: PLANTED,
      NOTIVORA_VONAGE_SMS_FROM: undefined,
    },
    async () => {
      const client = createNotivora({
        databaseUrl: sqliteMemoryUrl(`doctor-vonage-from-${Date.now()}`),
        features: [...FEATURES],
      })
      await client.migrate()
      const report = await client.doctor()
      assert.equal(report.ok, false)
      assert.equal(JSON.stringify(report).includes(PLANTED), false)
    },
  )
})

test('config.get reports vonage-sms configured and never returns the secret', async () => {
  await withEnv(
    {
      NOTIVORA_CONFIG_SECRET: 'notivora-config-secret-for-tests',
      NOTIVORA_VONAGE_API_KEY: undefined,
      NOTIVORA_VONAGE_API_SECRET: undefined,
      NOTIVORA_VONAGE_SMS_FROM: undefined,
    },
    async () => {
      const client = createNotivora({
        databaseUrl: sqliteMemoryUrl(`vonage-config-${Date.now()}`),
        features: [...FEATURES],
      })
      await client.migrate()
      await client.config.setSecret({
        provider: 'vonage-sms',
        values: {
          NOTIVORA_VONAGE_API_KEY: API_KEY,
          NOTIVORA_VONAGE_API_SECRET: PLANTED,
          NOTIVORA_VONAGE_SMS_FROM: FROM,
        },
        actorSubjectId: 'admin-1',
      })
      const result = await client.config.get()
      const json = JSON.stringify(result)
      assert.equal(result.providers.some((provider) => provider.id === 'vonage-sms' && provider.configured), true)
      assert.equal(json.includes(PLANTED), false)
    },
  )
})

test('the helper posts with its own secret even when the host env has another secret', async () => {
  await withEnv(
    {
      NOTIVORA_VONAGE_API_KEY: API_KEY,
      NOTIVORA_VONAGE_API_SECRET: PLANTED,
      NOTIVORA_VONAGE_SMS_FROM: 'HostSender',
    },
    async () => {
      const { notifications, vonage } = await createNotivoraForTests({
        features: [...FEATURES],
      })
      await notifications.send({
        idempotencyKey: 'vonage-helper-env',
        to: { subjectId: 'user-1', phone: '+15555550199' },
        category: 'transactional',
        channels: ['sms'],
        inline: { body: 'Hello' },
      })
      assert.equal(
        vonage.requests[0]?.authorization,
        `Basic ${Buffer.from('vonage_test_helper_key:vonage_test_helper_secret').toString('base64')}`,
      )
      assert.equal(vonage.requests[0]?.from, 'NotiVora')
      assert.equal(JSON.stringify(vonage.requests).includes(PLANTED), false)
    },
  )
})

test('a Vonage error that echoes the API secret is stored as PROVIDER_REJECTED', async () => {
  const fake = createVonageFakeFetch({
    status: 200,
    body: {
      'message-count': '1',
      messages: [{ status: PLANTED, 'error-text': `unauthorized ${PLANTED}` }],
    },
  })
  const databaseUrl = sqliteMemoryUrl(`vonage-echo-${Date.now()}`)
  const client = createNotivoraWithOptions({
    databaseUrl,
    features: [...FEATURES],
    fetch: fake.fetch,
    vonageFallback: { apiKey: API_KEY, apiSecret: PLANTED, from: FROM },
    vonageIncludeEnv: false,
  })
  await client.migrate()
  const sent = await client.send({
    idempotencyKey: 'vonage-echo',
    to: { subjectId: 'user-1', phone: '+15555550199' },
    category: 'transactional',
    channels: ['sms'],
    inline: { body: 'Hello' },
  })
  assert.equal(sent.deliveries[0]?.status, 'failed')
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ last_error_code: string | null }>(
      'SELECT last_error_code FROM notivora_deliveries WHERE notification_id = ?',
      [sent.notificationId],
    )
    assert.equal(row?.last_error_code, 'PROVIDER_REJECTED')
    assert.equal(JSON.stringify(row).includes(PLANTED), false)
  } finally {
    await driver.close()
  }
})

test('a thrown fetch retries after backoff and posts again', async () => {
  const clock = createClock()
  let calls = 0
  const fetchImpl = async () => {
    calls += 1
    if (calls === 1) throw new Error('network down')
    return new Response(
      JSON.stringify({
        'message-count': '1',
        messages: [{ 'message-id': 'vonage_1', status: '0' }],
      }),
      { status: 200 },
    )
  }
  const { notifications } = await createNotivoraForTests({
    features: [...FEATURES],
    clock,
    fetch: fetchImpl,
  })
  const sent = await notifications.send({
    idempotencyKey: 'vonage-throw',
    to: { subjectId: 'user-1', phone: '+15555550199' },
    category: 'transactional',
    channels: ['sms'],
    inline: { body: 'Retry' },
  })
  assert.equal(sent.status, 'queued')
  assert.equal(calls, 1)
  clock.advance(60_000)
  const retried = await notifications.dispatch()
  assert.equal(calls, 2)
  assert.equal(retried.sent, 1)
})

test('Vonage status 1 retries after backoff and posts again', async () => {
  const clock = createClock()
  let calls = 0
  const fetchImpl = async () => {
    calls += 1
    if (calls === 1) {
      return new Response(
        JSON.stringify({
          'message-count': '1',
          messages: [{ status: '1', 'error-text': 'Throttled' }],
        }),
        { status: 200 },
      )
    }
    return new Response(
      JSON.stringify({
        'message-count': '1',
        messages: [{ 'message-id': 'vonage_1', status: '0' }],
      }),
      { status: 200 },
    )
  }
  const { notifications } = await createNotivoraForTests({
    features: [...FEATURES],
    clock,
    fetch: fetchImpl,
  })
  const sent = await notifications.send({
    idempotencyKey: 'vonage-throttle',
    to: { subjectId: 'user-1', phone: '+15555550199' },
    category: 'transactional',
    channels: ['sms'],
    inline: { body: 'Retry' },
  })
  assert.equal(sent.status, 'queued')
  clock.advance(60_000)
  const retried = await notifications.dispatch()
  assert.equal(calls, 2)
  assert.equal(retried.sent, 1)
})

test('a fake 400 fails the delivery and dispatch does not retry', async () => {
  const fake = createVonageFakeFetch({
    status: 400,
    body: { messages: [{ status: '3', 'error-text': 'Invalid Parameters' }] },
  })
  const { notifications, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
    fetch: fake.fetch,
  })
  const sent = await notifications.send({
    idempotencyKey: 'vonage-400',
    to: { subjectId: 'user-1', phone: '+15555550199' },
    category: 'transactional',
    channels: ['sms'],
    inline: { body: 'Bad' },
  })
  assert.equal(sent.deliveries[0]?.status, 'failed')
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ last_error_code: string | null; status: string }>(
      'SELECT last_error_code, status FROM notivora_deliveries WHERE notification_id = ?',
      [sent.notificationId],
    )
    assert.equal(row?.status, 'failed')
    assert.equal(row?.last_error_code, '3')
  } finally {
    await driver.close()
  }
})

test('a GSM body does not post type unicode', async () => {
  const { notifications, vonage } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  await notifications.send({
    idempotencyKey: 'vonage-gsm',
    to: { subjectId: 'user-1', phone: '+15555550199' },
    category: 'transactional',
    channels: ['sms'],
    inline: { body: 'Caffè €12' },
  })
  assert.equal(vonage.requests[0]?.text, 'Caffè €12')
  assert.equal(vonage.requests[0]?.type, null)
})

test('a unicode body posts type unicode', async () => {
  const { notifications, vonage } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  await notifications.send({
    idempotencyKey: 'vonage-unicode',
    to: { subjectId: 'user-1', phone: '+15555550199' },
    category: 'transactional',
    channels: ['sms'],
    inline: { body: 'こんにちは' },
  })
  assert.equal(vonage.requests[0]?.text, 'こんにちは')
  assert.equal(vonage.requests[0]?.type, 'unicode')
})

test('a numeric From is posted without a leading plus', async () => {
  const fake = createVonageFakeFetch()
  const client = createNotivoraWithOptions({
    databaseUrl: sqliteMemoryUrl(`vonage-from-digits-${Date.now()}`),
    features: [...FEATURES],
    fetch: fake.fetch,
    vonageFallback: {
      apiKey: 'options-key',
      apiSecret: 'options-secret',
      from: '+15555550100',
    },
    vonageIncludeEnv: false,
  })
  await client.migrate()
  await client.send({
    idempotencyKey: 'vonage-from-digits',
    to: { subjectId: 'user-1', phone: '+1 (555) 555-0199' },
    category: 'transactional',
    channels: ['sms'],
    inline: { body: 'Hello' },
  })
  assert.equal(fake.requests[0]?.from, '15555550100')
  assert.equal(fake.requests[0]?.to, '15555550199')
})

test('an empty Vonage API key makes doctor not ok when vonage-sms is selected', async () => {
  await withEnv(
    {
      NOTIVORA_VONAGE_API_KEY: undefined,
      NOTIVORA_VONAGE_API_SECRET: PLANTED,
      NOTIVORA_VONAGE_SMS_FROM: FROM,
    },
    async () => {
      const client = createNotivora({
        databaseUrl: sqliteMemoryUrl(`doctor-vonage-key-${Date.now()}`),
        features: [...FEATURES],
      })
      await client.migrate()
      const report = await client.doctor()
      assert.equal(report.ok, false)
      assert.equal(report.vonageConfigured, false)
      assert.equal(JSON.stringify(report).includes(PLANTED), false)
    },
  )
})

test('an install Vonage secret is used when the workspace has none', async () => {
  const installSecret = 'vonage_install_only_secret'
  await withEnv(
    {
      NOTIVORA_CONFIG_SECRET: 'notivora-config-secret-for-tests',
      NOTIVORA_VONAGE_API_KEY: undefined,
      NOTIVORA_VONAGE_API_SECRET: undefined,
      NOTIVORA_VONAGE_SMS_FROM: undefined,
    },
    async () => {
      const fake = createVonageFakeFetch()
      const client = createNotivora({
        databaseUrl: sqliteMemoryUrl(`vonage-install-${Date.now()}`),
        features: [...FEATURES],
        fetch: fake.fetch,
      })
      await client.migrate()
      await client.config.setSecret({
        provider: 'vonage-sms',
        values: {
          NOTIVORA_VONAGE_API_KEY: 'installkey',
          NOTIVORA_VONAGE_API_SECRET: installSecret,
          NOTIVORA_VONAGE_SMS_FROM: FROM,
        },
        actorSubjectId: 'admin-1',
      })
      const sent = await client.send({
        idempotencyKey: 'vonage-install',
        tenantId: 'ten_a',
        to: { subjectId: 'user-1', phone: '+15555550199' },
        category: 'transactional',
        channels: ['sms'],
        inline: { body: 'Hello' },
      })
      assert.equal(sent.status, 'sent')
      assert.equal(
        fake.requests[0]?.authorization,
        `Basic ${Buffer.from(`installkey:${installSecret}`).toString('base64')}`,
      )
    },
  )
})

test('HTTP 200 without a Vonage message fails the delivery', async () => {
  const fake = createVonageFakeFetch({
    status: 200,
    body: { 'message-count': '0', messages: [] },
  })
  const { notifications, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
    fetch: fake.fetch,
  })
  const sent = await notifications.send({
    idempotencyKey: 'vonage-empty',
    to: { subjectId: 'user-1', phone: '+15555550199' },
    category: 'transactional',
    channels: ['sms'],
    inline: { body: 'Hello' },
  })
  assert.equal(sent.deliveries[0]?.status, 'failed')
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ last_error_code: string | null; status: string }>(
      'SELECT last_error_code, status FROM notivora_deliveries WHERE notification_id = ?',
      [sent.notificationId],
    )
    assert.equal(row?.status, 'failed')
    assert.equal(row?.last_error_code, 'PROVIDER_REJECTED')
  } finally {
    await driver.close()
  }
})

test('the notivora package does not depend on vonage', () => {
  const pkg = JSON.parse(
    readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../package.json'), 'utf8'),
  ) as { dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> }
  assert.equal(pkg.dependencies?.vonage, undefined)
  assert.equal(pkg.optionalDependencies?.vonage, undefined)
})

test('production SMS send throws PROVIDER_NOT_CONFIGURED when the secret is empty', async () => {
  await withEnv(
    {
      NOTIVORA_VONAGE_API_KEY: undefined,
      NOTIVORA_VONAGE_API_SECRET: undefined,
      NOTIVORA_VONAGE_SMS_FROM: undefined,
    },
    async () => {
      const client = createNotivora({
        databaseUrl: sqliteMemoryUrl(`vonage-unconfigured-${Date.now()}`),
        features: [...FEATURES],
      })
      await client.migrate()
      await assert.rejects(
        () =>
          client.send({
            idempotencyKey: 'vonage-unconfigured',
            to: { subjectId: 'user-1', phone: '+15555550199' },
            category: 'transactional',
            channels: ['sms'],
            inline: { body: 'Hello' },
          }),
        (error: unknown) => error instanceof Error && 'code' in error && error.code === 'PROVIDER_NOT_CONFIGURED',
      )
    },
  )
})

test('createNotivoraWithOptions posts through the injected fetch', async () => {
  const fake = createVonageFakeFetch()
  const client = createNotivoraWithOptions({
    databaseUrl: sqliteMemoryUrl(`vonage-options-${Date.now()}`),
    features: [...FEATURES],
    fetch: fake.fetch,
    vonageFallback: {
      apiKey: 'options-key',
      apiSecret: 'options-secret',
      from: FROM,
    },
    vonageIncludeEnv: false,
  })
  await client.migrate()
  const sent = await client.send({
    idempotencyKey: 'vonage-options',
    to: { subjectId: 'user-1', phone: '+15555550199' },
    category: 'transactional',
    channels: ['sms'],
    inline: { body: 'Options' },
  })
  assert.equal(sent.status, 'sent')
  assert.equal(fake.requests.length, 1)
  assert.equal(fake.requests[0]?.from, FROM)
})

test('a signed Vonage inbound SMS correlates to the open reply window', async () => {
  const { notifications, handler, replies } = await createNotivoraForTests({
    features: ['in-app', 'vonage-sms', 'replies'],
  })
  const sent = await notifications.send({
    idempotencyKey: 'vonage-reply-one',
    to: { subjectId: 'user-1', phone: '+15555550199' },
    category: 'transactional',
    channels: ['sms'],
    inline: { body: 'Can you confirm?' },
    expectsReply: true,
  })
  const rawBody = new URLSearchParams({
    messageId: 'vonage_reply_1',
    msisdn: '15555550199',
    to: 'NotiVora',
    text: 'Confirmed.',
  }).toString()
  const response = await handler(
    new Request('http://notivora.local/notivora/webhooks/vonage', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        authorization: `Bearer ${signVonageRequest({ apiSecret: 'vonage_test_helper_secret', rawBody })}`,
      },
      body: rawBody,
    }),
  )
  assert.equal(response.status, 200)
  assert.equal(replies.calls.length, 1)
  assert.equal(replies.calls[0]?.correlation, 'latest_open_window')
  assert.equal(replies.calls[0]?.notificationId, sent.notificationId)
})
