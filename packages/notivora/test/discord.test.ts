import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createNotivora } from '../dist/server/index.js'
import { createNotivoraForTests, signDiscordTestRequest } from '../dist/testing/index.js'
import { openDriver, sqliteMemoryUrl } from '../dist/storage/driver.js'

const FEATURES = ['in-app', 'discord'] as const
const DISCORD_URL = 'https://discord.com/api/webhooks/1/secret-discord-do-not-leak'
const PLANTED = 'discord.com/api/webhooks/1/secret-discord-do-not-leak'
const SLACK_URL = 'https://hooks.slack.com/services/T/B/secret'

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
  url = DISCORD_URL,
  channel: 'discord' | 'slack' = 'discord',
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
      body: JSON.stringify({ channel, url }),
    }),
  )
  assert.equal(response.status, 200)
  return (await response.json()) as { id: string }
}

test('owner register then send posts the content once', async () => {
  const { handler, notifications, discord } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  await registerOwner(handler)
  const sent = await notifications.send({
    idempotencyKey: 'discord-once',
    tenantId: 'acme',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['discord'],
    inline: { body: 'Invoice inv_1 is paid.' },
  })
  assert.equal(sent.status, 'sent')
  assert.equal(discord.requests.length, 1)
  assert.equal(discord.requests[0]?.url, `${DISCORD_URL}?wait=true`)
  assert.equal(discord.requests[0]?.content, 'Invoice inv_1 is paid.')
  assert.deepEqual(discord.requests[0]?.keys, ['content'])

  const replay = await notifications.send({
    idempotencyKey: 'discord-once',
    tenantId: 'acme',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['discord'],
    inline: { body: 'Invoice inv_2 is paid.' },
  })
  assert.equal(replay.notificationId, sent.notificationId)
  assert.equal(discord.requests.length, 1)
})

test('revoke then send does not fetch', async () => {
  const { handler, notifications, discord } = await createNotivoraForTests({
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
    idempotencyKey: 'discord-revoked',
    tenantId: 'acme',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app', 'discord'],
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(sent.deliveries.some((delivery) => delivery.channel === 'in_app' && delivery.status === 'sent'), true)
  assert.equal(
    sent.deliveries.some(
      (delivery) => delivery.channel === 'discord' && delivery.status === 'skipped' && delivery.code === 'ADDRESS_MISSING',
    ),
    true,
  )
  assert.equal(discord.requests.length, 0)
})

test('member registration is still 403', async () => {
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
      body: JSON.stringify({ channel: 'discord', url: DISCORD_URL }),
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

test('a Slack endpoint is not used for a Discord send', async () => {
  const { handler, notifications, discord, slack } = await createNotivoraForTests({
    features: ['in-app', 'slack', 'discord'],
  })
  await registerOwner(handler, 'acme', SLACK_URL, 'slack')
  const sent = await notifications.send({
    idempotencyKey: 'discord-not-slack',
    tenantId: 'acme',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app', 'discord'],
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(sent.deliveries.some((delivery) => delivery.channel === 'in_app' && delivery.status === 'sent'), true)
  assert.equal(
    sent.deliveries.some(
      (delivery) => delivery.channel === 'discord' && delivery.status === 'skipped' && delivery.code === 'ADDRESS_MISSING',
    ),
    true,
  )
  assert.equal(discord.requests.length, 0)
  assert.equal(slack.requests.length, 0)
})

test('doctor JSON and error messages do not contain the webhook path secret', async () => {
  const databaseUrl = sqliteMemoryUrl(`discord-redact-${Date.now()}`)
  const notifications = createNotivora({
    databaseUrl,
    features: [...FEATURES],
    fetch: async () => new Response(`invalid ${DISCORD_URL}`, { status: 400 }),
  })
  await notifications.migrate()
  await notifications.endpoints.register({ tenantId: 'acme', channel: 'discord', url: DISCORD_URL })
  const report = await notifications.doctor()
  const doctorJson = JSON.stringify(report)
  assert.equal(doctorJson.includes(PLANTED), false)
  assert.equal(doctorJson.includes(DISCORD_URL), false)

  const sent = await notifications.send({
    idempotencyKey: 'discord-4xx-redact',
    tenantId: 'acme',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['discord'],
    inline: { body: 'Hello' },
  })
  assert.equal(sent.deliveries.some((delivery) => delivery.channel === 'discord' && delivery.status === 'failed'), true)
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ last_error_code: string | null }>(
      'SELECT last_error_code FROM notivora_deliveries WHERE notification_id = ?',
      [sent.notificationId],
    )
    assert.equal((row?.last_error_code ?? '').includes(PLANTED), false)
    assert.equal((row?.last_error_code ?? '').includes(DISCORD_URL), false)
  } finally {
    await driver.close()
  }
})

test('send-only Discord doctor stays ok without the public key', async () => {
  await withEnv({ NOTIVORA_DISCORD_PUBLIC_KEY: undefined }, async () => {
    const databaseUrl = sqliteMemoryUrl(`doctor-discord-${Date.now()}`)
    const notifications = createNotivora({ databaseUrl, features: 'discord' })
    await notifications.migrate()
    const report = await notifications.doctor()
    assert.equal(report.ok, true)
    assert.equal(report.providers.find((provider) => provider.id === 'discord')?.configured, true)
    assert.equal(JSON.stringify(report).includes('NOTIVORA_DISCORD_PUBLIC_KEY'), false)
  })
})

test('Discord with actions is not ok until the public key is set', async () => {
  await withEnv(
    {
      NOTIVORA_DISCORD_PUBLIC_KEY: undefined,
      NOTIVORA_ACTION_SECRET: 'action-secret-for-doctor',
    },
    async () => {
      const databaseUrl = sqliteMemoryUrl(`doctor-discord-actions-${Date.now()}`)
      const notifications = createNotivora({ databaseUrl, features: ['discord', 'actions'] })
      await notifications.migrate()
      const missing = await notifications.doctor()
      assert.equal(missing.ok, false)
      assert.equal(missing.providers.find((provider) => provider.id === 'discord')?.configured, false)
      assert.equal(missing.next.some((hint) => hint.includes('NOTIVORA_DISCORD_PUBLIC_KEY')), true)
    },
  )
  await withEnv(
    {
      NOTIVORA_DISCORD_PUBLIC_KEY: 'discord-public-key-for-doctor',
      NOTIVORA_ACTION_SECRET: 'action-secret-for-doctor',
    },
    async () => {
      const databaseUrl = sqliteMemoryUrl(`doctor-discord-actions-ready-${Date.now()}`)
      const notifications = createNotivora({ databaseUrl, features: ['discord', 'actions'] })
      await notifications.migrate()
      const ready = await notifications.doctor()
      assert.equal(ready.ok, true)
      assert.equal(ready.providers.find((provider) => provider.id === 'discord')?.configured, true)
      assert.equal(JSON.stringify(ready).includes('discord-public-key-for-doctor'), false)
    },
  )
})

test('Discord with replies is not ok until the public key is set', async () => {
  await withEnv({ NOTIVORA_DISCORD_PUBLIC_KEY: undefined }, async () => {
    const databaseUrl = sqliteMemoryUrl(`doctor-discord-replies-${Date.now()}`)
    const notifications = createNotivora({ databaseUrl, features: ['discord', 'replies'] })
    await notifications.migrate()
    const report = await notifications.doctor()
    assert.equal(report.ok, false)
    assert.equal(report.providers.find((provider) => provider.id === 'discord')?.configured, false)
  })
})

test('HTTP 4xx fails and HTTP 5xx retries', async () => {
  const failUrl = sqliteMemoryUrl(`discord-4xx-${Date.now()}`)
  const failed = createNotivora({
    databaseUrl: failUrl,
    features: [...FEATURES],
    fetch: async () => new Response('invalid_payload', { status: 400 }),
  })
  await failed.migrate()
  await failed.endpoints.register({ tenantId: 'acme', channel: 'discord', url: DISCORD_URL })
  const rejected = await failed.send({
    idempotencyKey: 'discord-4xx',
    tenantId: 'acme',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['discord'],
    inline: { body: 'Hello' },
  })
  assert.equal(rejected.deliveries.some((delivery) => delivery.channel === 'discord' && delivery.status === 'failed'), true)

  const retryUrl = sqliteMemoryUrl(`discord-5xx-${Date.now()}`)
  const retrying = createNotivora({
    databaseUrl: retryUrl,
    features: [...FEATURES],
    fetch: async () => new Response('unavailable', { status: 503 }),
  })
  await retrying.migrate()
  await retrying.endpoints.register({ tenantId: 'acme', channel: 'discord', url: DISCORD_URL })
  const queued = await retrying.send({
    idempotencyKey: 'discord-5xx',
    tenantId: 'acme',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['discord'],
    inline: { body: 'Hello' },
  })
  assert.equal(queued.deliveries.some((delivery) => delivery.channel === 'discord' && delivery.status === 'queued'), true)
})

test('a send without tenantId skips Discord when only a workspace webhook is registered', async () => {
  const { handler, notifications, discord } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  await registerOwner(handler)
  const sent = await notifications.send({
    idempotencyKey: 'discord-no-tenant',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app', 'discord'],
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(sent.deliveries.some((delivery) => delivery.channel === 'in_app' && delivery.status === 'sent'), true)
  assert.equal(
    sent.deliveries.some(
      (delivery) => delivery.channel === 'discord' && delivery.status === 'skipped' && delivery.code === 'ADDRESS_MISSING',
    ),
    true,
  )
  assert.equal(discord.requests.length, 0)
})

test('a personal send uses the install Discord webhook', async () => {
  const { notifications, discord } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  await notifications.endpoints.register({ channel: 'discord', url: DISCORD_URL })
  const sent = await notifications.send({
    idempotencyKey: 'discord-personal',
    to: { subjectId: 'admin-1' },
    category: 'transactional',
    channels: ['discord'],
    inline: { body: 'Personal notice.' },
  })
  assert.equal(sent.status, 'sent')
  assert.equal(discord.requests.length, 1)
  assert.equal(discord.requests[0]?.url, `${DISCORD_URL}?wait=true`)
})

test('the Discord webhook rejects a missing signature', async () => {
  const { handler } = await createNotivoraForTests({ features: [...FEATURES] })
  const response = await handler(
    new Request('http://notivora.local/notivora/webhooks/discord', {
      method: 'POST',
      body: '{}',
    }),
  )
  assert.equal(response.status, 401)
})

test('CLI doctor JSON does not contain the webhook path secret', async () => {
  const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '../bin/notivora.js')
  const dir = mkdtempSync(path.join(tmpdir(), 'notivora-discord-doctor-'))
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NOTIVORA_DATABASE_URL: `sqlite:${path.join(dir, 'doctor.db')}`,
    NOTIVORA_FEATURES: 'discord',
  }
  delete env.NOTIVORA_DISCORD_PUBLIC_KEY
  const migrated = spawnSync(process.execPath, [cli, 'migrate'], { encoding: 'utf8', env })
  assert.equal(migrated.status, 0)
  const result = spawnSync(process.execPath, [cli, 'doctor', '--json'], { encoding: 'utf8', env })
  assert.equal(result.stdout.includes(PLANTED), false)
  assert.equal(result.stdout.includes('discord.com/api/webhooks'), false)
  const report = JSON.parse(result.stdout) as { ok: boolean }
  assert.equal(report.ok, true)
})

test('a different tenant does not use that URL', async () => {
  const { handler, notifications, discord } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  await registerOwner(handler, 'acme')
  const sent = await notifications.send({
    idempotencyKey: 'discord-other-tenant',
    tenantId: 'other',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app', 'discord'],
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(sent.deliveries.some((delivery) => delivery.channel === 'in_app' && delivery.status === 'sent'), true)
  assert.equal(
    sent.deliveries.some(
      (delivery) => delivery.channel === 'discord' && delivery.status === 'skipped' && delivery.code === 'ADDRESS_MISSING',
    ),
    true,
  )
  assert.equal(discord.requests.length, 0)
})

test('re-register posts to the new URL only', async () => {
  const { handler, notifications, discord } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  await registerOwner(handler)
  const nextUrl = 'https://discord.com/api/webhooks/1/replacement-webhook'
  await registerOwner(handler, 'acme', nextUrl)
  await notifications.send({
    idempotencyKey: 'discord-reregister',
    tenantId: 'acme',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['discord'],
    inline: { body: 'Hello' },
  })
  assert.equal(discord.requests.length, 1)
  assert.equal(discord.requests[0]?.url, `${nextUrl}?wait=true`)
})

test('an audience send posts Discord once for the tenant', async () => {
  const { notifications, discord } = await createNotivoraForTests({
    features: ['in-app', 'discord', 'audiences'],
    resolveTenantRecipients: async () => [
      { subjectId: 'user-owner', role: 'owner' },
      { subjectId: 'user-member-1', role: 'member' },
      { subjectId: 'user-member-2', role: 'member' },
    ],
  })
  await notifications.endpoints.register({ tenantId: 'acme', channel: 'discord', url: DISCORD_URL })
  const sent = await notifications.send({
    idempotencyKey: 'discord-audience',
    tenantId: 'acme',
    audience: { roles: ['owner', 'member'], exceptActor: false },
    category: 'transactional',
    channels: ['in_app', 'discord'],
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(sent.deliveries.filter((delivery) => delivery.channel === 'discord' && delivery.status === 'sent').length, 1)
  assert.equal(discord.requests.length, 1)
  assert.equal(discord.requests[0]?.content, 'World')
})

test('a custom webhook URL is redacted in the stored error', async () => {
  const customUrl = 'https://example.com/hooks/secret-discord-do-not-leak'
  const databaseUrl = sqliteMemoryUrl(`discord-custom-redact-${Date.now()}`)
  const notifications = createNotivora({
    databaseUrl,
    features: [...FEATURES],
    fetch: async () => new Response(`invalid ${customUrl}`, { status: 400 }),
  })
  await notifications.migrate()
  await notifications.endpoints.register({ tenantId: 'acme', channel: 'discord', url: customUrl })
  const sent = await notifications.send({
    idempotencyKey: 'discord-custom-redact',
    tenantId: 'acme',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['discord'],
    inline: { body: 'Hello' },
  })
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ last_error_code: string | null }>(
      'SELECT last_error_code FROM notivora_deliveries WHERE notification_id = ?',
      [sent.notificationId],
    )
    assert.equal((row?.last_error_code ?? '').includes('secret-discord-do-not-leak'), false)
    assert.equal((row?.last_error_code ?? '').includes(customUrl), false)
  } finally {
    await driver.close()
  }
})

test('a thrown fetch retries and does not store the webhook URL', async () => {
  const databaseUrl = sqliteMemoryUrl(`discord-throw-${Date.now()}`)
  const notifications = createNotivora({
    databaseUrl,
    features: [...FEATURES],
    fetch: async () => {
      throw new Error(`connect failed ${DISCORD_URL}`)
    },
  })
  await notifications.migrate()
  await notifications.endpoints.register({ tenantId: 'acme', channel: 'discord', url: DISCORD_URL })
  const sent = await notifications.send({
    idempotencyKey: 'discord-throw',
    tenantId: 'acme',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['discord'],
    inline: { body: 'Hello' },
  })
  assert.equal(sent.deliveries.some((delivery) => delivery.channel === 'discord' && delivery.status === 'queued'), true)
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

test('HTTP 5xx retries after backoff and posts again', async () => {
  let calls = 0
  let current = new Date('2026-01-01T00:00:00.000Z')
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
      return new Response(null, { status: 204 })
    },
  })
  await registerOwner(handler)
  const sent = await notifications.send({
    idempotencyKey: 'discord-503-retry',
    tenantId: 'acme',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['discord'],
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
    idempotencyKey: 'discord-429',
    tenantId: 'acme',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['discord'],
    inline: { body: 'Hello' },
  })
  assert.equal(sent.deliveries.some((delivery) => delivery.channel === 'discord' && delivery.status === 'failed'), true)
})

test('a workspace that disables discord does not post', async () => {
  const { handler, notifications, discord } = await createNotivoraForTests({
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
        idempotencyKey: 'discord-disabled',
        tenantId: 'acme',
        to: { subjectId: 'user-1' },
        category: 'transactional',
        channels: ['discord'],
        inline: { body: 'Hello' },
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'CHANNEL_NOT_ENABLED',
  )
  assert.equal(discord.requests.length, 0)
})

test('a Discord endpoint is not used for a Slack send', async () => {
  const { handler, notifications, discord, slack } = await createNotivoraForTests({
    features: ['in-app', 'slack', 'discord'],
  })
  await registerOwner(handler)
  const sent = await notifications.send({
    idempotencyKey: 'slack-not-discord',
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
  assert.equal(discord.requests.length, 0)
  assert.equal(slack.requests.length, 0)
})

test('a discordapp.com webhook posts once', async () => {
  const legacyUrl = 'https://discordapp.com/api/webhooks/1/legacy-webhook'
  const { handler, notifications, discord } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  await registerOwner(handler, 'acme', legacyUrl)
  const sent = await notifications.send({
    idempotencyKey: 'discord-legacy-host',
    tenantId: 'acme',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['discord'],
    inline: { body: 'Hello' },
  })
  assert.equal(sent.status, 'sent')
  assert.equal(discord.requests.length, 1)
  assert.equal(discord.requests[0]?.url, `${legacyUrl}?wait=true`)
})

test('config.get reports discord configured and never returns the public key', async () => {
  const previous = process.env.NOTIVORA_CONFIG_SECRET
  process.env.NOTIVORA_CONFIG_SECRET = 'notivora-config-secret-for-tests'
  const planted = 'discord-public-key-do-not-leak'
  try {
    const client = createNotivora({
      databaseUrl: sqliteMemoryUrl(`discord-config-${Date.now()}`),
      features: ['discord', 'actions'],
    })
    await client.migrate()
    await client.config.setSecret({
      provider: 'discord',
      values: { NOTIVORA_DISCORD_PUBLIC_KEY: planted },
      actorSubjectId: 'admin-1',
    })
    await client.config.setSecret({
      provider: 'actions',
      values: { NOTIVORA_ACTION_SECRET: 'action-secret-for-config' },
      actorSubjectId: 'admin-1',
    })
    const listed = await client.config.get()
    assert.equal(JSON.stringify(listed).includes(planted), false)
    assert.equal(listed.providers.find((provider) => provider.id === 'discord')?.configured, true)
  } finally {
    if (previous === undefined) delete process.env.NOTIVORA_CONFIG_SECRET
    else process.env.NOTIVORA_CONFIG_SECRET = previous
  }
})

test('send-only Discord still posts when the public key is unset', async () => {
  await withEnv({ NOTIVORA_DISCORD_PUBLIC_KEY: undefined }, async () => {
    const { handler, notifications, discord } = await createNotivoraForTests({
      features: [...FEATURES],
    })
    await registerOwner(handler)
    const sent = await notifications.send({
      idempotencyKey: 'discord-no-public-key',
      tenantId: 'acme',
      to: { subjectId: 'user-1' },
      category: 'transactional',
      channels: ['discord'],
      inline: { body: 'Hello' },
    })
    assert.equal(sent.status, 'sent')
    assert.equal(discord.requests.length, 1)
  })
})

test('a signed Discord payload correlates to the open reply window', async () => {
  const { handler, notifications, replies } = await createNotivoraForTests({
    features: ['in-app', 'discord', 'replies'],
  })
  await registerOwner(handler)
  const sent = await notifications.send({
    idempotencyKey: 'discord-reply-one',
    tenantId: 'acme',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['discord'],
    inline: { body: 'Can you confirm?' },
    expectsReply: true,
  })
  const rawBody = JSON.stringify({ id: 'discord_reply_1', type: 0, content: 'Confirmed.' })
  const timestamp = String(Math.floor(Date.now() / 1000))
  const response = await handler(
    new Request('http://notivora.local/notivora/webhooks/discord', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-signature-timestamp': timestamp,
        'x-signature-ed25519': signDiscordTestRequest(timestamp, rawBody),
      },
      body: rawBody,
    }),
  )
  assert.equal(response.status, 200)
  assert.equal(replies.calls.length, 1)
  assert.equal(replies.calls[0]?.correlation, 'latest_open_window')
  assert.equal(replies.calls[0]?.notificationId, sent.notificationId)
})

test('a Discord reply to the stored message id correlates as provider_thread', async () => {
  const { handler, notifications, replies, databaseUrl } = await createNotivoraForTests({
    features: ['in-app', 'discord', 'replies'],
  })
  await registerOwner(handler)
  const sent = await notifications.send({
    idempotencyKey: 'discord-thread',
    tenantId: 'acme',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['discord'],
    inline: { body: 'Can you confirm?' },
    expectsReply: { policy: 'until_expiry' },
  })
  await notifications.send({
    idempotencyKey: 'discord-thread-other',
    tenantId: 'acme',
    to: { subjectId: 'user-2' },
    category: 'transactional',
    channels: ['discord'],
    inline: { body: 'Other question?' },
    expectsReply: { policy: 'until_expiry' },
  })
  const driver = await openDriver(databaseUrl)
  let messageId = ''
  try {
    const row = await driver.get<{ provider_message_id: string | null }>(
      `SELECT provider_message_id FROM notivora_deliveries WHERE notification_id = ? AND channel = 'discord'`,
      [sent.notificationId],
    )
    messageId = row?.provider_message_id ?? ''
  } finally {
    await driver.close()
  }
  assert.ok(messageId)
  const rawBody = JSON.stringify({
    id: 'discord_thread_1',
    type: 0,
    content: 'Confirmed.',
    message_reference: { message_id: messageId },
  })
  const timestamp = String(Math.floor(Date.now() / 1000))
  const response = await handler(
    new Request('http://notivora.local/notivora/webhooks/discord', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-signature-timestamp': timestamp,
        'x-signature-ed25519': signDiscordTestRequest(timestamp, rawBody),
      },
      body: rawBody,
    }),
  )
  assert.equal(response.status, 200)
  assert.equal(replies.calls[0]?.correlation, 'provider_thread')
  assert.equal(replies.calls[0]?.notificationId, sent.notificationId)
})

test('Discord content includes the action link', async () => {
  const { handler, notifications, discord } = await createNotivoraForTests({
    features: ['in-app', 'discord', 'actions'],
  })
  await registerOwner(handler)
  await notifications.send({
    idempotencyKey: 'discord-actions',
    tenantId: 'acme',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['discord'],
    inline: { body: 'Please approve.' },
    actions: [{ id: 'approve', label: 'Approve' }],
  })
  assert.equal(discord.requests.length, 1)
  assert.equal(discord.requests[0]?.content?.includes('Please approve.'), true)
  assert.equal(discord.requests[0]?.content?.includes('http://notivora.local/notivora/actions/'), true)
  assert.equal(discord.requests[0]?.keys.includes('components'), true)
})
