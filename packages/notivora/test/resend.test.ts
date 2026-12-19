import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import type { Clock } from '../dist/clock.js'
import { createNotivora } from '../dist/server/index.js'
import { createNotivoraWithOptions } from '../dist/server/create.js'
import { defineTemplates } from '../dist/server/index.js'
import { createNotivoraForTests, createResendFakeFetch } from '../dist/testing/index.js'
import { openDriver, sqliteMemoryUrl } from '../dist/storage/driver.js'

const FEATURES = ['in-app', 'resend', 'templates'] as const
const PLANTED = 're_live_planted_secret_key_do_not_leak'

const templates = defineTemplates({
  'invoice-paid': {
    defaultLocale: 'en',
    data: {} as { invoiceId: string },
    channels: {
      email: { subject: 'Invoice {{invoiceId}}', text: 'Paid {{invoiceId}}', html: '<p>{{invoiceId}}</p>' },
      inApp: { title: 'Invoice {{invoiceId}}', body: 'Paid {{invoiceId}}' },
    },
  },
})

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

test('a rendered template posts once to Resend and replay does not post again', async () => {
  const { notifications, resend, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
    templates,
  })
  const first = await notifications.send({
    idempotencyKey: 'resend-once',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    template: 'invoice-paid',
    data: { invoiceId: 'inv_1' },
  })
  assert.equal(first.status, 'sent')
  assert.equal(first.deliveries[0]?.status, 'sent')
  assert.equal(resend.requests.length, 1)
  assert.equal(resend.requests[0]?.url, 'https://api.resend.com/emails')
  assert.equal(resend.requests[0]?.authorization, 'Bearer re_test_helper')
  assert.equal(resend.requests[0]?.body.subject, 'Invoice inv_1')
  assert.equal(resend.requests[0]?.body.text, 'Paid inv_1')
  assert.equal(resend.requests[0]?.body.html, '<p>inv_1</p>')
  assert.equal(resend.requests[0]?.body.from, 'noreply@notivora.test')
  assert.equal(resend.requests[0]?.body.to, 'a@example.com')
  assert.equal('html' in (resend.requests[0]?.body ?? {}), true)

  const replay = await notifications.send({
    idempotencyKey: 'resend-once',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    template: 'invoice-paid',
    data: { invoiceId: 'inv_2' },
  })
  assert.equal(replay.notificationId, first.notificationId)
  assert.equal(resend.requests.length, 1)

  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ provider_message_id: string | null; status: string }>(
      'SELECT provider_message_id, status FROM notivora_deliveries WHERE notification_id = ?',
      [first.notificationId],
    )
    assert.equal(row?.status, 'sent')
    assert.equal(row?.provider_message_id, 're_1')
  } finally {
    await driver.close()
  }
})

test('a fake 500 retries after backoff and posts again', async () => {
  const clock = createClock()
  let calls = 0
  const requests: string[] = []
  const fetchImpl = async (url: string) => {
    calls += 1
    requests.push(url)
    if (calls === 1) {
      return new Response(JSON.stringify({ message: 'unavailable' }), { status: 500 })
    }
    return new Response(JSON.stringify({ id: 're_1' }), { status: 200 })
  }
  const { notifications } = await createNotivoraForTests({
    features: [...FEATURES],
    templates,
    clock,
    fetch: fetchImpl,
  })
  const sent = await notifications.send({
    idempotencyKey: 'resend-500',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    template: 'invoice-paid',
    data: { invoiceId: 'inv_1' },
  })
  assert.equal(sent.status, 'queued')
  assert.equal(calls, 1)

  clock.advance(60_000)
  const retried = await notifications.dispatch()
  assert.equal(calls, 2)
  assert.equal(requests.length, 2)
  assert.equal(retried.sent, 1)
})

test('a thrown fetch retries after backoff and posts again', async () => {
  const clock = createClock()
  let calls = 0
  const fetchImpl = async () => {
    calls += 1
    if (calls === 1) throw new Error('network down')
    return new Response(JSON.stringify({ id: 're_1' }), { status: 200 })
  }
  const { notifications } = await createNotivoraForTests({
    features: [...FEATURES],
    templates,
    clock,
    fetch: fetchImpl,
  })
  const sent = await notifications.send({
    idempotencyKey: 'resend-throw',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    template: 'invoice-paid',
    data: { invoiceId: 'inv_1' },
  })
  assert.equal(sent.status, 'queued')
  assert.equal(calls, 1)

  clock.advance(60_000)
  const retried = await notifications.dispatch()
  assert.equal(calls, 2)
  assert.equal(retried.sent, 1)
})

test('a fake 422 fails the delivery and dispatch does not retry', async () => {
  const fake = createResendFakeFetch({
    status: 422,
    body: { name: 'validation_error', message: 'invalid' },
  })
  const { notifications, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
    templates,
    fetch: fake.fetch,
  })
  const sent = await notifications.send({
    idempotencyKey: 'resend-422',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    template: 'invoice-paid',
    data: { invoiceId: 'inv_1' },
  })
  assert.equal(sent.deliveries[0]?.status, 'failed')
  assert.equal(fake.requests.length, 1)

  await notifications.dispatch()
  assert.equal(fake.requests.length, 1)
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ status: string; last_error_code: string | null; attempts: number }>(
      'SELECT status, last_error_code, attempts FROM notivora_deliveries WHERE notification_id = ?',
      [sent.notificationId],
    )
    assert.equal(row?.status, 'failed')
    assert.equal(row?.last_error_code, 'validation_error')
    assert.equal(row?.attempts, 1)
  } finally {
    await driver.close()
  }
})

test('doctor JSON reports resendConfigured and never prints the key', async () => {
  await withEnv(
    {
      NOTIVORA_RESEND_API_KEY: PLANTED,
      NOTIVORA_EMAIL_FROM: 'noreply@example.com',
    },
    async () => {
      const client = createNotivora({
        databaseUrl: sqliteMemoryUrl(`doctor-resend-${Date.now()}`),
        features: [...FEATURES],
      })
      await client.migrate()
      const report = await client.doctor()
      assert.equal(report.resendConfigured, true)
      assert.equal(JSON.stringify(report).includes(PLANTED), false)
    },
  )
})

test('preset inbox does not require the Resend key and doctor stays ok', async () => {
  await withEnv({ NOTIVORA_RESEND_API_KEY: undefined, NOTIVORA_EMAIL_FROM: undefined }, async () => {
    const { notifications } = await createNotivoraForTests({ features: 'inbox' })
    const report = await notifications.doctor()
    assert.equal(report.ok, true)
    assert.equal(report.resendConfigured, false)
  })
})

test('a missing workspace key does not use another workspace key', async () => {
  const workspaceKey = 're_workspace_b_only_key'
  await withEnv(
    {
      NOTIVORA_CONFIG_SECRET: 'notivora-config-secret-for-tests',
      NOTIVORA_RESEND_API_KEY: undefined,
      NOTIVORA_EMAIL_FROM: undefined,
    },
    async () => {
      const fake = createResendFakeFetch()
      const client = createNotivora({
        databaseUrl: sqliteMemoryUrl(`resend-tenant-${Date.now()}`),
        features: [...FEATURES],
        templates,
        fetch: fake.fetch,
      })
      await client.migrate()
      await client.config.setSecret({
        provider: 'resend',
        tenantId: 'ten_b',
        values: {
          NOTIVORA_RESEND_API_KEY: workspaceKey,
          NOTIVORA_EMAIL_FROM: 'b@example.com',
        },
        actorSubjectId: 'admin-1',
      })
      await assert.rejects(
        () =>
          client.send({
            idempotencyKey: 'resend-tenant-a',
            tenantId: 'ten_a',
            to: { subjectId: 'user-1', email: 'a@example.com' },
            category: 'transactional',
            channels: ['email'],
            template: 'invoice-paid',
            data: { invoiceId: 'inv_1' },
          }),
        (error: unknown) => error instanceof Error && 'code' in error && error.code === 'PROVIDER_NOT_CONFIGURED',
      )
      assert.equal(fake.requests.length, 0)

      const sent = await client.send({
        idempotencyKey: 'resend-tenant-b',
        tenantId: 'ten_b',
        to: { subjectId: 'user-1', email: 'a@example.com' },
        category: 'transactional',
        channels: ['email'],
        template: 'invoice-paid',
        data: { invoiceId: 'inv_1' },
      })
      assert.equal(sent.status, 'sent')
      assert.equal(fake.requests.length, 1)
      assert.equal(fake.requests[0]?.authorization, `Bearer ${workspaceKey}`)
      assert.equal(fake.requests[0]?.body.from, 'b@example.com')
    },
  )
})

test('createNotivora does not throw when resend is selected and the key is empty', async () => {
  await withEnv({ NOTIVORA_RESEND_API_KEY: undefined, NOTIVORA_EMAIL_FROM: undefined }, async () => {
    const client = createNotivora({
      databaseUrl: sqliteMemoryUrl(`resend-construct-${Date.now()}`),
      features: [...FEATURES],
    })
    assert.deepEqual(client.features.includes('resend'), true)
  })
})

test('a 4xx body without a code stores PROVIDER_REJECTED', async () => {
  const fake = createResendFakeFetch({
    status: 400,
    body: { message: 'invalid' },
  })
  const { notifications, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
    templates,
    fetch: fake.fetch,
  })
  const sent = await notifications.send({
    idempotencyKey: 'resend-400',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    template: 'invoice-paid',
    data: { invoiceId: 'inv_1' },
  })
  assert.equal(sent.deliveries[0]?.status, 'failed')
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ last_error_code: string | null }>(
      'SELECT last_error_code FROM notivora_deliveries WHERE notification_id = ?',
      [sent.notificationId],
    )
    assert.equal(row?.last_error_code, 'PROVIDER_REJECTED')
  } finally {
    await driver.close()
  }
})

test('the helper posts with its own key even when the host env has another key', async () => {
  await withEnv(
    {
      NOTIVORA_RESEND_API_KEY: PLANTED,
      NOTIVORA_EMAIL_FROM: 'host@example.com',
    },
    async () => {
      const { notifications, resend } = await createNotivoraForTests({
        features: [...FEATURES],
        templates,
      })
      await notifications.send({
        idempotencyKey: 'resend-helper-env',
        to: { subjectId: 'user-1', email: 'a@example.com' },
        category: 'transactional',
        channels: ['email'],
        template: 'invoice-paid',
        data: { invoiceId: 'inv_1' },
      })
      assert.equal(resend.requests[0]?.authorization, 'Bearer re_test_helper')
      assert.equal(resend.requests[0]?.body.from, 'noreply@notivora.test')
      assert.equal(JSON.stringify(resend.requests).includes(PLANTED), false)
    },
  )
})

test('transactional email posts List-Unsubscribe headers to Resend', async () => {
  const { notifications, resend } = await createNotivoraForTests({
    features: ['in-app', 'resend', 'templates', 'preferences'],
    templates,
  })
  await notifications.send({
    idempotencyKey: 'resend-headers',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    template: 'invoice-paid',
    data: { invoiceId: 'inv_1' },
  })
  const headers = resend.requests[0]?.body.headers as Record<string, string> | undefined
  assert.equal(typeof headers?.['List-Unsubscribe'], 'string')
  assert.equal(headers?.['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click')
})

test('a provider template id is rejected before Resend is called', async () => {
  const providerTemplates = defineTemplates({
    'hosted-receipt': {
      defaultLocale: 'en',
      data: {} as { invoiceId: string },
      channels: {
        email: { providerTemplateId: 'tmpl_1' },
      },
    },
  })
  const { notifications, resend } = await createNotivoraForTests({
    features: [...FEATURES],
    templates: providerTemplates,
  })
  await assert.rejects(
    () =>
      notifications.send({
        idempotencyKey: 'resend-provider-template',
        to: { subjectId: 'user-1', email: 'a@example.com' },
        category: 'transactional',
        channels: ['email'],
        template: 'hosted-receipt',
        data: { invoiceId: 'inv_1' },
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'INVALID_INPUT',
  )
  assert.equal(resend.requests.length, 0)
})

test('CLI doctor JSON reports resendConfigured and never prints the env key', async () => {
  const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '../bin/notivora.js')
  const result = spawnSync(process.execPath, [cli, 'doctor', '--json'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      NOTIVORA_DATABASE_URL: 'sqlite::memory:',
      NOTIVORA_FEATURES: 'in-app,resend,templates',
      NOTIVORA_RESEND_API_KEY: PLANTED,
      NOTIVORA_EMAIL_FROM: 'noreply@example.com',
    },
  })
  assert.equal(result.stdout.includes(PLANTED), false)
  const report = JSON.parse(result.stdout) as { resendConfigured: boolean }
  assert.equal(report.resendConfigured, true)
})

test('a missing FROM makes doctor not ok even when the Resend key is set', async () => {
  await withEnv({ NOTIVORA_RESEND_API_KEY: PLANTED, NOTIVORA_EMAIL_FROM: undefined }, async () => {
    const client = createNotivora({
      databaseUrl: sqliteMemoryUrl(`doctor-resend-from-${Date.now()}`),
      features: [...FEATURES],
    })
    await client.migrate()
    const report = await client.doctor()
    assert.equal(report.ok, false)
    assert.equal(report.resendConfigured, true)
    assert.equal(JSON.stringify(report).includes(PLANTED), false)
  })
})

test('a 4xx code that echoes the API key is not stored', async () => {
  const fake = createResendFakeFetch({
    status: 401,
    body: { name: PLANTED, message: `unauthorized ${PLANTED}` },
  })
  const databaseUrl = sqliteMemoryUrl(`resend-echo-${Date.now()}`)
  const client = createNotivoraWithOptions({
    databaseUrl,
    features: [...FEATURES],
    templates,
    fetch: fake.fetch,
    resendFallback: { apiKey: PLANTED, from: 'noreply@notivora.test' },
    resendIncludeEnv: false,
  })
  await client.migrate()
  const sent = await client.send({
    idempotencyKey: 'resend-echo',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    template: 'invoice-paid',
    data: { invoiceId: 'inv_1' },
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

test('an empty Resend key makes doctor not ok when resend is selected', async () => {
  await withEnv({ NOTIVORA_RESEND_API_KEY: undefined, NOTIVORA_EMAIL_FROM: undefined }, async () => {
    const client = createNotivora({
      databaseUrl: sqliteMemoryUrl(`doctor-resend-missing-${Date.now()}`),
      features: [...FEATURES],
    })
    await client.migrate()
    const report = await client.doctor()
    assert.equal(report.ok, false)
    assert.equal(report.resendConfigured, false)
  })
})
