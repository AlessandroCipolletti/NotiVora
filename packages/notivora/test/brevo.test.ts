import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { FEATURES, FeatureSelectionError, resolveFeatureSelection } from '../dist/features/registry.js'
import { createNotivora, defineTemplates } from '../dist/server/index.js'
import { createNotivoraWithOptions } from '../dist/server/create.js'
import type { Clock } from '../dist/clock.js'
import { createBrevoFakeFetch, createNotivoraForTests } from '../dist/testing/index.js'
import { listNotivoraTables, migrate } from '../dist/storage/migrate.js'
import { openDriver, sqliteMemoryUrl } from '../dist/storage/driver.js'

const FEATURES_BREVO = ['in-app', 'brevo', 'templates'] as const
const PLANTED = 'xkeysib-planted-brevo-secret-do-not-leak'

const templates = defineTemplates({
  'invoice-paid': {
    defaultLocale: 'en',
    data: {} as { invoiceId: string },
    channels: {
      email: { providerTemplateId: '12' },
      inApp: { title: 'Invoice {{invoiceId}}', body: 'Paid {{invoiceId}}' },
    },
  },
})

const inlineTemplates = defineTemplates({
  'invoice-paid': {
    defaultLocale: 'en',
    data: {} as { invoiceId: string },
    channels: {
      email: { subject: 'Invoice {{invoiceId}}', text: 'Paid {{invoiceId}}' },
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

test('a provider template posts templateId and params and does not post htmlContent', async () => {
  const { notifications, brevo, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_BREVO],
    templates,
  })
  const first = await notifications.send({
    idempotencyKey: 'brevo-once',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    template: 'invoice-paid',
    data: { invoiceId: 'inv_1' },
  })
  assert.equal(first.status, 'sent')
  assert.equal(first.deliveries[0]?.status, 'sent')
  assert.equal(brevo.requests.length, 1)
  assert.equal(brevo.requests[0]?.url, 'https://api.brevo.com/v3/smtp/email')
  assert.equal(brevo.requests[0]?.apiKey, 'brevo_test_helper')
  assert.equal(brevo.requests[0]?.body.templateId, 12)
  assert.deepEqual(brevo.requests[0]?.body.params, { invoiceId: 'inv_1' })
  assert.equal('htmlContent' in (brevo.requests[0]?.body ?? {}), false)
  assert.equal('textContent' in (brevo.requests[0]?.body ?? {}), false)
  assert.deepEqual(brevo.requests[0]?.body.sender, { email: 'noreply@notivora.test' })
  assert.deepEqual(brevo.requests[0]?.body.to, [{ email: 'a@example.com' }])

  const replay = await notifications.send({
    idempotencyKey: 'brevo-once',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    template: 'invoice-paid',
    data: { invoiceId: 'inv_2' },
  })
  assert.equal(replay.notificationId, first.notificationId)
  assert.equal(brevo.requests.length, 1)

  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ provider_message_id: string | null; status: string }>(
      'SELECT provider_message_id, status FROM notivora_deliveries WHERE notification_id = ?',
      [first.notificationId],
    )
    assert.equal(row?.status, 'sent')
    assert.equal(row?.provider_message_id, '<brevo_1@smtp-relay.mailin.fr>')
  } finally {
    await driver.close()
  }
})

test('inline email copy throws TEMPLATE_DATA_INVALID and does not call fetch', async () => {
  const { notifications, brevo } = await createNotivoraForTests({
    features: [...FEATURES_BREVO],
    templates: inlineTemplates,
  })
  await assert.rejects(
    () =>
      notifications.send({
        idempotencyKey: 'brevo-inline',
        to: { subjectId: 'user-1', email: 'a@example.com' },
        category: 'transactional',
        channels: ['email'],
        template: 'invoice-paid',
        data: { invoiceId: 'inv_1' },
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'TEMPLATE_DATA_INVALID',
  )
  assert.equal(brevo.requests.length, 0)
})

test('send with inline copy throws TEMPLATE_DATA_INVALID and does not call fetch', async () => {
  const { notifications, brevo } = await createNotivoraForTests({
    features: [...FEATURES_BREVO],
  })
  await assert.rejects(
    () =>
      notifications.send({
        idempotencyKey: 'brevo-inline-send',
        to: { subjectId: 'user-1', email: 'a@example.com' },
        category: 'transactional',
        channels: ['email'],
        inline: { title: 'Invoice', body: 'Paid' },
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'TEMPLATE_DATA_INVALID',
  )
  assert.equal(brevo.requests.length, 0)
})

test('a fake 500 retries after backoff and posts again', async () => {
  const clock = createClock()
  let calls = 0
  const fetchImpl = async () => {
    calls += 1
    if (calls === 1) {
      return new Response(JSON.stringify({ message: 'unavailable' }), { status: 500 })
    }
    return new Response(JSON.stringify({ messageId: '<brevo_1@smtp-relay.mailin.fr>' }), { status: 200 })
  }
  const { notifications } = await createNotivoraForTests({
    features: [...FEATURES_BREVO],
    templates,
    clock,
    fetch: fetchImpl,
  })
  const sent = await notifications.send({
    idempotencyKey: 'brevo-500',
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

test('a thrown fetch retries after backoff and posts again', async () => {
  const clock = createClock()
  let calls = 0
  const fetchImpl = async () => {
    calls += 1
    if (calls === 1) throw new Error('network down')
    return new Response(JSON.stringify({ messageId: '<brevo_1@smtp-relay.mailin.fr>' }), { status: 200 })
  }
  const { notifications } = await createNotivoraForTests({
    features: [...FEATURES_BREVO],
    templates,
    clock,
    fetch: fetchImpl,
  })
  const sent = await notifications.send({
    idempotencyKey: 'brevo-throw',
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

test('a fake 400 fails the delivery and dispatch does not retry', async () => {
  const fake = createBrevoFakeFetch({
    status: 400,
    body: { code: 'invalid_parameter', message: 'invalid' },
  })
  const { notifications, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_BREVO],
    templates,
    fetch: fake.fetch,
  })
  const sent = await notifications.send({
    idempotencyKey: 'brevo-400',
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
    assert.equal(row?.last_error_code, 'invalid_parameter')
    assert.equal(row?.attempts, 1)
  } finally {
    await driver.close()
  }
})

test('doctor JSON reports brevoConfigured and never prints the key', async () => {
  await withEnv(
    {
      NOTIVORA_BREVO_API_KEY: PLANTED,
      NOTIVORA_EMAIL_FROM: 'noreply@example.com',
    },
    async () => {
      const client = createNotivora({
        databaseUrl: sqliteMemoryUrl(`doctor-brevo-${Date.now()}`),
        features: [...FEATURES_BREVO],
      })
      await client.migrate()
      const report = await client.doctor()
      assert.equal(report.brevoConfigured, true)
      assert.equal(JSON.stringify(report).includes(PLANTED), false)
    },
  )
})

test('an empty Brevo key makes doctor not ok when brevo is selected', async () => {
  await withEnv({ NOTIVORA_BREVO_API_KEY: undefined, NOTIVORA_EMAIL_FROM: undefined }, async () => {
    const client = createNotivora({
      databaseUrl: sqliteMemoryUrl(`doctor-brevo-missing-${Date.now()}`),
      features: [...FEATURES_BREVO],
    })
    await client.migrate()
    const report = await client.doctor()
    assert.equal(report.ok, false)
    assert.equal(report.brevoConfigured, false)
  })
})

test('CLI doctor JSON does not contain the test API key', async () => {
  const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '../bin/notivora.js')
  const result = spawnSync(process.execPath, [cli, 'doctor', '--json'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      NOTIVORA_DATABASE_URL: 'sqlite::memory:',
      NOTIVORA_FEATURES: 'in-app,brevo,templates',
      NOTIVORA_BREVO_API_KEY: PLANTED,
      NOTIVORA_EMAIL_FROM: 'noreply@example.com',
    },
  })
  assert.equal(result.stdout.includes(PLANTED), false)
  const report = JSON.parse(result.stdout) as { brevoConfigured: boolean }
  assert.equal(report.brevoConfigured, true)
})

test('preset inbox does not require the Brevo key and doctor stays ok', async () => {
  await withEnv({ NOTIVORA_BREVO_API_KEY: undefined, NOTIVORA_EMAIL_FROM: undefined }, async () => {
    const { notifications } = await createNotivoraForTests({ features: 'inbox' })
    const report = await notifications.doctor()
    assert.equal(report.ok, true)
    assert.equal(report.brevoConfigured, false)
  })
})

test('features brevo migrates suppressions and does not migrate provider events', async () => {
  const databaseUrl = sqliteMemoryUrl(`brevo-migrate-${Date.now()}`)
  await migrate({ databaseUrl, features: ['brevo'] })
  const driver = await openDriver(databaseUrl)
  try {
    const tables = await listNotivoraTables(driver)
    assert.equal(tables.includes('notivora_suppressions'), true)
    assert.equal(tables.includes('notivora_provider_events'), false)
  } finally {
    await driver.close()
  }
})

test('brevo is send-only and has no webhook route', () => {
  assert.equal(FEATURES.brevo.inbound, false)
  assert.deepEqual([...FEATURES.brevo.routes], [])
  assert.deepEqual([...FEATURES.brevo.tables], ['notivora_suppressions'])
})

test('features brevo,resend throws PROVIDER_GROUP_CONFLICT', () => {
  assert.throws(
    () => resolveFeatureSelection('brevo,resend'),
    (error: unknown) => error instanceof FeatureSelectionError && error.code === 'PROVIDER_GROUP_CONFLICT',
  )
})

test('createNotivora features brevo,resend throws PROVIDER_GROUP_CONFLICT', () => {
  assert.throws(
    () =>
      createNotivora({
        databaseUrl: sqliteMemoryUrl(`brevo-conflict-resend-${Date.now()}`),
        features: 'brevo,resend',
      }),
    (error: unknown) => error instanceof FeatureSelectionError && error.code === 'PROVIDER_GROUP_CONFLICT',
  )
})

test('createNotivora features brevo,smtp throws PROVIDER_GROUP_CONFLICT', () => {
  assert.throws(
    () =>
      createNotivora({
        databaseUrl: sqliteMemoryUrl(`brevo-conflict-smtp-${Date.now()}`),
        features: 'brevo,smtp',
      }),
    (error: unknown) => error instanceof FeatureSelectionError && error.code === 'PROVIDER_GROUP_CONFLICT',
  )
})

test('createNotivora features brevo,ses throws PROVIDER_GROUP_CONFLICT', () => {
  assert.throws(
    () =>
      createNotivora({
        databaseUrl: sqliteMemoryUrl(`brevo-conflict-ses-${Date.now()}`),
        features: 'brevo,ses',
      }),
    (error: unknown) => error instanceof FeatureSelectionError && error.code === 'PROVIDER_GROUP_CONFLICT',
  )
})

test('a missing workspace key does not use another workspace key', async () => {
  const workspaceKey = 'xkeysib-workspace-b-only-key'
  await withEnv(
    {
      NOTIVORA_CONFIG_SECRET: 'notivora-config-secret-for-tests',
      NOTIVORA_BREVO_API_KEY: undefined,
      NOTIVORA_EMAIL_FROM: undefined,
    },
    async () => {
      const fake = createBrevoFakeFetch()
      const client = createNotivora({
        databaseUrl: sqliteMemoryUrl(`brevo-tenant-${Date.now()}`),
        features: [...FEATURES_BREVO],
        templates,
        fetch: fake.fetch,
      })
      await client.migrate()
      await client.config.setSecret({
        provider: 'brevo',
        tenantId: 'ten_b',
        values: {
          NOTIVORA_BREVO_API_KEY: workspaceKey,
          NOTIVORA_EMAIL_FROM: 'b@example.com',
        },
        actorSubjectId: 'admin-1',
      })
      await assert.rejects(
        () =>
          client.send({
            idempotencyKey: 'brevo-tenant-a',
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
        idempotencyKey: 'brevo-tenant-b',
        tenantId: 'ten_b',
        to: { subjectId: 'user-1', email: 'a@example.com' },
        category: 'transactional',
        channels: ['email'],
        template: 'invoice-paid',
        data: { invoiceId: 'inv_1' },
      })
      assert.equal(sent.status, 'sent')
      assert.equal(fake.requests.length, 1)
      assert.equal(fake.requests[0]?.apiKey, workspaceKey)
      assert.deepEqual(fake.requests[0]?.body.sender, { email: 'b@example.com' })
    },
  )
})

test('createNotivora does not throw when brevo is selected and the key is empty', async () => {
  await withEnv({ NOTIVORA_BREVO_API_KEY: undefined, NOTIVORA_EMAIL_FROM: undefined }, async () => {
    const client = createNotivora({
      databaseUrl: sqliteMemoryUrl(`brevo-construct-${Date.now()}`),
      features: [...FEATURES_BREVO],
    })
    assert.equal(client.features.includes('brevo'), true)
  })
})

test('the helper posts with its own key even when the host env has another key', async () => {
  await withEnv(
    {
      NOTIVORA_BREVO_API_KEY: PLANTED,
      NOTIVORA_EMAIL_FROM: 'host@example.com',
    },
    async () => {
      const { notifications, brevo } = await createNotivoraForTests({
        features: [...FEATURES_BREVO],
        templates,
      })
      await notifications.send({
        idempotencyKey: 'brevo-helper-env',
        to: { subjectId: 'user-1', email: 'a@example.com' },
        category: 'transactional',
        channels: ['email'],
        template: 'invoice-paid',
        data: { invoiceId: 'inv_1' },
      })
      assert.equal(brevo.requests[0]?.apiKey, 'brevo_test_helper')
      assert.deepEqual(brevo.requests[0]?.body.sender, { email: 'noreply@notivora.test' })
      assert.equal(JSON.stringify(brevo.requests).includes(PLANTED), false)
    },
  )
})

test('config.get reports brevo configured and never returns the key', async () => {
  await withEnv(
    {
      NOTIVORA_CONFIG_SECRET: 'notivora-config-secret-for-tests',
      NOTIVORA_BREVO_API_KEY: undefined,
      NOTIVORA_EMAIL_FROM: undefined,
    },
    async () => {
      const client = createNotivora({
        databaseUrl: sqliteMemoryUrl(`brevo-config-${Date.now()}`),
        features: [...FEATURES_BREVO],
      })
      await client.migrate()
      await client.config.setSecret({
        provider: 'brevo',
        values: { NOTIVORA_BREVO_API_KEY: PLANTED, NOTIVORA_EMAIL_FROM: 'noreply@example.com' },
        actorSubjectId: 'admin-1',
      })
      const result = await client.config.get()
      const json = JSON.stringify(result)
      assert.equal(result.providers.some((provider) => provider.id === 'brevo' && provider.configured), true)
      assert.equal(json.includes(PLANTED), false)
    },
  )
})

test('a workspace Brevo secret wins over the environment key', async () => {
  const workspaceKey = 'xkeysib-workspace-a-only-key'
  await withEnv(
    {
      NOTIVORA_CONFIG_SECRET: 'notivora-config-secret-for-tests',
      NOTIVORA_BREVO_API_KEY: PLANTED,
      NOTIVORA_EMAIL_FROM: 'env@example.com',
    },
    async () => {
      const fake = createBrevoFakeFetch()
      const client = createNotivora({
        databaseUrl: sqliteMemoryUrl(`brevo-workspace-wins-${Date.now()}`),
        features: [...FEATURES_BREVO],
        templates,
        fetch: fake.fetch,
      })
      await client.migrate()
      await client.config.setSecret({
        provider: 'brevo',
        tenantId: 'ten_a',
        values: {
          NOTIVORA_BREVO_API_KEY: workspaceKey,
          NOTIVORA_EMAIL_FROM: 'workspace@example.com',
        },
        actorSubjectId: 'admin-1',
      })
      const sent = await client.send({
        idempotencyKey: 'brevo-workspace-wins',
        tenantId: 'ten_a',
        to: { subjectId: 'user-1', email: 'a@example.com' },
        category: 'transactional',
        channels: ['email'],
        template: 'invoice-paid',
        data: { invoiceId: 'inv_1' },
      })
      assert.equal(sent.status, 'sent')
      assert.equal(fake.requests[0]?.apiKey, workspaceKey)
      assert.deepEqual(fake.requests[0]?.body.sender, { email: 'workspace@example.com' })
      assert.equal(JSON.stringify(fake.requests).includes(PLANTED), false)
    },
  )
})

test('a non-numeric provider template id throws TEMPLATE_DATA_INVALID', async () => {
  const namedTemplates = defineTemplates({
    'hosted-receipt': {
      defaultLocale: 'en',
      data: {} as { invoiceId: string },
      channels: {
        email: { providerTemplateId: 'tmpl_1' },
      },
    },
  })
  const { notifications, brevo } = await createNotivoraForTests({
    features: [...FEATURES_BREVO],
    templates: namedTemplates,
  })
  await assert.rejects(
    () =>
      notifications.send({
        idempotencyKey: 'brevo-named-template',
        to: { subjectId: 'user-1', email: 'a@example.com' },
        category: 'transactional',
        channels: ['email'],
        template: 'hosted-receipt',
        data: { invoiceId: 'inv_1' },
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'TEMPLATE_DATA_INVALID',
  )
  assert.equal(brevo.requests.length, 0)
})

test('an empty Brevo key throws PROVIDER_NOT_CONFIGURED and does not call fetch', async () => {
  await withEnv({ NOTIVORA_BREVO_API_KEY: undefined, NOTIVORA_EMAIL_FROM: undefined }, async () => {
    const fake = createBrevoFakeFetch()
    const client = createNotivora({
      databaseUrl: sqliteMemoryUrl(`brevo-missing-key-${Date.now()}`),
      features: [...FEATURES_BREVO],
      templates,
      fetch: fake.fetch,
    })
    await client.migrate()
    await assert.rejects(
      () =>
        client.send({
          idempotencyKey: 'brevo-missing-key',
          to: { subjectId: 'user-1', email: 'a@example.com' },
          category: 'transactional',
          channels: ['email'],
          template: 'invoice-paid',
          data: { invoiceId: 'inv_1' },
        }),
      (error: unknown) => error instanceof Error && 'code' in error && error.code === 'PROVIDER_NOT_CONFIGURED',
    )
    assert.equal(fake.requests.length, 0)
  })
})

test('a missing FROM makes doctor not ok even when the key is set', async () => {
  await withEnv({ NOTIVORA_BREVO_API_KEY: PLANTED, NOTIVORA_EMAIL_FROM: undefined }, async () => {
    const client = createNotivora({
      databaseUrl: sqliteMemoryUrl(`doctor-brevo-from-${Date.now()}`),
      features: [...FEATURES_BREVO],
    })
    await client.migrate()
    const report = await client.doctor()
    assert.equal(report.ok, false)
    assert.equal(report.brevoConfigured, true)
    assert.equal(report.next.includes('Set NOTIVORA_EMAIL_FROM'), true)
    assert.equal(JSON.stringify(report).includes(PLANTED), false)
  })
})

test('a 4xx body without a code stores PROVIDER_REJECTED', async () => {
  const fake = createBrevoFakeFetch({
    status: 400,
    body: { message: 'invalid' },
  })
  const { notifications, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_BREVO],
    templates,
    fetch: fake.fetch,
  })
  const sent = await notifications.send({
    idempotencyKey: 'brevo-400-no-code',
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

test('a 4xx code that echoes the API key is not stored', async () => {
  const fake = createBrevoFakeFetch({
    status: 401,
    body: { code: PLANTED, message: `unauthorized ${PLANTED}` },
  })
  const databaseUrl = sqliteMemoryUrl(`brevo-echo-${Date.now()}`)
  const client = createNotivoraWithOptions({
    databaseUrl,
    features: [...FEATURES_BREVO],
    templates,
    fetch: fake.fetch,
    brevoFallback: { apiKey: PLANTED, from: 'noreply@notivora.test' },
    brevoIncludeEnv: false,
  })
  await client.migrate()
  const sent = await client.send({
    idempotencyKey: 'brevo-echo',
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

test('transactional email posts List-Unsubscribe headers to Brevo', async () => {
  const { notifications, brevo } = await createNotivoraForTests({
    features: ['in-app', 'brevo', 'templates', 'preferences'],
    templates,
  })
  await notifications.send({
    idempotencyKey: 'brevo-headers',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    template: 'invoice-paid',
    data: { invoiceId: 'inv_1' },
  })
  const headers = brevo.requests[0]?.body.headers as Record<string, string> | undefined
  assert.equal(typeof headers?.['List-Unsubscribe'], 'string')
  assert.equal(headers?.['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click')
  assert.equal('htmlContent' in (brevo.requests[0]?.body ?? {}), false)
})

test('optional sender name is posted when NOTIVORA_EMAIL_FROM_NAME is set', async () => {
  await withEnv(
    {
      NOTIVORA_BREVO_API_KEY: PLANTED,
      NOTIVORA_EMAIL_FROM: 'noreply@example.com',
      NOTIVORA_EMAIL_FROM_NAME: 'NotiVora',
    },
    async () => {
      const fake = createBrevoFakeFetch()
      const client = createNotivora({
        databaseUrl: sqliteMemoryUrl(`brevo-from-name-${Date.now()}`),
        features: [...FEATURES_BREVO],
        templates,
        fetch: fake.fetch,
      })
      await client.migrate()
      const report = await client.doctor()
      assert.equal(report.ok, true)
      const sent = await client.send({
        idempotencyKey: 'brevo-from-name',
        to: { subjectId: 'user-1', email: 'a@example.com' },
        category: 'transactional',
        channels: ['email'],
        template: 'invoice-paid',
        data: { invoiceId: 'inv_1' },
      })
      assert.equal(sent.status, 'sent')
      assert.deepEqual(fake.requests[0]?.body.sender, { email: 'noreply@example.com', name: 'NotiVora' })
    },
  )
})

test('an install Brevo secret is used when the workspace has none', async () => {
  const installKey = 'xkeysib-install-only-key'
  await withEnv(
    {
      NOTIVORA_CONFIG_SECRET: 'notivora-config-secret-for-tests',
      NOTIVORA_BREVO_API_KEY: undefined,
      NOTIVORA_EMAIL_FROM: undefined,
    },
    async () => {
      const fake = createBrevoFakeFetch()
      const client = createNotivora({
        databaseUrl: sqliteMemoryUrl(`brevo-install-${Date.now()}`),
        features: [...FEATURES_BREVO],
        templates,
        fetch: fake.fetch,
      })
      await client.migrate()
      await client.config.setSecret({
        provider: 'brevo',
        values: {
          NOTIVORA_BREVO_API_KEY: installKey,
          NOTIVORA_EMAIL_FROM: 'install@example.com',
        },
        actorSubjectId: 'admin-1',
      })
      const sent = await client.send({
        idempotencyKey: 'brevo-install',
        tenantId: 'ten_a',
        to: { subjectId: 'user-1', email: 'a@example.com' },
        category: 'transactional',
        channels: ['email'],
        template: 'invoice-paid',
        data: { invoiceId: 'inv_1' },
      })
      assert.equal(sent.status, 'sent')
      assert.equal(fake.requests[0]?.apiKey, installKey)
      assert.deepEqual(fake.requests[0]?.body.sender, { email: 'install@example.com' })
    },
  )
})

test('a previous Resend migrate leaves suppressions in place for the Brevo baseline', async () => {
  const databaseUrl = sqliteMemoryUrl(`brevo-shared-${Date.now()}`)
  await migrate({ databaseUrl, features: 'resend' })
  await migrate({ databaseUrl, features: 'brevo' })
  const driver = await openDriver(databaseUrl)
  try {
    const tables = await listNotivoraTables(driver)
    assert.equal(tables.filter((name) => name === 'notivora_suppressions').length, 1)
  } finally {
    await driver.close()
  }
})

test('inline email copy inserts nothing', async () => {
  const { notifications, brevo, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_BREVO],
    templates: inlineTemplates,
  })
  await assert.rejects(
    () =>
      notifications.send({
        idempotencyKey: 'brevo-inline-insert',
        to: { subjectId: 'user-1', email: 'a@example.com' },
        category: 'transactional',
        channels: ['email'],
        template: 'invoice-paid',
        data: { invoiceId: 'inv_1' },
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'TEMPLATE_DATA_INVALID',
  )
  assert.equal(brevo.requests.length, 0)
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ id: string }>('SELECT id FROM notivora_notifications LIMIT 1')
    assert.equal(row, undefined)
  } finally {
    await driver.close()
  }
})

test('createNotivoraWithOptions posts through the injected fetch', async () => {
  const fake = createBrevoFakeFetch()
  const client = createNotivoraWithOptions({
    databaseUrl: sqliteMemoryUrl(`brevo-options-${Date.now()}`),
    features: [...FEATURES_BREVO],
    templates,
    fetch: fake.fetch,
    brevoFallback: { apiKey: 'brevo_options_key', from: 'options@notivora.test' },
    brevoIncludeEnv: false,
  })
  await client.migrate()
  const sent = await client.send({
    idempotencyKey: 'brevo-options',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    template: 'invoice-paid',
    data: { invoiceId: 'inv_1' },
  })
  assert.equal(sent.status, 'sent')
  assert.equal(fake.requests[0]?.apiKey, 'brevo_options_key')
})
