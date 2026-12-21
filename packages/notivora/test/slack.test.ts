import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createNotivora } from '../dist/server/index.js'
import { createNotivoraForTests } from '../dist/testing/index.js'
import { signSlackRequest } from '../dist/channels/slack-signature.js'
import { openDriver, sqliteMemoryUrl } from '../dist/storage/driver.js'

const FEATURES = ['in-app', 'slack'] as const
const SLACK_URL = 'https://hooks.slack.com/services/T/B/secret'
const PLANTED = 'hooks.slack.com/services/T/B/secret'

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

async function registerOwner(
  handler: (request: Request) => Promise<Response>,
  tenantId = 'acme',
  url = SLACK_URL,
) {
  const response = await handler(
    new Request('http://notivora.local/notivora/endpoints', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-subject-id': 'owner-1',
        'x-tenant-id': tenantId,
        'x-role': 'owner',
      },
      body: JSON.stringify({ channel: 'slack', url }),
    }),
  )
  assert.equal(response.status, 200)
  return (await response.json()) as { id: string }
}

test('owner register then send posts the text once', async () => {
  const { handler, notifications, slack } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  await registerOwner(handler)
  const sent = await notifications.send({
    idempotencyKey: 'slack-once',
    tenantId: 'acme',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['slack'],
    inline: { body: 'Invoice inv_1 is paid.' },
  })
  assert.equal(sent.status, 'sent')
  assert.equal(slack.requests.length, 1)
  assert.equal(slack.requests[0]?.url, SLACK_URL)
  assert.equal(slack.requests[0]?.text, 'Invoice inv_1 is paid.')
  assert.deepEqual(slack.requests[0]?.keys, ['text'])

  const replay = await notifications.send({
    idempotencyKey: 'slack-once',
    tenantId: 'acme',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['slack'],
    inline: { body: 'Invoice inv_2 is paid.' },
  })
  assert.equal(replay.notificationId, sent.notificationId)
  assert.equal(slack.requests.length, 1)
})

test('a different tenant does not use that URL', async () => {
  const { handler, notifications, slack } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  await registerOwner(handler, 'acme')
  const sent = await notifications.send({
    idempotencyKey: 'slack-other-tenant',
    tenantId: 'other',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app', 'slack'],
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(sent.deliveries.some((delivery) => delivery.channel === 'in_app' && delivery.status === 'sent'), true)
  assert.equal(
    sent.deliveries.some(
      (delivery) => delivery.channel === 'slack' && delivery.status === 'skipped' && delivery.code === 'ADDRESS_MISSING',
    ),
    true,
  )
  assert.equal(slack.requests.length, 0)
})

test('revoke then send does not fetch', async () => {
  const { handler, notifications, slack } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const created = await registerOwner(handler)
  const revoked = await handler(
    new Request(`http://notivora.local/notivora/endpoints/${created.id}`, {
      method: 'DELETE',
      headers: {
        'x-subject-id': 'owner-1',
        'x-tenant-id': 'acme',
        'x-role': 'owner',
      },
    }),
  )
  assert.equal(revoked.status, 200)
  const sent = await notifications.send({
    idempotencyKey: 'slack-revoked',
    tenantId: 'acme',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app', 'slack'],
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(sent.deliveries.some((delivery) => delivery.channel === 'in_app' && delivery.status === 'sent'), true)
  assert.equal(
    sent.deliveries.some(
      (delivery) => delivery.channel === 'slack' && delivery.status === 'skipped' && delivery.code === 'ADDRESS_MISSING',
    ),
    true,
  )
  assert.equal(slack.requests.length, 0)
})

test('doctor JSON and error messages do not contain the webhook secret path', async () => {
  const databaseUrl = sqliteMemoryUrl(`slack-redact-${Date.now()}`)
  const notifications = createNotivora({
    databaseUrl,
    features: [...FEATURES],
    fetch: async () => new Response(`invalid ${SLACK_URL}`, { status: 400 }),
  })
  await notifications.migrate()
  await notifications.endpoints.register({ tenantId: 'acme', channel: 'slack', url: SLACK_URL })
  const report = await notifications.doctor()
  const doctorJson = JSON.stringify(report)
  assert.equal(doctorJson.includes(PLANTED), false)
  assert.equal(doctorJson.includes(SLACK_URL), false)

  const sent = await notifications.send({
    idempotencyKey: 'slack-4xx-redact',
    tenantId: 'acme',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['slack'],
    inline: { body: 'Hello' },
  })
  assert.equal(sent.deliveries.some((delivery) => delivery.channel === 'slack' && delivery.status === 'failed'), true)
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ last_error_code: string | null }>(
      'SELECT last_error_code FROM notivora_deliveries WHERE notification_id = ?',
      [sent.notificationId],
    )
    assert.equal((row?.last_error_code ?? '').includes(PLANTED), false)
    assert.equal((row?.last_error_code ?? '').includes(SLACK_URL), false)
  } finally {
    await driver.close()
  }
})

test('member still cannot register', async () => {
  const { handler, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const response = await handler(
    new Request('http://notivora.local/notivora/endpoints', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-subject-id': 'member-1',
        'x-tenant-id': 'acme',
        'x-role': 'member',
      },
      body: JSON.stringify({ channel: 'slack', url: SLACK_URL }),
    }),
  )
  assert.equal(response.status, 403)
  assert.equal(((await response.json()) as { code: string }).code, 'FORBIDDEN')
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ n: number }>('SELECT COUNT(*) AS n FROM notivora_endpoints')
    assert.equal(Number(row?.n ?? 0), 0)
  } finally {
    await driver.close()
  }
})

test('HTTP 4xx fails and HTTP 5xx retries', async () => {
  const failUrl = sqliteMemoryUrl(`slack-4xx-${Date.now()}`)
  const failed = createNotivora({
    databaseUrl: failUrl,
    features: [...FEATURES],
    fetch: async () => new Response('invalid_payload', { status: 400 }),
  })
  await failed.migrate()
  await failed.endpoints.register({ tenantId: 'acme', channel: 'slack', url: SLACK_URL })
  const rejected = await failed.send({
    idempotencyKey: 'slack-4xx',
    tenantId: 'acme',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['slack'],
    inline: { body: 'Hello' },
  })
  assert.equal(rejected.deliveries.some((delivery) => delivery.channel === 'slack' && delivery.status === 'failed'), true)

  const retryUrl = sqliteMemoryUrl(`slack-5xx-${Date.now()}`)
  const retrying = createNotivora({
    databaseUrl: retryUrl,
    features: [...FEATURES],
    fetch: async () => new Response('unavailable', { status: 503 }),
  })
  await retrying.migrate()
  await retrying.endpoints.register({ tenantId: 'acme', channel: 'slack', url: SLACK_URL })
  const queued = await retrying.send({
    idempotencyKey: 'slack-5xx',
    tenantId: 'acme',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['slack'],
    inline: { body: 'Hello' },
  })
  assert.equal(queued.deliveries.some((delivery) => delivery.channel === 'slack' && delivery.status === 'queued'), true)
})

test('send-only Slack doctor stays ok without the signing secret', async () => {
  await withEnv({ NOTIVORA_SLACK_SIGNING_SECRET: undefined }, async () => {
    const databaseUrl = sqliteMemoryUrl(`doctor-slack-${Date.now()}`)
    const notifications = createNotivora({ databaseUrl, features: 'slack' })
    await notifications.migrate()
    const report = await notifications.doctor()
    assert.equal(report.ok, true)
    assert.equal(report.providers.find((provider) => provider.id === 'slack')?.configured, true)
    assert.equal(JSON.stringify(report).includes('NOTIVORA_SLACK_SIGNING_SECRET'), false)
  })
})

test('Slack with actions is not ok until the signing secret is set', async () => {
  await withEnv(
    {
      NOTIVORA_SLACK_SIGNING_SECRET: undefined,
      NOTIVORA_ACTION_SECRET: 'action-secret-for-doctor',
    },
    async () => {
      const databaseUrl = sqliteMemoryUrl(`doctor-slack-actions-${Date.now()}`)
      const notifications = createNotivora({ databaseUrl, features: ['slack', 'actions'] })
      await notifications.migrate()
      const missing = await notifications.doctor()
      assert.equal(missing.ok, false)
      assert.equal(missing.providers.find((provider) => provider.id === 'slack')?.configured, false)
      assert.equal(missing.next.some((hint) => hint.includes('NOTIVORA_SLACK_SIGNING_SECRET')), true)
    },
  )
  await withEnv(
    {
      NOTIVORA_SLACK_SIGNING_SECRET: 'slack-signing-secret-for-doctor',
      NOTIVORA_ACTION_SECRET: 'action-secret-for-doctor',
    },
    async () => {
      const databaseUrl = sqliteMemoryUrl(`doctor-slack-actions-ready-${Date.now()}`)
      const notifications = createNotivora({ databaseUrl, features: ['slack', 'actions'] })
      await notifications.migrate()
      const ready = await notifications.doctor()
      assert.equal(ready.ok, true)
      assert.equal(ready.providers.find((provider) => provider.id === 'slack')?.configured, true)
      assert.equal(JSON.stringify(ready).includes('slack-signing-secret-for-doctor'), false)
    },
  )
})

test('Slack with replies is not ok until the signing secret is set', async () => {
  await withEnv({ NOTIVORA_SLACK_SIGNING_SECRET: undefined }, async () => {
    const databaseUrl = sqliteMemoryUrl(`doctor-slack-replies-${Date.now()}`)
    const notifications = createNotivora({ databaseUrl, features: ['slack', 'replies'] })
    await notifications.migrate()
    const report = await notifications.doctor()
    assert.equal(report.ok, false)
    assert.equal(report.providers.find((provider) => provider.id === 'slack')?.configured, false)
  })
})

test('a send without tenantId skips Slack when only a workspace webhook is registered', async () => {
  const { handler, notifications, slack } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  await registerOwner(handler)
  const sent = await notifications.send({
    idempotencyKey: 'slack-no-tenant',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app', 'slack'],
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(sent.deliveries.some((delivery) => delivery.channel === 'in_app' && delivery.status === 'sent'), true)
  assert.equal(
    sent.deliveries.some(
      (delivery) => delivery.channel === 'slack' && delivery.status === 'skipped' && delivery.code === 'ADDRESS_MISSING',
    ),
    true,
  )
  assert.equal(slack.requests.length, 0)
})

test('a personal send uses the install Slack webhook', async () => {
  const { notifications, slack } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  await notifications.endpoints.register({ channel: 'slack', url: SLACK_URL })
  const sent = await notifications.send({
    idempotencyKey: 'slack-personal',
    to: { subjectId: 'admin-1' },
    category: 'transactional',
    channels: ['slack'],
    inline: { body: 'Personal notice.' },
  })
  assert.equal(sent.status, 'sent')
  assert.equal(slack.requests.length, 1)
  assert.equal(slack.requests[0]?.url, SLACK_URL)
})

test('re-register posts to the new URL only', async () => {
  const { handler, notifications, slack } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  await registerOwner(handler)
  const nextUrl = 'https://hooks.slack.com/services/T/B/replacement'
  await registerOwner(handler, 'acme', nextUrl)
  await notifications.send({
    idempotencyKey: 'slack-reregister',
    tenantId: 'acme',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['slack'],
    inline: { body: 'Hello' },
  })
  assert.equal(slack.requests.length, 1)
  assert.equal(slack.requests[0]?.url, nextUrl)
})

test('an audience send posts Slack once for the tenant', async () => {
  const { notifications, slack } = await createNotivoraForTests({
    features: ['in-app', 'slack', 'audiences'],
    resolveTenantRecipients: async () => [
      { subjectId: 'user-owner', role: 'owner' },
      { subjectId: 'user-member-1', role: 'member' },
      { subjectId: 'user-member-2', role: 'member' },
    ],
  })
  await notifications.endpoints.register({ tenantId: 'acme', channel: 'slack', url: SLACK_URL })
  const sent = await notifications.send({
    idempotencyKey: 'slack-audience',
    tenantId: 'acme',
    audience: { roles: ['owner', 'member'], exceptActor: false },
    category: 'transactional',
    channels: ['in_app', 'slack'],
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(sent.deliveries.filter((delivery) => delivery.channel === 'slack' && delivery.status === 'sent').length, 1)
  assert.equal(slack.requests.length, 1)
  assert.equal(slack.requests[0]?.text, 'World')
})

test('a custom webhook URL is redacted in the stored error', async () => {
  const customUrl = 'https://example.com/hooks/secret-webhook-do-not-leak'
  const databaseUrl = sqliteMemoryUrl(`slack-custom-redact-${Date.now()}`)
  const notifications = createNotivora({
    databaseUrl,
    features: [...FEATURES],
    fetch: async () => new Response(`invalid ${customUrl}`, { status: 400 }),
  })
  await notifications.migrate()
  await notifications.endpoints.register({ tenantId: 'acme', channel: 'slack', url: customUrl })
  const sent = await notifications.send({
    idempotencyKey: 'slack-custom-redact',
    tenantId: 'acme',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['slack'],
    inline: { body: 'Hello' },
  })
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ last_error_code: string | null }>(
      'SELECT last_error_code FROM notivora_deliveries WHERE notification_id = ?',
      [sent.notificationId],
    )
    assert.equal((row?.last_error_code ?? '').includes('secret-webhook-do-not-leak'), false)
    assert.equal((row?.last_error_code ?? '').includes(customUrl), false)
  } finally {
    await driver.close()
  }
})

test('a thrown fetch retries and does not store the webhook URL', async () => {
  const databaseUrl = sqliteMemoryUrl(`slack-throw-${Date.now()}`)
  const notifications = createNotivora({
    databaseUrl,
    features: [...FEATURES],
    fetch: async () => {
      throw new Error(`connect failed ${SLACK_URL}`)
    },
  })
  await notifications.migrate()
  await notifications.endpoints.register({ tenantId: 'acme', channel: 'slack', url: SLACK_URL })
  const sent = await notifications.send({
    idempotencyKey: 'slack-throw',
    tenantId: 'acme',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['slack'],
    inline: { body: 'Hello' },
  })
  assert.equal(sent.deliveries.some((delivery) => delivery.channel === 'slack' && delivery.status === 'queued'), true)
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ last_error_code: string | null }>(
      'SELECT last_error_code FROM notivora_deliveries WHERE notification_id = ?',
      [sent.notificationId],
    )
    assert.equal(row?.last_error_code, 'TRANSPORT_ERROR')
    assert.equal((row?.last_error_code ?? '').includes(PLANTED), false)
  } finally {
    await driver.close()
  }
})

test('the Slack webhook rejects a missing signature', async () => {
  const { handler } = await createNotivoraForTests({ features: [...FEATURES] })
  const response = await handler(
    new Request('http://notivora.local/notivora/webhooks/slack', {
      method: 'POST',
      body: '{}',
    }),
  )
  assert.equal(response.status, 401)
})

test('CLI doctor JSON does not contain the webhook secret path', async () => {
  const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '../bin/notivora.js')
  const dir = mkdtempSync(path.join(tmpdir(), 'notivora-slack-doctor-'))
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NOTIVORA_DATABASE_URL: `sqlite:${path.join(dir, 'doctor.db')}`,
    NOTIVORA_FEATURES: 'slack',
  }
  delete env.NOTIVORA_SLACK_SIGNING_SECRET
  const migrated = spawnSync(process.execPath, [cli, 'migrate'], { encoding: 'utf8', env })
  assert.equal(migrated.status, 0)
  const result = spawnSync(process.execPath, [cli, 'doctor', '--json'], { encoding: 'utf8', env })
  assert.equal(result.stdout.includes(PLANTED), false)
  assert.equal(result.stdout.includes('hooks.slack.com/services'), false)
  const report = JSON.parse(result.stdout) as { ok: boolean }
  assert.equal(report.ok, true)
})

test('config.get reports slack configured and never returns the signing secret', async () => {
  const previous = process.env.NOTIVORA_CONFIG_SECRET
  process.env.NOTIVORA_CONFIG_SECRET = 'notivora-config-secret-for-tests'
  const planted = 'slack-signing-secret-do-not-leak'
  try {
    const client = createNotivora({
      databaseUrl: sqliteMemoryUrl(`slack-config-${Date.now()}`),
      features: ['slack', 'actions'],
    })
    await client.migrate()
    await client.config.setSecret({
      provider: 'slack',
      values: { NOTIVORA_SLACK_SIGNING_SECRET: planted },
      actorSubjectId: 'admin-1',
    })
    await client.config.setSecret({
      provider: 'actions',
      values: { NOTIVORA_ACTION_SECRET: 'action-secret-for-config' },
      actorSubjectId: 'admin-1',
    })
    const listed = await client.config.get()
    assert.equal(JSON.stringify(listed).includes(planted), false)
    assert.equal(listed.providers.find((provider) => provider.id === 'slack')?.configured, true)
  } finally {
    if (previous === undefined) delete process.env.NOTIVORA_CONFIG_SECRET
    else process.env.NOTIVORA_CONFIG_SECRET = previous
  }
})

test('HTTP 5xx retries after backoff and posts again', async () => {
  let calls = 0
  const clockStart = '2026-01-01T00:00:00.000Z'
  let current = new Date(clockStart)
  const clock = {
    now() {
      return current
    },
    advance(ms: number) {
      current = new Date(current.getTime() + ms)
    },
  }
  const { handler, notifications } = await createNotivoraForTests({
    features: [...FEATURES],
    clock,
    fetch: async () => {
      calls += 1
      if (calls === 1) return new Response('unavailable', { status: 503 })
      return new Response('ok', { status: 200 })
    },
  })
  await registerOwner(handler)
  const sent = await notifications.send({
    idempotencyKey: 'slack-503-retry',
    tenantId: 'acme',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['slack'],
    inline: { body: 'Retry' },
  })
  assert.equal(sent.status, 'queued')
  assert.equal(calls, 1)
  clock.advance(60_000)
  await notifications.dispatch()
  assert.equal(calls, 2)
})

test('HTTP 429 fails and does not retry', async () => {
  const { handler, notifications } = await createNotivoraForTests({
    features: [...FEATURES],
    fetch: async () => new Response('rate_limited', { status: 429 }),
  })
  await registerOwner(handler)
  const sent = await notifications.send({
    idempotencyKey: 'slack-429',
    tenantId: 'acme',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['slack'],
    inline: { body: 'Hello' },
  })
  assert.equal(sent.deliveries.some((delivery) => delivery.channel === 'slack' && delivery.status === 'failed'), true)
})

test('a workspace that disables slack does not post', async () => {
  const { handler, notifications, slack } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  await registerOwner(handler)
  await notifications.config.setFeatures({
    features: ['in-app'],
    actorSubjectId: 'admin-1',
  })
  await assert.rejects(
    () =>
      notifications.send({
        idempotencyKey: 'slack-disabled',
        tenantId: 'acme',
        to: { subjectId: 'user-1' },
        category: 'transactional',
        channels: ['slack'],
        inline: { body: 'Hello' },
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'CHANNEL_NOT_ENABLED',
  )
  assert.equal(slack.requests.length, 0)
})

test('a signed Slack message correlates to the open reply window', async () => {
  const { handler, notifications, replies } = await createNotivoraForTests({
    features: ['in-app', 'slack', 'replies'],
  })
  await registerOwner(handler)
  const sent = await notifications.send({
    idempotencyKey: 'slack-reply-one',
    tenantId: 'acme',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['slack'],
    inline: { body: 'Can you confirm?' },
    expectsReply: true,
  })
  const rawBody = JSON.stringify({
    type: 'event_callback',
    event_id: 'Ev_slack_reply_1',
    event: { type: 'message', text: 'Confirmed.' },
  })
  const timestamp = String(Math.floor(Date.now() / 1000))
  const response = await handler(
    new Request('http://notivora.local/notivora/webhooks/slack', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-slack-request-timestamp': timestamp,
        'x-slack-signature': signSlackRequest({
          signingSecret: 'slack_test_helper_signing_secret',
          timestamp,
          rawBody,
        }),
      },
      body: rawBody,
    }),
  )
  assert.equal(response.status, 200)
  assert.equal(replies.calls.length, 1)
  assert.equal(replies.calls[0]?.correlation, 'latest_open_window')
  assert.equal(replies.calls[0]?.notificationId, sent.notificationId)
})

test('send-only Slack still posts when the signing secret is unset', async () => {
  await withEnv({ NOTIVORA_SLACK_SIGNING_SECRET: undefined }, async () => {
    const { handler, notifications, slack } = await createNotivoraForTests({
      features: [...FEATURES],
    })
    await registerOwner(handler)
    const sent = await notifications.send({
      idempotencyKey: 'slack-no-signing-secret',
      tenantId: 'acme',
      to: { subjectId: 'user-1' },
      category: 'transactional',
      channels: ['slack'],
      inline: { body: 'Hello' },
    })
    assert.equal(sent.status, 'sent')
    assert.equal(slack.requests.length, 1)
  })
})

test('Slack action sends include URL buttons', async () => {
  const { handler, notifications, slack } = await createNotivoraForTests({
    features: ['in-app', 'slack', 'actions'],
  })
  await registerOwner(handler)
  await notifications.send({
    idempotencyKey: 'slack-action-buttons',
    tenantId: 'acme',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['slack'],
    inline: { body: 'Please approve.' },
    actions: [{ id: 'approve', label: 'Approve' }],
  })
  assert.equal(slack.requests.length, 1)
  assert.equal(slack.requests[0]?.keys.includes('blocks'), true)
})
