import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { FEATURES, FeatureSelectionError, resolveFeatureSelection } from '../dist/features/registry.js'
import { createNotivora, defineTemplates } from '../dist/server/index.js'
import { createNotivoraWithOptions } from '../dist/server/create.js'
import type { Clock } from '../dist/clock.js'
import { createNotivoraForTests, createSmtpFakeSocket } from '../dist/testing/index.js'
import { listNotivoraTables, migrate } from '../dist/storage/migrate.js'
import { openDriver, sqliteMemoryUrl } from '../dist/storage/driver.js'

const FEATURES_SMTP = ['in-app', 'smtp', 'templates'] as const
const PLANTED = 'smtp://mailer:secret-password@smtp.example.test:587'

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

test('a fake socket records one message and the delivery is sent', async () => {
  const { notifications, smtp, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_SMTP],
    templates,
  })
  const sent = await notifications.send({
    idempotencyKey: 'smtp-once',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    template: 'invoice-paid',
    data: { invoiceId: 'inv_1' },
  })
  assert.equal(sent.status, 'sent')
  assert.equal(sent.deliveries[0]?.status, 'sent')
  assert.equal(smtp.messages.length, 1)
  assert.equal(smtp.messages[0]?.from, 'noreply@notivora.test')
  assert.equal(smtp.messages[0]?.to, 'a@example.com')
  assert.match(smtp.messages[0]?.data ?? '', /Invoice inv_1/)
  assert.match(smtp.messages[0]?.data ?? '', /Paid inv_1/)

  const replay = await notifications.send({
    idempotencyKey: 'smtp-once',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    template: 'invoice-paid',
    data: { invoiceId: 'inv_2' },
  })
  assert.equal(replay.notificationId, sent.notificationId)
  assert.equal(smtp.messages.length, 1)

  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ status: string; provider_message_id: string | null }>(
      'SELECT status, provider_message_id FROM notivora_deliveries WHERE notification_id = ?',
      [sent.notificationId],
    )
    assert.equal(row?.status, 'sent')
    assert.equal(row?.provider_message_id, 'smtp_1')
  } finally {
    await driver.close()
  }
})

test('doctor JSON string does not contain secret-password when the URL contains it', async () => {
  await withEnv(
    {
      NOTIVORA_SMTP_URL: PLANTED,
      NOTIVORA_EMAIL_FROM: 'noreply@example.com',
    },
    async () => {
      const client = createNotivora({
        databaseUrl: sqliteMemoryUrl(`doctor-smtp-${Date.now()}`),
        features: [...FEATURES_SMTP],
      })
      await client.migrate()
      const report = await client.doctor()
      const json = JSON.stringify(report)
      assert.equal(report.smtpConfigured, true)
      assert.equal(json.includes('secret-password'), false)
      assert.equal(json.includes(PLANTED), false)
      assert.equal(json.includes('smtp.example.test'), false)
    },
  )
})

test('features smtp migrates suppressions and does not migrate provider events', async () => {
  const databaseUrl = sqliteMemoryUrl(`smtp-migrate-${Date.now()}`)
  await migrate({ databaseUrl, features: ['smtp'] })
  const driver = await openDriver(databaseUrl)
  try {
    const tables = await listNotivoraTables(driver)
    assert.equal(tables.includes('notivora_suppressions'), true)
    assert.equal(tables.includes('notivora_provider_events'), false)
  } finally {
    await driver.close()
  }
})

test('a previous Resend migrate leaves suppressions in place for the SMTP baseline', async () => {
  const databaseUrl = sqliteMemoryUrl(`smtp-shared-${Date.now()}`)
  await migrate({ databaseUrl, features: 'resend' })
  await migrate({ databaseUrl, features: 'smtp' })
  const driver = await openDriver(databaseUrl)
  try {
    const tables = await listNotivoraTables(driver)
    assert.equal(tables.filter((name) => name === 'notivora_suppressions').length, 1)
  } finally {
    await driver.close()
  }
})

test('preset inbox does not require NOTIVORA_SMTP_URL', async () => {
  await withEnv({ NOTIVORA_SMTP_URL: undefined, NOTIVORA_EMAIL_FROM: undefined }, async () => {
    const { notifications } = await createNotivoraForTests({ features: 'inbox' })
    const report = await notifications.doctor()
    assert.equal(report.ok, true)
    assert.equal(report.smtpConfigured, false)
    const sent = await notifications.send({
      idempotencyKey: 'inbox-no-smtp',
      to: { subjectId: 'user-1' },
      category: 'transactional',
      inline: { title: 'Hello', body: 'Inbox only' },
    })
    assert.equal(sent.status, 'sent')
  })
})

test('resolveFeatureSelection resend,smtp throws PROVIDER_GROUP_CONFLICT', () => {
  assert.throws(() => resolveFeatureSelection('resend,smtp'), (error: unknown) => {
    assert.equal(error instanceof FeatureSelectionError && error.code === 'PROVIDER_GROUP_CONFLICT', true)
    return true
  })
})

test('createNotivora resend,smtp throws PROVIDER_GROUP_CONFLICT before the database opens', () => {
  assert.throws(
    () =>
      createNotivora({
        databaseUrl: 'postgres://notivora-must-not-open.invalid/db',
        features: 'resend,smtp',
      }),
    (error: unknown) => error instanceof FeatureSelectionError && error.code === 'PROVIDER_GROUP_CONFLICT',
  )
})

test('smtp is send-only and has no webhook route', () => {
  assert.equal(FEATURES.smtp.inbound, false)
  assert.deepEqual(FEATURES.smtp.routes, [])
  assert.equal(FEATURES.replies.inbound, false)
})

test('a missing workspace SMTP URL does not use another workspace URL', async () => {
  const workspaceUrl = 'smtp://workspace-b:workspace-b-secret@smtp.example.test:587'
  await withEnv(
    {
      NOTIVORA_CONFIG_SECRET: 'notivora-config-secret-for-tests',
      NOTIVORA_SMTP_URL: undefined,
      NOTIVORA_EMAIL_FROM: undefined,
    },
    async () => {
      const fake = createSmtpFakeSocket()
      const client = createNotivora({
        databaseUrl: sqliteMemoryUrl(`smtp-tenant-${Date.now()}`),
        features: [...FEATURES_SMTP],
        templates,
        smtpSocketFactory: fake.factory,
      })
      await client.migrate()
      await client.config.setSecret({
        provider: 'smtp',
        tenantId: 'ten_b',
        values: {
          NOTIVORA_SMTP_URL: workspaceUrl,
          NOTIVORA_EMAIL_FROM: 'b@example.com',
        },
        actorSubjectId: 'admin-1',
      })
      await assert.rejects(
        () =>
          client.send({
            idempotencyKey: 'smtp-tenant-a',
            tenantId: 'ten_a',
            to: { subjectId: 'user-1', email: 'a@example.com' },
            category: 'transactional',
            channels: ['email'],
            template: 'invoice-paid',
            data: { invoiceId: 'inv_1' },
          }),
        (error: unknown) => error instanceof Error && 'code' in error && error.code === 'PROVIDER_NOT_CONFIGURED',
      )
      assert.equal(fake.capture.messages.length, 0)

      const sent = await client.send({
        idempotencyKey: 'smtp-tenant-b',
        tenantId: 'ten_b',
        to: { subjectId: 'user-1', email: 'a@example.com' },
        category: 'transactional',
        channels: ['email'],
        template: 'invoice-paid',
        data: { invoiceId: 'inv_1' },
      })
      assert.equal(sent.status, 'sent')
      assert.equal(fake.capture.messages.length, 1)
      assert.equal(fake.capture.messages[0]?.from, 'b@example.com')
    },
  )
})

test('createNotivora does not throw when smtp is selected and the URL is empty', async () => {
  await withEnv({ NOTIVORA_SMTP_URL: undefined, NOTIVORA_EMAIL_FROM: undefined }, async () => {
    const client = createNotivora({
      databaseUrl: sqliteMemoryUrl(`smtp-construct-${Date.now()}`),
      features: [...FEATURES_SMTP],
    })
    assert.equal(client.features.includes('smtp'), true)
  })
})

test('a missing FROM makes doctor not ok even when the SMTP URL is set', async () => {
  await withEnv({ NOTIVORA_SMTP_URL: PLANTED, NOTIVORA_EMAIL_FROM: undefined }, async () => {
    const client = createNotivora({
      databaseUrl: sqliteMemoryUrl(`doctor-smtp-from-${Date.now()}`),
      features: [...FEATURES_SMTP],
    })
    await client.migrate()
    const report = await client.doctor()
    assert.equal(report.ok, false)
    assert.equal(report.smtpConfigured, true)
    assert.equal(JSON.stringify(report).includes('secret-password'), false)
  })
})

test('an empty SMTP URL makes doctor not ok when smtp is selected', async () => {
  await withEnv({ NOTIVORA_SMTP_URL: undefined, NOTIVORA_EMAIL_FROM: undefined }, async () => {
    const client = createNotivora({
      databaseUrl: sqliteMemoryUrl(`doctor-smtp-missing-${Date.now()}`),
      features: [...FEATURES_SMTP],
    })
    await client.migrate()
    const report = await client.doctor()
    assert.equal(report.ok, false)
    assert.equal(report.smtpConfigured, false)
  })
})

test('CLI doctor JSON reports smtpConfigured and never prints the env URL', async () => {
  const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '../bin/notivora.js')
  const result = spawnSync(process.execPath, [cli, 'doctor', '--json'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      NOTIVORA_DATABASE_URL: 'sqlite::memory:',
      NOTIVORA_FEATURES: 'in-app,smtp,templates',
      NOTIVORA_SMTP_URL: PLANTED,
      NOTIVORA_EMAIL_FROM: 'noreply@example.com',
    },
  })
  assert.equal(result.stdout.includes('secret-password'), false)
  assert.equal(result.stdout.includes(PLANTED), false)
  const report = JSON.parse(result.stdout) as { smtpConfigured: boolean }
  assert.equal(report.smtpConfigured, true)
})

test('a fake 450 retries after backoff and a fake 550 fails', async () => {
  const clock = createClock()
  let attempts = 0
  const retrying = createSmtpFakeSocket({ replyCode: 450 })
  const retryClient = createNotivoraWithOptions({
    databaseUrl: sqliteMemoryUrl(`smtp-450-${Date.now()}`),
    features: [...FEATURES_SMTP],
    templates,
    clock,
    smtpSocketFactory: async (options) => {
      attempts += 1
      if (attempts === 1) return retrying.factory(options)
      return createSmtpFakeSocket().factory(options)
    },
  })
  await withEnv(
    {
      NOTIVORA_SMTP_URL: 'smtp://mailer:secret-password@smtp.example.test:587',
      NOTIVORA_EMAIL_FROM: 'noreply@example.com',
    },
    async () => {
      await retryClient.migrate()
      const queued = await retryClient.send({
        idempotencyKey: 'smtp-450',
        to: { subjectId: 'user-1', email: 'a@example.com' },
        category: 'transactional',
        channels: ['email'],
        template: 'invoice-paid',
        data: { invoiceId: 'inv_1' },
      })
      assert.equal(queued.status, 'queued')
      clock.advance(60_000)
      const retried = await retryClient.dispatch()
      assert.equal(retried.sent, 1)
      assert.equal(attempts, 2)
    },
  )

  const failing = createSmtpFakeSocket({ replyCode: 550 })
  const failClient = createNotivora({
    databaseUrl: sqliteMemoryUrl(`smtp-550-${Date.now()}`),
    features: [...FEATURES_SMTP],
    templates,
    smtpSocketFactory: failing.factory,
  })
  await withEnv(
    {
      NOTIVORA_SMTP_URL: 'smtp://mailer:secret-password@smtp.example.test:587',
      NOTIVORA_EMAIL_FROM: 'noreply@example.com',
    },
    async () => {
      await failClient.migrate()
      const failed = await failClient.send({
        idempotencyKey: 'smtp-550',
        to: { subjectId: 'user-1', email: 'a@example.com' },
        category: 'transactional',
        channels: ['email'],
        template: 'invoice-paid',
        data: { invoiceId: 'inv_1' },
      })
      assert.equal(failed.deliveries[0]?.status, 'failed')
    },
  )
})

test('a provider template id is rejected before SMTP is called', async () => {
  const providerTemplates = defineTemplates({
    'hosted-receipt': {
      defaultLocale: 'en',
      data: {} as { invoiceId: string },
      channels: {
        email: { providerTemplateId: 'tmpl_1' },
      },
    },
  })
  const { notifications, smtp } = await createNotivoraForTests({
    features: [...FEATURES_SMTP],
    templates: providerTemplates,
  })
  await assert.rejects(
    () =>
      notifications.send({
        idempotencyKey: 'smtp-provider-template',
        to: { subjectId: 'user-1', email: 'a@example.com' },
        category: 'transactional',
        channels: ['email'],
        template: 'hosted-receipt',
        data: { invoiceId: 'inv_1' },
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'INVALID_INPUT',
  )
  assert.equal(smtp.messages.length, 0)
})

test('transactional email writes List-Unsubscribe headers to SMTP', async () => {
  const { notifications, smtp } = await createNotivoraForTests({
    features: ['in-app', 'smtp', 'templates', 'preferences'],
    templates,
  })
  await notifications.send({
    idempotencyKey: 'smtp-headers',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    template: 'invoice-paid',
    data: { invoiceId: 'inv_1' },
  })
  assert.match(smtp.messages[0]?.data ?? '', /List-Unsubscribe:/)
  assert.match(smtp.messages[0]?.data ?? '', /List-Unsubscribe-Post: List-Unsubscribe=One-Click/)
})

test('the helper uses its fake socket even when the host env has an SMTP URL', async () => {
  await withEnv(
    {
      NOTIVORA_SMTP_URL: PLANTED,
      NOTIVORA_EMAIL_FROM: 'host@example.com',
    },
    async () => {
      const { notifications, smtp } = await createNotivoraForTests({
        features: [...FEATURES_SMTP],
        templates,
      })
      await notifications.send({
        idempotencyKey: 'smtp-helper-env',
        to: { subjectId: 'user-1', email: 'a@example.com' },
        category: 'transactional',
        channels: ['email'],
        template: 'invoice-paid',
        data: { invoiceId: 'inv_1' },
      })
      assert.equal(smtp.messages.length, 1)
      assert.equal(smtp.messages[0]?.from, 'noreply@notivora.test')
      assert.equal(JSON.stringify(smtp.messages).includes('secret-password'), false)
    },
  )
})

test('config.get reports smtp configured and never returns the URL', async () => {
  await withEnv(
    {
      NOTIVORA_CONFIG_SECRET: 'notivora-config-secret-for-tests',
      NOTIVORA_SMTP_URL: undefined,
      NOTIVORA_EMAIL_FROM: undefined,
    },
    async () => {
      const client = createNotivora({
        databaseUrl: sqliteMemoryUrl(`smtp-config-${Date.now()}`),
        features: [...FEATURES_SMTP],
      })
      await client.migrate()
      await client.config.setSecret({
        provider: 'smtp',
        values: { NOTIVORA_SMTP_URL: PLANTED, NOTIVORA_EMAIL_FROM: 'noreply@example.com' },
        actorSubjectId: 'admin-1',
      })
      const result = await client.config.get()
      const json = JSON.stringify(result)
      assert.equal(result.providers.some((provider) => provider.id === 'smtp' && provider.configured), true)
      assert.equal(json.includes('secret-password'), false)
      assert.equal(json.includes(PLANTED), false)
    },
  )
})

test('a workspace SMTP secret wins over the environment URL', async () => {
  await withEnv(
    {
      NOTIVORA_CONFIG_SECRET: 'notivora-config-secret-for-tests',
      NOTIVORA_SMTP_URL: PLANTED,
      NOTIVORA_EMAIL_FROM: 'env@example.com',
    },
    async () => {
      const fake = createSmtpFakeSocket()
      const client = createNotivora({
        databaseUrl: sqliteMemoryUrl(`smtp-workspace-wins-${Date.now()}`),
        features: [...FEATURES_SMTP],
        templates,
        smtpSocketFactory: fake.factory,
      })
      await client.migrate()
      await client.config.setSecret({
        provider: 'smtp',
        tenantId: 'ten_a',
        values: {
          NOTIVORA_SMTP_URL: 'smtp://workspace-a:workspace-a-secret@smtp.example.test:587',
          NOTIVORA_EMAIL_FROM: 'workspace@example.com',
        },
        actorSubjectId: 'admin-1',
      })
      const sent = await client.send({
        idempotencyKey: 'smtp-workspace-wins',
        tenantId: 'ten_a',
        to: { subjectId: 'user-1', email: 'a@example.com' },
        category: 'transactional',
        channels: ['email'],
        template: 'invoice-paid',
        data: { invoiceId: 'inv_1' },
      })
      assert.equal(sent.status, 'sent')
      assert.equal(fake.capture.messages[0]?.from, 'workspace@example.com')
    },
  )
})

test('STARTTLS is used when the server advertises it', async () => {
  const fake = createSmtpFakeSocket({ startTls: true })
  const client = createNotivora({
    databaseUrl: sqliteMemoryUrl(`smtp-starttls-${Date.now()}`),
    features: [...FEATURES_SMTP],
    templates,
    smtpSocketFactory: fake.factory,
  })
  await withEnv(
    {
      NOTIVORA_SMTP_URL: PLANTED,
      NOTIVORA_EMAIL_FROM: 'noreply@example.com',
    },
    async () => {
      await client.migrate()
      const sent = await client.send({
        idempotencyKey: 'smtp-starttls',
        to: { subjectId: 'user-1', email: 'a@example.com' },
        category: 'transactional',
        channels: ['email'],
        template: 'invoice-paid',
        data: { invoiceId: 'inv_1' },
      })
      assert.equal(sent.status, 'sent')
      assert.equal(fake.sockets[0]?.tlsStarted, true)
      assert.equal(fake.capture.messages[0]?.commands.some((command) => command.toUpperCase() === 'STARTTLS'), true)
    },
  )
})

test('a failed SMTP connect does not keep the URL on the delivery error', async () => {
  const fake = createSmtpFakeSocket({ failConnect: `connect failed ${PLANTED}` })
  const databaseUrl = sqliteMemoryUrl(`smtp-fail-redact-${Date.now()}`)
  const client = createNotivora({
    databaseUrl,
    features: [...FEATURES_SMTP],
    templates,
    smtpSocketFactory: fake.factory,
  })
  await withEnv(
    {
      NOTIVORA_SMTP_URL: PLANTED,
      NOTIVORA_EMAIL_FROM: 'noreply@example.com',
    },
    async () => {
      await client.migrate()
      const queued = await client.send({
        idempotencyKey: 'smtp-fail-redact',
        to: { subjectId: 'user-1', email: 'a@example.com' },
        category: 'transactional',
        channels: ['email'],
        template: 'invoice-paid',
        data: { invoiceId: 'inv_1' },
      })
      assert.equal(queued.status, 'queued')
      const driver = await openDriver(databaseUrl)
      try {
        const row = await driver.get<{ last_error_code: string | null }>(
          'SELECT last_error_code FROM notivora_deliveries WHERE notification_id = ?',
          [queued.notificationId],
        )
        assert.equal(row?.last_error_code, 'TRANSPORT_ERROR')
        assert.equal(JSON.stringify(row).includes('secret-password'), false)
        assert.equal(JSON.stringify(queued).includes('secret-password'), false)
      } finally {
        await driver.close()
      }
    },
  )
})

test('SMTP strips CR LF from header values', async () => {
  const fake = createSmtpFakeSocket()
  const client = createNotivora({
    databaseUrl: sqliteMemoryUrl(`smtp-header-${Date.now()}`),
    features: [...FEATURES_SMTP],
    smtpSocketFactory: fake.factory,
  })
  await withEnv(
    {
      NOTIVORA_SMTP_URL: PLANTED,
      NOTIVORA_EMAIL_FROM: 'noreply@example.com',
    },
    async () => {
      await client.migrate()
      await client.send({
        idempotencyKey: 'smtp-header',
        to: { subjectId: 'user-1', email: 'a@example.com' },
        category: 'transactional',
        channels: ['email'],
        inline: { title: 'Hello\r\nBcc: evil@example.com', body: 'Body' },
      })
      const data = fake.capture.messages[0]?.data ?? ''
      assert.equal(data.includes('\nBcc:'), false)
      assert.match(data, /Subject: Hello Bcc: evil@example.com/)
    },
  )
})
