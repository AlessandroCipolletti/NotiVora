import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import type { Clock } from '../dist/clock.js'
import { createNotivora, defineTemplates } from '../dist/server/index.js'
import { createNotivoraWithOptions } from '../dist/server/create.js'
import { FeatureSelectionError } from '../dist/features/registry.js'
import { createNotivoraForTests, createTwilioFakeFetch } from '../dist/testing/index.js'
import { openDriver, sqliteMemoryUrl } from '../dist/storage/driver.js'
import { listNotivoraTables, migrate } from '../dist/storage/migrate.js'

const FEATURES = ['in-app', 'twilio-sms'] as const
const PLANTED = 'twilio_live_planted_auth_token_do_not_leak'
const SID = 'ACplantedaccountsid'
const FROM = '+15555550100'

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

test('a fake fetch records To and Body and the delivery is sent', async () => {
  const { notifications, twilio, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const sent = await notifications.send({
    idempotencyKey: 'twilio-once',
    to: { subjectId: 'user-1', phone: '+15555550199' },
    category: 'transactional',
    channels: ['sms'],
    inline: { body: 'Invoice inv_1 is paid.' },
  })
  assert.equal(sent.status, 'sent')
  assert.equal(sent.deliveries[0]?.status, 'sent')
  assert.equal(twilio.requests.length, 1)
  assert.equal(twilio.requests[0]?.url, 'https://api.twilio.com/2010-04-01/Accounts/ACtesthelper/Messages.json')
  assert.equal(twilio.requests[0]?.to, '+15555550199')
  assert.equal(twilio.requests[0]?.from, '+15555550100')
  assert.equal(twilio.requests[0]?.body, 'Invoice inv_1 is paid.')
  assert.equal(
    twilio.requests[0]?.authorization,
    `Basic ${Buffer.from('ACtesthelper:twilio_test_helper_token').toString('base64')}`,
  )

  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ provider_message_id: string | null; status: string }>(
      'SELECT provider_message_id, status FROM notivora_deliveries WHERE notification_id = ?',
      [sent.notificationId],
    )
    assert.equal(row?.status, 'sent')
    assert.equal(row?.provider_message_id, 'SM_1')
  } finally {
    await driver.close()
  }
})

test('replay does not POST', async () => {
  const { notifications, twilio } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const first = await notifications.send({
    idempotencyKey: 'twilio-replay',
    to: { subjectId: 'user-1', phone: '+15555550199' },
    category: 'transactional',
    channels: ['sms'],
    inline: { body: 'First' },
  })
  const replay = await notifications.send({
    idempotencyKey: 'twilio-replay',
    to: { subjectId: 'user-1', phone: '+15555550199' },
    category: 'transactional',
    channels: ['sms'],
    inline: { body: 'Second' },
  })
  assert.equal(replay.notificationId, first.notificationId)
  assert.equal(twilio.requests.length, 1)
})

test('missing phone with in-app still creates the in-app delivery and reports ADDRESS_MISSING for sms', async () => {
  const { notifications, twilio, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const sent = await notifications.send({
    idempotencyKey: 'twilio-missing-phone',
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
  assert.equal(twilio.requests.length, 0)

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

test('resolveRecipient can fill a missing phone', async () => {
  const { notifications, twilio } = await createNotivoraForTests({
    features: [...FEATURES],
    resolveRecipient: async (subjectId) => ({ subjectId, phone: '+15555550177' }),
  })
  const sent = await notifications.send({
    idempotencyKey: 'twilio-resolve-phone',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['sms'],
    inline: { body: 'Filled' },
  })
  assert.equal(sent.status, 'sent')
  assert.equal(twilio.requests[0]?.to, '+15555550177')
})

test('doctor JSON reports twilioConfigured and never prints the auth token', async () => {
  await withEnv(
    {
      NOTIVORA_TWILIO_ACCOUNT_SID: SID,
      NOTIVORA_TWILIO_AUTH_TOKEN: PLANTED,
      NOTIVORA_TWILIO_SMS_FROM: FROM,
    },
    async () => {
      const client = createNotivora({
        databaseUrl: sqliteMemoryUrl(`doctor-twilio-${Date.now()}`),
        features: [...FEATURES],
      })
      await client.migrate()
      const report = await client.doctor()
      assert.equal(report.twilioConfigured, true)
      assert.equal(JSON.stringify(report).includes(PLANTED), false)
    },
  )
})

test('features telegram does not require Twilio env and doctor stays ok', async () => {
  await withEnv(
    {
      NOTIVORA_TWILIO_ACCOUNT_SID: undefined,
      NOTIVORA_TWILIO_AUTH_TOKEN: undefined,
      NOTIVORA_TWILIO_SMS_FROM: undefined,
      NOTIVORA_TELEGRAM_BOT_TOKEN: 'telegram-test-token',
      NOTIVORA_TELEGRAM_WEBHOOK_SECRET: 'telegram-test-secret',
      NOTIVORA_TELEGRAM_BOT_USERNAME: 'notivora_test_bot',
    },
    async () => {
      const client = createNotivora({
        databaseUrl: sqliteMemoryUrl(`doctor-telegram-${Date.now()}`),
        features: 'telegram',
      })
      await client.migrate()
      const report = await client.doctor()
      assert.equal(report.ok, true)
      assert.equal(report.twilioConfigured, false)
    },
  )
})

test('the Twilio webhook is mounted and rejects a missing signature', async () => {
  const { handler } = await createNotivoraForTests({ features: [...FEATURES] })
  const response = await handler(
    new Request('http://notivora.local/notivora/webhooks/twilio', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'Body=hi',
    }),
  )
  assert.equal(response.status, 401)
  assert.deepEqual(await response.json(), { code: 'INBOUND_SIGNATURE_INVALID' })
})

test('the Twilio webhook returns 404 when twilio-sms is not selected', async () => {
  const { handler } = await createNotivoraForTests({ features: 'inbox' })
  const response = await handler(
    new Request('http://notivora.local/notivora/webhooks/twilio', {
      method: 'POST',
      body: 'Body=hi',
    }),
  )
  assert.equal(response.status, 404)
})

test('selecting twilio-sms migrates suppressions and provider events', async () => {
  const databaseUrl = sqliteMemoryUrl(`twilio-migrate-${Date.now()}`)
  await migrate({ databaseUrl, features: ['twilio-sms'] })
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
    return new Response(JSON.stringify({ sid: 'SM_1' }), { status: 201 })
  }
  const { notifications } = await createNotivoraForTests({
    features: [...FEATURES],
    clock,
    fetch: fetchImpl,
  })
  const sent = await notifications.send({
    idempotencyKey: 'twilio-500',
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

test('a fake 400 fails the delivery and dispatch does not retry', async () => {
  const fake = createTwilioFakeFetch({
    status: 400,
    body: { code: 21211, message: 'invalid' },
  })
  const { notifications, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
    fetch: fake.fetch,
  })
  const sent = await notifications.send({
    idempotencyKey: 'twilio-400',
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
    assert.equal(row?.last_error_code, '21211')
  } finally {
    await driver.close()
  }
})

test('a missing workspace token does not use another workspace token', async () => {
  const workspaceToken = 'twilio_workspace_b_only_token'
  await withEnv(
    {
      NOTIVORA_CONFIG_SECRET: 'notivora-config-secret-for-tests',
      NOTIVORA_TWILIO_ACCOUNT_SID: undefined,
      NOTIVORA_TWILIO_AUTH_TOKEN: undefined,
      NOTIVORA_TWILIO_SMS_FROM: undefined,
    },
    async () => {
      const fake = createTwilioFakeFetch()
      const client = createNotivora({
        databaseUrl: sqliteMemoryUrl(`twilio-tenant-${Date.now()}`),
        features: [...FEATURES],
        fetch: fake.fetch,
      })
      await client.migrate()
      await client.config.setSecret({
        provider: 'twilio-sms',
        tenantId: 'ten_b',
        values: {
          NOTIVORA_TWILIO_ACCOUNT_SID: 'ACworkspaceb',
          NOTIVORA_TWILIO_AUTH_TOKEN: workspaceToken,
          NOTIVORA_TWILIO_SMS_FROM: FROM,
        },
        actorSubjectId: 'admin-1',
      })
      await assert.rejects(
        () =>
          client.send({
            idempotencyKey: 'twilio-tenant-a',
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
        idempotencyKey: 'twilio-tenant-b',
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
        `Basic ${Buffer.from(`ACworkspaceb:${workspaceToken}`).toString('base64')}`,
      )
    },
  )
})

test('createNotivora does not throw when twilio-sms is selected and the token is empty', async () => {
  await withEnv(
    {
      NOTIVORA_TWILIO_ACCOUNT_SID: undefined,
      NOTIVORA_TWILIO_AUTH_TOKEN: undefined,
      NOTIVORA_TWILIO_SMS_FROM: undefined,
    },
    async () => {
      const client = createNotivora({
        databaseUrl: sqliteMemoryUrl(`twilio-construct-${Date.now()}`),
        features: [...FEATURES],
      })
      assert.equal(client.features.includes('twilio-sms'), true)
    },
  )
})

test('CLI doctor JSON reports twilioConfigured and never prints the env token', async () => {
  const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '../bin/notivora.js')
  const result = spawnSync(process.execPath, [cli, 'doctor', '--json'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      NOTIVORA_DATABASE_URL: 'sqlite::memory:',
      NOTIVORA_FEATURES: 'in-app,twilio-sms',
      NOTIVORA_TWILIO_ACCOUNT_SID: SID,
      NOTIVORA_TWILIO_AUTH_TOKEN: PLANTED,
      NOTIVORA_TWILIO_SMS_FROM: FROM,
    },
  })
  assert.equal(result.stdout.includes(PLANTED), false)
  const report = JSON.parse(result.stdout) as { twilioConfigured: boolean }
  assert.equal(report.twilioConfigured, true)
})

test('replay of a missing phone still reports ADDRESS_MISSING', async () => {
  const { notifications, twilio } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const first = await notifications.send({
    idempotencyKey: 'twilio-missing-replay',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app', 'sms'],
    inline: { title: 'Hello', body: 'World' },
  })
  const replay = await notifications.send({
    idempotencyKey: 'twilio-missing-replay',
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
  assert.equal(twilio.requests.length, 0)
})

test('SMS-only send with a missing phone skips SMS and does not POST', async () => {
  const { notifications, twilio, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const sent = await notifications.send({
    idempotencyKey: 'twilio-sms-only-missing',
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
  assert.equal(twilio.requests.length, 0)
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
  const { notifications, twilio } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const sent = await notifications.send({
    idempotencyKey: 'twilio-blank-phone',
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
  assert.equal(twilio.requests.length, 0)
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
  const { notifications, twilio } = await createNotivoraForTests({
    features: ['in-app', 'twilio-sms', 'templates'],
    templates,
  })
  const sent = await notifications.send({
    idempotencyKey: 'twilio-template',
    to: { subjectId: 'user-1', phone: '+15555550199' },
    category: 'transactional',
    channels: ['sms'],
    template: 'invoice-paid',
    data: { invoiceId: 'inv_1' },
  })
  assert.equal(sent.status, 'sent')
  assert.equal(twilio.requests[0]?.body, 'Invoice inv_1 is paid.')
})

test('send data cannot override From', async () => {
  const { notifications, twilio } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  await notifications.send({
    idempotencyKey: 'twilio-from-locked',
    to: { subjectId: 'user-1', phone: '+15555550199' },
    category: 'transactional',
    channels: ['sms'],
    inline: { body: 'Hello' },
    data: { from: '+15555550999' },
  })
  assert.equal(twilio.requests[0]?.from, '+15555550100')
})

test('an audience recipient without a phone skips SMS for that person only', async () => {
  const { notifications, twilio } = await createNotivoraForTests({
    features: ['in-app', 'twilio-sms', 'audiences'],
    resolveTenantRecipients: async () => [
      { subjectId: 'user-1', role: 'member', phone: '+15555550111' },
      { subjectId: 'user-2', role: 'member' },
    ],
  })
  const sent = await notifications.send({
    idempotencyKey: 'twilio-audience-phone',
    tenantId: 'tenant-1',
    audience: { roles: ['member'], exceptActor: false },
    category: 'product',
    channels: ['sms'],
    inline: { body: 'Shared' },
  })
  assert.equal(twilio.requests.length, 1)
  assert.equal(twilio.requests[0]?.to, '+15555550111')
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

test('preset inbox does not require Twilio env and doctor stays ok', async () => {
  await withEnv(
    {
      NOTIVORA_TWILIO_ACCOUNT_SID: undefined,
      NOTIVORA_TWILIO_AUTH_TOKEN: undefined,
      NOTIVORA_TWILIO_SMS_FROM: undefined,
    },
    async () => {
      const { notifications } = await createNotivoraForTests({ features: 'inbox' })
      const report = await notifications.doctor()
      assert.equal(report.ok, true)
      assert.equal(report.twilioConfigured, false)
    },
  )
})

test('an empty Twilio token makes doctor not ok when twilio-sms is selected', async () => {
  await withEnv(
    {
      NOTIVORA_TWILIO_ACCOUNT_SID: SID,
      NOTIVORA_TWILIO_AUTH_TOKEN: undefined,
      NOTIVORA_TWILIO_SMS_FROM: FROM,
    },
    async () => {
      const client = createNotivora({
        databaseUrl: sqliteMemoryUrl(`doctor-twilio-missing-${Date.now()}`),
        features: [...FEATURES],
      })
      await client.migrate()
      const report = await client.doctor()
      assert.equal(report.ok, false)
      assert.equal(report.twilioConfigured, false)
    },
  )
})

test('a missing FROM makes doctor not ok even when the Twilio token is set', async () => {
  await withEnv(
    {
      NOTIVORA_TWILIO_ACCOUNT_SID: SID,
      NOTIVORA_TWILIO_AUTH_TOKEN: PLANTED,
      NOTIVORA_TWILIO_SMS_FROM: undefined,
    },
    async () => {
      const client = createNotivora({
        databaseUrl: sqliteMemoryUrl(`doctor-twilio-from-${Date.now()}`),
        features: [...FEATURES],
      })
      await client.migrate()
      const report = await client.doctor()
      assert.equal(report.ok, false)
      assert.equal(JSON.stringify(report).includes(PLANTED), false)
    },
  )
})

test('config.get reports twilio-sms configured and never returns the token', async () => {
  await withEnv(
    {
      NOTIVORA_CONFIG_SECRET: 'notivora-config-secret-for-tests',
      NOTIVORA_TWILIO_ACCOUNT_SID: undefined,
      NOTIVORA_TWILIO_AUTH_TOKEN: undefined,
      NOTIVORA_TWILIO_SMS_FROM: undefined,
    },
    async () => {
      const client = createNotivora({
        databaseUrl: sqliteMemoryUrl(`twilio-config-${Date.now()}`),
        features: [...FEATURES],
      })
      await client.migrate()
      await client.config.setSecret({
        provider: 'twilio-sms',
        values: {
          NOTIVORA_TWILIO_ACCOUNT_SID: SID,
          NOTIVORA_TWILIO_AUTH_TOKEN: PLANTED,
          NOTIVORA_TWILIO_SMS_FROM: FROM,
        },
        actorSubjectId: 'admin-1',
      })
      const result = await client.config.get()
      const json = JSON.stringify(result)
      assert.equal(result.providers.some((provider) => provider.id === 'twilio-sms' && provider.configured), true)
      assert.equal(json.includes(PLANTED), false)
    },
  )
})

test('the helper posts with its own token even when the host env has another token', async () => {
  await withEnv(
    {
      NOTIVORA_TWILIO_ACCOUNT_SID: SID,
      NOTIVORA_TWILIO_AUTH_TOKEN: PLANTED,
      NOTIVORA_TWILIO_SMS_FROM: '+15555550999',
    },
    async () => {
      const { notifications, twilio } = await createNotivoraForTests({
        features: [...FEATURES],
      })
      await notifications.send({
        idempotencyKey: 'twilio-helper-env',
        to: { subjectId: 'user-1', phone: '+15555550199' },
        category: 'transactional',
        channels: ['sms'],
        inline: { body: 'Hello' },
      })
      assert.equal(
        twilio.requests[0]?.authorization,
        `Basic ${Buffer.from('ACtesthelper:twilio_test_helper_token').toString('base64')}`,
      )
      assert.equal(twilio.requests[0]?.from, '+15555550100')
      assert.equal(JSON.stringify(twilio.requests).includes(PLANTED), false)
    },
  )
})

test('a 4xx body that echoes the auth token is stored as PROVIDER_REJECTED', async () => {
  const fake = createTwilioFakeFetch({
    status: 401,
    body: { code: PLANTED, message: `unauthorized ${PLANTED}` },
  })
  const databaseUrl = sqliteMemoryUrl(`twilio-echo-${Date.now()}`)
  const client = createNotivoraWithOptions({
    databaseUrl,
    features: [...FEATURES],
    fetch: fake.fetch,
    twilioFallback: { accountSid: SID, authToken: PLANTED, from: FROM },
    twilioIncludeEnv: false,
  })
  await client.migrate()
  const sent = await client.send({
    idempotencyKey: 'twilio-echo',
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
    return new Response(JSON.stringify({ sid: 'SM_1' }), { status: 201 })
  }
  const { notifications } = await createNotivoraForTests({
    features: [...FEATURES],
    clock,
    fetch: fetchImpl,
  })
  const sent = await notifications.send({
    idempotencyKey: 'twilio-throw',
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

test('production SMS send throws PROVIDER_NOT_CONFIGURED when the token is empty', async () => {
  await withEnv(
    {
      NOTIVORA_TWILIO_ACCOUNT_SID: undefined,
      NOTIVORA_TWILIO_AUTH_TOKEN: undefined,
      NOTIVORA_TWILIO_SMS_FROM: undefined,
    },
    async () => {
      const client = createNotivora({
        databaseUrl: sqliteMemoryUrl(`twilio-unconfigured-${Date.now()}`),
        features: [...FEATURES],
      })
      await client.migrate()
      await assert.rejects(
        () =>
          client.send({
            idempotencyKey: 'twilio-unconfigured',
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

test('createNotivora twilio-sms,vonage-sms throws PROVIDER_GROUP_CONFLICT', () => {
  assert.throws(
    () =>
      createNotivora({
        databaseUrl: 'postgres://notivora-must-not-open.invalid/db',
        features: 'twilio-sms,vonage-sms',
      }),
    (error: unknown) => error instanceof FeatureSelectionError && error.code === 'PROVIDER_GROUP_CONFLICT',
  )
})

test('createNotivoraWithOptions posts through the injected fetch', async () => {
  const fake = createTwilioFakeFetch()
  const client = createNotivoraWithOptions({
    databaseUrl: sqliteMemoryUrl(`twilio-options-${Date.now()}`),
    features: [...FEATURES],
    fetch: fake.fetch,
    twilioFallback: {
      accountSid: 'ACoptions',
      authToken: 'options-token',
      from: FROM,
    },
    twilioIncludeEnv: false,
  })
  await client.migrate()
  const sent = await client.send({
    idempotencyKey: 'twilio-options',
    to: { subjectId: 'user-1', phone: '+15555550199' },
    category: 'transactional',
    channels: ['sms'],
    inline: { body: 'Options' },
  })
  assert.equal(sent.status, 'sent')
  assert.equal(fake.requests.length, 1)
  assert.equal(fake.requests[0]?.from, FROM)
})

test('an empty Twilio SID makes doctor not ok when twilio-sms is selected', async () => {
  await withEnv(
    {
      NOTIVORA_TWILIO_ACCOUNT_SID: undefined,
      NOTIVORA_TWILIO_AUTH_TOKEN: PLANTED,
      NOTIVORA_TWILIO_SMS_FROM: FROM,
    },
    async () => {
      const client = createNotivora({
        databaseUrl: sqliteMemoryUrl(`doctor-twilio-sid-${Date.now()}`),
        features: [...FEATURES],
      })
      await client.migrate()
      const report = await client.doctor()
      assert.equal(report.ok, false)
      assert.equal(report.twilioConfigured, false)
      assert.equal(JSON.stringify(report).includes(PLANTED), false)
    },
  )
})

test('an install Twilio secret is used when the workspace has none', async () => {
  const installToken = 'twilio_install_only_token'
  await withEnv(
    {
      NOTIVORA_CONFIG_SECRET: 'notivora-config-secret-for-tests',
      NOTIVORA_TWILIO_ACCOUNT_SID: undefined,
      NOTIVORA_TWILIO_AUTH_TOKEN: undefined,
      NOTIVORA_TWILIO_SMS_FROM: undefined,
    },
    async () => {
      const fake = createTwilioFakeFetch()
      const client = createNotivora({
        databaseUrl: sqliteMemoryUrl(`twilio-install-${Date.now()}`),
        features: [...FEATURES],
        fetch: fake.fetch,
      })
      await client.migrate()
      await client.config.setSecret({
        provider: 'twilio-sms',
        values: {
          NOTIVORA_TWILIO_ACCOUNT_SID: 'ACinstall',
          NOTIVORA_TWILIO_AUTH_TOKEN: installToken,
          NOTIVORA_TWILIO_SMS_FROM: FROM,
        },
        actorSubjectId: 'admin-1',
      })
      const sent = await client.send({
        idempotencyKey: 'twilio-install',
        tenantId: 'ten_a',
        to: { subjectId: 'user-1', phone: '+15555550199' },
        category: 'transactional',
        channels: ['sms'],
        inline: { body: 'Hello' },
      })
      assert.equal(sent.status, 'sent')
      assert.equal(
        fake.requests[0]?.authorization,
        `Basic ${Buffer.from(`ACinstall:${installToken}`).toString('base64')}`,
      )
    },
  )
})

test('the notivora package does not depend on twilio', () => {
  const pkg = JSON.parse(
    readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../package.json'), 'utf8'),
  ) as { dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> }
  assert.equal(pkg.dependencies?.twilio, undefined)
  assert.equal(pkg.optionalDependencies?.twilio, undefined)
})
