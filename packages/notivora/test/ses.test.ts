import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { FeatureSelectionError } from '../dist/features/registry.js'
import { createNotivora, defineTemplates } from '../dist/server/index.js'
import { createNotivoraWithOptions } from '../dist/server/create.js'
import type { Clock } from '../dist/clock.js'
import { createNotivoraForTests, createSesFakeClient } from '../dist/testing/index.js'
import { listNotivoraTables, migrate } from '../dist/storage/migrate.js'
import { openDriver, sqliteMemoryUrl } from '../dist/storage/driver.js'

const FEATURES = ['in-app', 'ses'] as const
const FEATURES_TEMPLATES = ['in-app', 'ses', 'templates'] as const
const PLANTED = 'ses_live_planted_secret_access_key_do_not_leak'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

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

function staticSpecifiers(source: string): string[] {
  const specs: string[] = []
  for (const match of source.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)) {
    if (match[1]) specs.push(match[1])
  }
  for (const match of source.matchAll(/(?:^|\n)\s*import\s+['"]([^'"]+)['"]/g)) {
    if (match[1]) specs.push(match[1])
  }
  return specs
}

function resolveLocal(fromFile: string, specifier: string): string | null {
  const base = path.resolve(path.dirname(fromFile), specifier)
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.js`,
    base.endsWith('.js') ? `${base.slice(0, -3)}.ts` : '',
    path.join(base, 'index.ts'),
    path.join(base, 'index.js'),
  ].filter(Boolean)
  return candidates.find((candidate) => existsSync(candidate)) ?? null
}

function walkStaticGraph(entry: string): string[] {
  const seen = new Set<string>()
  const stack = [entry]
  while (stack.length > 0) {
    const file = stack.pop()
    if (!file || seen.has(file)) continue
    seen.add(file)
    const source = readFileSync(file, 'utf8')
    for (const specifier of staticSpecifiers(source)) {
      assert.equal(specifier.includes('@aws-sdk'), false, `${file} statically imports ${specifier}`)
      if (!specifier.startsWith('.')) continue
      const resolved = resolveLocal(file, specifier)
      if (resolved) stack.push(resolved)
    }
  }
  return [...seen]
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

test('the server barrel source does not mention the AWS SDK', () => {
  const barrel = readFileSync(path.join(root, 'packages/notivora/src/server/index.ts'), 'utf8')
  assert.equal(barrel.includes('@aws-sdk'), false)
})

test('the server barrel static import graph does not include the AWS SDK', () => {
  const srcGraph = walkStaticGraph(path.join(root, 'packages/notivora/src/server/index.ts'))
  const distGraph = walkStaticGraph(path.join(root, 'packages/notivora/dist/server/index.js'))
  assert.equal(srcGraph.some((file) => file.endsWith(`${path.sep}channels${path.sep}ses.ts`)), true)
  assert.equal(distGraph.some((file) => file.endsWith(`${path.sep}channels${path.sep}ses.js`)), true)
})

test('only the SES adapter dynamic-imports the AWS peer', () => {
  const srcRoot = path.join(root, 'packages/notivora/src')
  const files: string[] = []
  const stack = [srcRoot]
  while (stack.length > 0) {
    const dir = stack.pop()
    if (!dir) continue
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) stack.push(full)
      else if (entry.name.endsWith('.ts')) files.push(full)
    }
  }
  for (const file of files) {
    const source = readFileSync(file, 'utf8')
    const dynamic = source.includes('import(specifier)') || source.includes("import('@aws-sdk/client-sesv2')")
    if (file.endsWith(`${path.sep}channels${path.sep}ses.ts`)) {
      assert.equal(source.includes('await import(specifier)'), true)
      continue
    }
    assert.equal(dynamic, false, `${file} dynamic-imports the AWS peer`)
    assert.equal(/from ['"]@aws-sdk\//.test(source), false, `${file} statically imports the AWS SDK`)
  }
})

test('importing the server barrel succeeds without the AWS peer', async () => {
  const barrel = pathToFileURL(path.join(root, 'packages/notivora/dist/server/index.js')).href
  const result = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', `const mod = await import(${JSON.stringify(barrel)}); if (typeof mod.createNotivora !== 'function') process.exit(2)`],
    { encoding: 'utf8' },
  )
  assert.equal(result.status, 0, result.stderr)
})

test('a fake client sends once and replay does not call the client again', async () => {
  const { notifications, ses, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const first = await notifications.send({
    idempotencyKey: 'ses-once',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    inline: { title: 'Invoice paid', body: 'Invoice inv_1 is paid.' },
  })
  assert.equal(first.status, 'sent')
  assert.equal(ses.requests.length, 1)
  assert.equal(ses.requests[0]?.FromEmailAddress, 'noreply@notivora.test')
  assert.deepEqual(ses.requests[0]?.Destination.ToAddresses, ['a@example.com'])
  assert.equal(ses.requests[0]?.Content.Simple.Subject.Data, 'Invoice paid')
  assert.equal(ses.requests[0]?.Content.Simple.Body.Text?.Data, 'Invoice inv_1 is paid.')

  const replay = await notifications.send({
    idempotencyKey: 'ses-once',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    inline: { title: 'Invoice paid', body: 'Invoice inv_2 is paid.' },
  })
  assert.equal(replay.notificationId, first.notificationId)
  assert.equal(ses.requests.length, 1)

  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ provider_message_id: string | null; status: string }>(
      'SELECT provider_message_id, status FROM notivora_deliveries WHERE notification_id = ?',
      [first.notificationId],
    )
    assert.equal(row?.status, 'sent')
    assert.equal(row?.provider_message_id, 'ses-message-1')
  } finally {
    await driver.close()
  }
})

test('selecting ses creates suppressions and provider events', async () => {
  const databaseUrl = sqliteMemoryUrl(`ses-migrate-${Date.now()}`)
  await migrate({ databaseUrl, features: 'ses' })
  const driver = await openDriver(databaseUrl)
  try {
    const tables = await listNotivoraTables(driver)
    assert.equal(tables.includes('notivora_suppressions'), true)
    assert.equal(tables.includes('notivora_provider_events'), true)
  } finally {
    await driver.close()
  }
})

test('feature on without the peer throws PEER_MISSING and doctor ok is false', async () => {
  await withEnv(
    {
      NOTIVORA_SES_REGION: 'eu-west-1',
      NOTIVORA_SES_ACCESS_KEY_ID: 'ses_test_access_key',
      NOTIVORA_SES_SECRET_ACCESS_KEY: PLANTED,
      NOTIVORA_EMAIL_FROM: 'noreply@notivora.test',
    },
    async () => {
      const notifications = createNotivora({
        databaseUrl: sqliteMemoryUrl(`ses-peer-${Date.now()}`),
        features: [...FEATURES],
      })
      await notifications.migrate()
      await assert.rejects(
        () =>
          notifications.send({
            idempotencyKey: 'ses-missing-peer',
            to: { subjectId: 'user-1', email: 'a@example.com' },
            category: 'transactional',
            channels: ['email'],
            inline: { title: 'Hello', body: 'World' },
          }),
        (error: unknown) => error instanceof Error && 'code' in error && error.code === 'PEER_MISSING',
      )
      const report = await notifications.doctor()
      assert.equal(report.ok, false)
      assert.equal(report.sesPeerInstalled, false)
      assert.equal(report.sesConfigured, true)
      assert.equal(JSON.stringify(report).includes(PLANTED), false)
    },
  )
})

test('feature off doctor does not treat a missing peer as a failure', async () => {
  const { notifications } = await createNotivoraForTests({ features: 'inbox' })
  const report = await notifications.doctor()
  assert.equal(report.ok, true)
  assert.equal(report.sesConfigured, false)
  assert.equal(report.sesPeerInstalled, false)
  assert.equal(report.next.some((hint) => hint.includes('@aws-sdk/client-sesv2')), false)
  assert.equal(JSON.stringify(report).includes('PEER_MISSING'), false)
})

test('ses plus resend throws PROVIDER_GROUP_CONFLICT', () => {
  assert.throws(
    () =>
      createNotivora({
        databaseUrl: sqliteMemoryUrl(`ses-conflict-${Date.now()}`),
        features: 'ses,resend',
      }),
    (error: unknown) => error instanceof FeatureSelectionError && error.code === 'PROVIDER_GROUP_CONFLICT',
  )
})

test('ses plus smtp or brevo throws PROVIDER_GROUP_CONFLICT', () => {
  for (const features of ['ses,smtp', 'ses,brevo'] as const) {
    assert.throws(
      () =>
        createNotivora({
          databaseUrl: sqliteMemoryUrl(`ses-conflict-${features}-${Date.now()}`),
          features,
        }),
      (error: unknown) => error instanceof FeatureSelectionError && error.code === 'PROVIDER_GROUP_CONFLICT',
    )
  }
})

test('doctor JSON does not contain the secret access key', async () => {
  await withEnv(
    {
      NOTIVORA_SES_REGION: 'eu-west-1',
      NOTIVORA_SES_ACCESS_KEY_ID: 'ses_test_access_key',
      NOTIVORA_SES_SECRET_ACCESS_KEY: PLANTED,
      NOTIVORA_EMAIL_FROM: 'noreply@notivora.test',
    },
    async () => {
      const notifications = createNotivora({
        databaseUrl: sqliteMemoryUrl(`ses-doctor-${Date.now()}`),
        features: [...FEATURES],
      })
      await notifications.migrate()
      const report = await notifications.doctor()
      assert.equal(JSON.stringify(report).includes(PLANTED), false)
      assert.equal(JSON.stringify(report).includes('ses_test_access_key'), false)
    },
  )
})

test('the SNS webhook is mounted when ses is selected', async () => {
  const { handler } = await createNotivoraForTests({ features: [...FEATURES] })
  const response = await handler(
    new Request('http://notivora.local/notivora/webhooks/ses', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ Type: 'Notification' }),
    }),
  )
  assert.equal(response.status, 401)
})

test('inbox does not mount the SES webhook', async () => {
  const { handler } = await createNotivoraForTests({ features: 'inbox' })
  const response = await handler(
    new Request('http://notivora.local/notivora/webhooks/ses', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ Type: 'Notification' }),
    }),
  )
  assert.equal(response.status, 404)
})

test('a 4xx-equivalent error fails and throttling retries', async () => {
  const rejected = createSesFakeClient({
    error: Object.assign(new Error('rejected'), {
      name: 'MessageRejected',
      $metadata: { httpStatusCode: 400 },
    }),
  })
  const failedClient = createNotivoraWithOptions({
    databaseUrl: sqliteMemoryUrl(`ses-4xx-${Date.now()}`),
    features: [...FEATURES],
    sesClient: rejected.client,
    sesFallback: {
      region: 'eu-west-1',
      accessKeyId: 'ses_options_key',
      secretAccessKey: PLANTED,
      from: 'noreply@notivora.test',
    },
    sesIncludeEnv: false,
  })
  await failedClient.migrate()
  const failed = await failedClient.send({
    idempotencyKey: 'ses-4xx',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(failed.deliveries.some((delivery) => delivery.channel === 'email' && delivery.status === 'failed'), true)

  const throttled = createSesFakeClient({
    error: Object.assign(new Error('slow down'), {
      name: 'TooManyRequestsException',
      $metadata: { httpStatusCode: 429 },
    }),
  })
  const retryClient = createNotivoraWithOptions({
    databaseUrl: sqliteMemoryUrl(`ses-throttle-${Date.now()}`),
    features: [...FEATURES],
    sesClient: throttled.client,
    sesFallback: {
      region: 'eu-west-1',
      accessKeyId: 'ses_options_key',
      secretAccessKey: PLANTED,
      from: 'noreply@notivora.test',
    },
    sesIncludeEnv: false,
  })
  await retryClient.migrate()
  const queued = await retryClient.send({
    idempotencyKey: 'ses-throttle',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(queued.deliveries.some((delivery) => delivery.channel === 'email' && delivery.status === 'queued'), true)
})

test('a 4xx error that echoes the secret is stored as PROVIDER_REJECTED', async () => {
  const fake = createSesFakeClient({
    error: Object.assign(new Error(PLANTED), {
      name: PLANTED,
      $metadata: { httpStatusCode: 400 },
    }),
  })
  const databaseUrl = sqliteMemoryUrl(`ses-redact-${Date.now()}`)
  const client = createNotivoraWithOptions({
    databaseUrl,
    features: [...FEATURES],
    sesClient: fake.client,
    sesFallback: {
      region: 'eu-west-1',
      accessKeyId: 'ses_options_key',
      secretAccessKey: PLANTED,
      from: 'noreply@notivora.test',
    },
    sesIncludeEnv: false,
  })
  await client.migrate()
  const sent = await client.send({
    idempotencyKey: 'ses-redact',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    inline: { title: 'Hello', body: 'World' },
  })
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ last_error_code: string | null }>(
      'SELECT last_error_code FROM notivora_deliveries WHERE notification_id = ?',
      [sent.notificationId],
    )
    assert.equal(row?.last_error_code, 'PROVIDER_REJECTED')
    assert.equal((row?.last_error_code ?? '').includes(PLANTED), false)
  } finally {
    await driver.close()
  }
})

test('a missing workspace secret does not use another workspace key', async () => {
  const previous = process.env.NOTIVORA_CONFIG_SECRET
  process.env.NOTIVORA_CONFIG_SECRET = 'notivora-config-secret-for-tests'
  const fake = createSesFakeClient()
  try {
    const client = createNotivoraWithOptions({
      databaseUrl: sqliteMemoryUrl(`ses-workspace-${Date.now()}`),
      features: [...FEATURES],
      sesClient: fake.client,
      sesIncludeEnv: false,
    })
    await client.migrate()
    await client.config.setSecret({
      tenantId: 'acme',
      provider: 'ses',
      values: {
        NOTIVORA_SES_REGION: 'eu-west-1',
        NOTIVORA_SES_ACCESS_KEY_ID: 'ses_acme_key',
        NOTIVORA_SES_SECRET_ACCESS_KEY: 'ses_acme_secret',
        NOTIVORA_EMAIL_FROM: 'acme@example.invalid',
      },
      actorSubjectId: 'admin-1',
    })
    await assert.rejects(
      () =>
        client.send({
          idempotencyKey: 'ses-other-workspace',
          tenantId: 'other',
          to: { subjectId: 'user-1', email: 'a@example.com' },
          category: 'transactional',
          channels: ['email'],
          inline: { title: 'Hello', body: 'World' },
        }),
      (error: unknown) => error instanceof Error && 'code' in error && error.code === 'PROVIDER_NOT_CONFIGURED',
    )
    assert.equal(fake.requests.length, 0)
    const sent = await client.send({
      idempotencyKey: 'ses-acme-workspace',
      tenantId: 'acme',
      to: { subjectId: 'user-1', email: 'a@example.com' },
      category: 'transactional',
      channels: ['email'],
      inline: { title: 'Hello', body: 'World' },
    })
    assert.equal(sent.status, 'sent')
    assert.equal(fake.requests.length, 1)
    assert.equal(fake.requests[0]?.FromEmailAddress, 'acme@example.invalid')
  } finally {
    if (previous === undefined) delete process.env.NOTIVORA_CONFIG_SECRET
    else process.env.NOTIVORA_CONFIG_SECRET = previous
  }
})

test('createNotivora does not throw when ses is selected and the keys are empty', async () => {
  await withEnv(
    {
      NOTIVORA_SES_REGION: undefined,
      NOTIVORA_SES_ACCESS_KEY_ID: undefined,
      NOTIVORA_SES_SECRET_ACCESS_KEY: undefined,
      NOTIVORA_EMAIL_FROM: undefined,
    },
    async () => {
      const client = createNotivora({
        databaseUrl: sqliteMemoryUrl(`ses-construct-${Date.now()}`),
        features: [...FEATURES],
      })
      assert.equal(client.features.includes('ses'), true)
    },
  )
})

test('missing SES keys make doctor not ok and send throw PROVIDER_NOT_CONFIGURED', async () => {
  await withEnv(
    {
      NOTIVORA_SES_REGION: undefined,
      NOTIVORA_SES_ACCESS_KEY_ID: undefined,
      NOTIVORA_SES_SECRET_ACCESS_KEY: undefined,
      NOTIVORA_EMAIL_FROM: undefined,
    },
    async () => {
      const fake = createSesFakeClient()
      const client = createNotivoraWithOptions({
        databaseUrl: sqliteMemoryUrl(`ses-missing-keys-${Date.now()}`),
        features: [...FEATURES],
        sesClient: fake.client,
        sesIncludeEnv: false,
      })
      await client.migrate()
      const report = await client.doctor()
      assert.equal(report.ok, false)
      assert.equal(report.sesConfigured, false)
      await assert.rejects(
        () =>
          client.send({
            idempotencyKey: 'ses-missing-keys',
            to: { subjectId: 'user-1', email: 'a@example.com' },
            category: 'transactional',
            channels: ['email'],
            inline: { title: 'Hello', body: 'World' },
          }),
        (error: unknown) => error instanceof Error && 'code' in error && error.code === 'PROVIDER_NOT_CONFIGURED',
      )
      assert.equal(fake.requests.length, 0)
    },
  )
})

test('a template send posts html to the fake client', async () => {
  const { notifications, ses } = await createNotivoraForTests({
    features: [...FEATURES_TEMPLATES],
    templates,
  })
  await notifications.send({
    idempotencyKey: 'ses-html',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    template: 'invoice-paid',
    data: { invoiceId: 'inv_1' },
  })
  assert.equal(ses.requests[0]?.Content.Simple.Subject.Data, 'Invoice inv_1')
  assert.equal(ses.requests[0]?.Content.Simple.Body.Text?.Data, 'Paid inv_1')
  assert.equal(ses.requests[0]?.Content.Simple.Body.Html?.Data, '<p>inv_1</p>')
})

test('a provider template id is rejected before SES is called', async () => {
  const providerTemplates = defineTemplates({
    'hosted-receipt': {
      defaultLocale: 'en',
      data: {} as { invoiceId: string },
      channels: {
        email: { providerTemplateId: 'tmpl_1' },
      },
    },
  })
  const { notifications, ses } = await createNotivoraForTests({
    features: [...FEATURES_TEMPLATES],
    templates: providerTemplates,
  })
  await assert.rejects(
    () =>
      notifications.send({
        idempotencyKey: 'ses-provider-template',
        to: { subjectId: 'user-1', email: 'a@example.com' },
        category: 'transactional',
        channels: ['email'],
        template: 'hosted-receipt',
        data: { invoiceId: 'inv_1' },
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'INVALID_INPUT',
  )
  assert.equal(ses.requests.length, 0)
})

test('transactional email posts List-Unsubscribe headers to SES', async () => {
  const { notifications, ses } = await createNotivoraForTests({
    features: ['in-app', 'ses', 'templates', 'preferences'],
    templates,
  })
  await notifications.send({
    idempotencyKey: 'ses-headers',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    template: 'invoice-paid',
    data: { invoiceId: 'inv_1' },
  })
  const headers = ses.requests[0]?.Content.Simple.Headers ?? []
  assert.equal(headers.some((header) => header.Name === 'List-Unsubscribe' && header.Value !== ''), true)
  assert.equal(
    headers.some((header) => header.Name === 'List-Unsubscribe-Post' && header.Value === 'List-Unsubscribe=One-Click'),
    true,
  )
})

test('a suppressed address does not call the SES client', async () => {
  const { notifications, ses, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const driver = await openDriver(databaseUrl)
  try {
    await driver.run(
      'INSERT INTO notivora_suppressions (address, kind, reason, created_at) VALUES (?, ?, ?, ?)',
      ['a@example.com', 'email', 'bounce', '2026-01-01T00:00:00.000Z'],
    )
  } finally {
    await driver.close()
  }
  const sent = await notifications.send({
    idempotencyKey: 'ses-suppressed',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(sent.status, 'suppressed')
  assert.equal(ses.requests.length, 0)
})

test('throttling retries after backoff and a named client error does not', async () => {
  const clock = createClock()
  const throttled = createSesFakeClient({
    errors: [
      Object.assign(new Error('slow down'), {
        name: 'TooManyRequestsException',
        $metadata: { httpStatusCode: 429 },
      }),
    ],
  })
  const retryClient = createNotivoraWithOptions({
    databaseUrl: sqliteMemoryUrl(`ses-throttle-dispatch-${Date.now()}`),
    features: [...FEATURES],
    clock,
    sesClient: throttled.client,
    sesFallback: {
      region: 'eu-west-1',
      accessKeyId: 'ses_options_key',
      secretAccessKey: PLANTED,
      from: 'noreply@notivora.test',
    },
    sesIncludeEnv: false,
  })
  await retryClient.migrate()
  const queued = await retryClient.send({
    idempotencyKey: 'ses-throttle-dispatch',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(queued.status, 'queued')
  assert.equal(throttled.requests.length, 1)
  clock.advance(60_000)
  const retried = await retryClient.dispatch()
  assert.equal(retried.sent, 1)
  assert.equal(throttled.requests.length, 2)

  const rejected = createSesFakeClient({
    error: Object.assign(new Error('rejected'), { name: 'MessageRejected' }),
  })
  const failClient = createNotivoraWithOptions({
    databaseUrl: sqliteMemoryUrl(`ses-named-4xx-${Date.now()}`),
    features: [...FEATURES],
    sesClient: rejected.client,
    sesFallback: {
      region: 'eu-west-1',
      accessKeyId: 'ses_options_key',
      secretAccessKey: PLANTED,
      from: 'noreply@notivora.test',
    },
    sesIncludeEnv: false,
  })
  await failClient.migrate()
  const failed = await failClient.send({
    idempotencyKey: 'ses-named-4xx',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(failed.deliveries.some((delivery) => delivery.channel === 'email' && delivery.status === 'failed'), true)
  await failClient.dispatch()
  assert.equal(rejected.requests.length, 1)
})

test('the helper posts with its own from even when the host env has another from', async () => {
  await withEnv(
    {
      NOTIVORA_SES_REGION: 'us-east-1',
      NOTIVORA_SES_ACCESS_KEY_ID: 'ses_host_key',
      NOTIVORA_SES_SECRET_ACCESS_KEY: PLANTED,
      NOTIVORA_EMAIL_FROM: 'host@example.com',
    },
    async () => {
      const { notifications, ses } = await createNotivoraForTests({
        features: [...FEATURES],
      })
      await notifications.send({
        idempotencyKey: 'ses-helper-env',
        to: { subjectId: 'user-1', email: 'a@example.com' },
        category: 'transactional',
        channels: ['email'],
        inline: { title: 'Hello', body: 'World' },
      })
      assert.equal(ses.requests[0]?.FromEmailAddress, 'noreply@notivora.test')
      assert.equal(JSON.stringify(ses.requests).includes(PLANTED), false)
    },
  )
})

test('CLI doctor JSON reports sesConfigured and never prints the secret', async () => {
  await withEnv(
    {
      NOTIVORA_SES_REGION: 'eu-west-1',
      NOTIVORA_SES_ACCESS_KEY_ID: 'ses_cli_access_key',
      NOTIVORA_SES_SECRET_ACCESS_KEY: PLANTED,
      NOTIVORA_EMAIL_FROM: 'noreply@notivora.test',
    },
    async () => {
      const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '../bin/notivora.js')
      const dir = mkdtempSync(path.join(tmpdir(), 'notivora-ses-doctor-'))
      const databaseUrl = `sqlite:${path.join(dir, 'doctor.db')}`
      const notifications = createNotivora({
        databaseUrl,
        features: [...FEATURES],
      })
      await notifications.migrate()
      const result = spawnSync(process.execPath, [cli, 'doctor', '--json'], {
        encoding: 'utf8',
        env: {
          ...process.env,
          NOTIVORA_DATABASE_URL: databaseUrl,
          NOTIVORA_FEATURES: 'in-app,ses',
          NOTIVORA_SES_REGION: 'eu-west-1',
          NOTIVORA_SES_ACCESS_KEY_ID: 'ses_cli_access_key',
          NOTIVORA_SES_SECRET_ACCESS_KEY: PLANTED,
          NOTIVORA_EMAIL_FROM: 'noreply@notivora.test',
        },
      })
      assert.equal(result.stdout.includes(PLANTED), false)
      const report = JSON.parse(result.stdout) as { ok: boolean; sesConfigured: boolean; sesPeerInstalled: boolean }
      assert.equal(report.ok, false)
      assert.equal(report.sesConfigured, true)
      assert.equal(report.sesPeerInstalled, false)
    },
  )
})

test('an in-app send succeeds when ses is selected and the peer is missing', async () => {
  await withEnv(
    {
      NOTIVORA_SES_REGION: 'eu-west-1',
      NOTIVORA_SES_ACCESS_KEY_ID: 'ses_test_access_key',
      NOTIVORA_SES_SECRET_ACCESS_KEY: PLANTED,
      NOTIVORA_EMAIL_FROM: 'noreply@notivora.test',
    },
    async () => {
      const notifications = createNotivora({
        databaseUrl: sqliteMemoryUrl(`ses-in-app-${Date.now()}`),
        features: [...FEATURES],
      })
      await notifications.migrate()
      const sent = await notifications.send({
        idempotencyKey: 'ses-in-app-only',
        to: { subjectId: 'user-1' },
        category: 'transactional',
        channels: ['in_app'],
        inline: { title: 'Hello', body: 'World' },
      })
      assert.equal(sent.status, 'sent')
      assert.equal(sent.deliveries[0]?.channel, 'in_app')
    },
  )
})

test('fallback continues to in-app when the SES peer is missing', async () => {
  await withEnv(
    {
      NOTIVORA_SES_REGION: 'eu-west-1',
      NOTIVORA_SES_ACCESS_KEY_ID: 'ses_test_access_key',
      NOTIVORA_SES_SECRET_ACCESS_KEY: PLANTED,
      NOTIVORA_EMAIL_FROM: 'noreply@notivora.test',
    },
    async () => {
      const notifications = createNotivora({
        databaseUrl: sqliteMemoryUrl(`ses-fallback-peer-${Date.now()}`),
        features: ['in-app', 'ses', 'routing'],
        routing: {
          transactional: { mode: 'fallback', channels: ['email', 'in_app'] },
        },
      })
      await notifications.migrate()
      const sent = await notifications.send({
        idempotencyKey: 'ses-fallback-peer',
        to: { subjectId: 'user-1', email: 'a@example.com' },
        category: 'transactional',
        inline: { title: 'Hello', body: 'World' },
      })
      assert.equal(sent.deliveries.length, 1)
      assert.equal(sent.deliveries[0]?.channel, 'in_app')
      assert.equal(sent.deliveries[0]?.status, 'sent')
    },
  )
})

test('a 5xx-equivalent error retries', async () => {
  const failed = createSesFakeClient({
    error: Object.assign(new Error('unavailable'), {
      name: 'InternalFailure',
      $metadata: { httpStatusCode: 500 },
    }),
  })
  const client = createNotivoraWithOptions({
    databaseUrl: sqliteMemoryUrl(`ses-5xx-${Date.now()}`),
    features: [...FEATURES],
    sesClient: failed.client,
    sesFallback: {
      region: 'eu-west-1',
      accessKeyId: 'ses_options_key',
      secretAccessKey: PLANTED,
      from: 'noreply@notivora.test',
    },
    sesIncludeEnv: false,
  })
  await client.migrate()
  const queued = await client.send({
    idempotencyKey: 'ses-5xx',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(queued.deliveries.some((delivery) => delivery.channel === 'email' && delivery.status === 'queued'), true)
})

test('ses plus replies requires a reply domain', async () => {
  const previous = process.env.NOTIVORA_CONFIG_SECRET
  process.env.NOTIVORA_CONFIG_SECRET = 'notivora-config-secret-for-tests'
  try {
    const fake = createSesFakeClient()
    const client = createNotivoraWithOptions({
      databaseUrl: sqliteMemoryUrl(`ses-replies-config-${Date.now()}`),
      features: ['in-app', 'ses', 'replies'],
      sesClient: fake.client,
      sesIncludeEnv: false,
    })
    await client.migrate()
    await client.config.setSecret({
      provider: 'ses',
      values: {
        NOTIVORA_SES_REGION: 'eu-west-1',
        NOTIVORA_SES_ACCESS_KEY_ID: 'ses_config_key',
        NOTIVORA_SES_SECRET_ACCESS_KEY: PLANTED,
        NOTIVORA_EMAIL_FROM: 'noreply@notivora.test',
      },
      actorSubjectId: 'admin-1',
    })
    const missing = await client.config.get()
    const missingDoctor = await client.doctor()
    assert.equal(missing.providers.find((provider) => provider.id === 'ses')?.configured, false)
    assert.equal(missingDoctor.ok, false)
    assert.equal(missingDoctor.next.includes('Set NOTIVORA_REPLY_DOMAIN'), true)
    await client.config.setSecret({
      provider: 'ses',
      values: {
        NOTIVORA_SES_REGION: 'eu-west-1',
        NOTIVORA_SES_ACCESS_KEY_ID: 'ses_config_key',
        NOTIVORA_SES_SECRET_ACCESS_KEY: PLANTED,
        NOTIVORA_EMAIL_FROM: 'noreply@notivora.test',
        NOTIVORA_REPLY_DOMAIN: 'reply.notivora.test',
      },
      actorSubjectId: 'admin-1',
    })
    const listed = await client.config.get()
    const report = await client.doctor()
    assert.equal(listed.providers.find((provider) => provider.id === 'ses')?.configured, true)
    assert.equal(report.sesConfigured, true)
    assert.equal(report.replyDomain, 'reply.notivora.test')
    assert.equal(JSON.stringify(listed).includes(PLANTED), false)
  } finally {
    if (previous === undefined) delete process.env.NOTIVORA_CONFIG_SECRET
    else process.env.NOTIVORA_CONFIG_SECRET = previous
  }
})

test('config.get reports ses configured and never returns the secret', async () => {
  const previous = process.env.NOTIVORA_CONFIG_SECRET
  process.env.NOTIVORA_CONFIG_SECRET = 'notivora-config-secret-for-tests'
  try {
    const client = createNotivora({
      databaseUrl: sqliteMemoryUrl(`ses-config-${Date.now()}`),
      features: [...FEATURES],
    })
    await client.migrate()
    await client.config.setSecret({
      provider: 'ses',
      values: {
        NOTIVORA_SES_REGION: 'eu-west-1',
        NOTIVORA_SES_ACCESS_KEY_ID: 'ses_config_key',
        NOTIVORA_SES_SECRET_ACCESS_KEY: PLANTED,
        NOTIVORA_EMAIL_FROM: 'noreply@notivora.test',
      },
      actorSubjectId: 'admin-1',
    })
    const listed = await client.config.get()
    assert.equal(JSON.stringify(listed).includes(PLANTED), false)
    assert.equal(listed.providers.find((provider) => provider.id === 'ses')?.configured, true)
  } finally {
    if (previous === undefined) delete process.env.NOTIVORA_CONFIG_SECRET
    else process.env.NOTIVORA_CONFIG_SECRET = previous
  }
})
