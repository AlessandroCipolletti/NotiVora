import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import type { Clock } from '../dist/clock.js'
import { createNotivoraHandler } from '../dist/http/index.js'
import { createNotivora } from '../dist/server/index.js'
import { createNotivoraWithOptions } from '../dist/server/create.js'
import { createNotivoraForTests, createTelegramFakeFetch } from '../dist/testing/index.js'
import { openDriver, sqliteMemoryUrl } from '../dist/storage/driver.js'

const FEATURES = ['in-app', 'telegram'] as const
const PLANTED = 'telegram_live_planted_bot_token_do_not_leak'
const WEBHOOK_SECRET = 'telegram_test_helper_webhook'
const CHAT_ID = '424242'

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

function hashCode(code: string): string {
  return createHash('sha256').update(code).digest('hex')
}

function startCodeFromUrl(url: string): string {
  const parsed = new URL(url)
  const code = parsed.searchParams.get('start')
  assert.ok(code)
  return code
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

async function createLink(handler: (request: Request) => Promise<Response>, subjectId = 'user-1') {
  const response = await handler(
    new Request('http://notivora.local/notivora/links/telegram', {
      method: 'POST',
      headers: { 'x-subject-id': subjectId },
    }),
  )
  assert.equal(response.status, 200)
  return (await response.json()) as { url: string; expiresAt: string }
}

function startUpdate(code: string, chatId = CHAT_ID) {
  return {
    update_id: 1,
    message: {
      message_id: 1,
      chat: { id: Number(chatId) },
      text: `/start ${code}`,
    },
  }
}

async function postStart(
  handler: (request: Request) => Promise<Response>,
  payload: unknown,
  secret = WEBHOOK_SECRET,
) {
  return handler(
    new Request('http://notivora.local/notivora/webhooks/telegram', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-telegram-bot-api-secret-token': secret,
      },
      body: JSON.stringify(payload),
    }),
  )
}

async function endpointCount(databaseUrl: string): Promise<number> {
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ n: number }>('SELECT COUNT(*) AS n FROM notivora_endpoints')
    return Number(row?.n ?? 0)
  } finally {
    await driver.close()
  }
}

test('link create then a signed /start inserts one endpoint and stores a hash', async () => {
  const { handler, notifications, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const created = await notifications.links.create({ subjectId: 'user-1', channel: 'telegram' })
  assert.match(created.url, /^https:\/\/t\.me\/notivora_test_bot\?start=/)
  assert.equal(typeof created.expiresAt, 'string')
  assert.equal('hash' in created, false)
  const httpLink = await createLink(handler)
  const code = startCodeFromUrl(httpLink.url)
  const driver = await openDriver(databaseUrl)
  try {
    const rows = await driver.all<{ token_hash: string; consumed_at: string | null }>(
      'SELECT token_hash, consumed_at FROM notivora_link_tokens',
    )
    assert.equal(rows.length, 2)
    assert.equal(
      rows.some((row) => row.token_hash === code),
      false,
    )
    assert.equal(
      rows.some((row) => row.token_hash === hashCode(code)),
      true,
    )
    const expires = new Date(httpLink.expiresAt).getTime() - Date.now()
    assert.equal(expires > 14 * 60 * 1000 && expires <= 15 * 60 * 1000 + 5_000, true)
  } finally {
    await driver.close()
  }

  const started = await postStart(handler, startUpdate(code))
  assert.equal(started.status, 200)
  assert.equal(await endpointCount(databaseUrl), 1)
  const after = await openDriver(databaseUrl)
  try {
    const endpoint = await after.get<{ scope: string; subject_id: string; channel: string; address: string }>(
      'SELECT scope, subject_id, channel, address FROM notivora_endpoints',
    )
    assert.equal(endpoint?.scope, 'subject')
    assert.equal(endpoint?.subject_id, 'user-1')
    assert.equal(endpoint?.channel, 'telegram')
    assert.equal(endpoint?.address, CHAT_ID)
    const token = await after.get<{ consumed_at: string | null }>(
      'SELECT consumed_at FROM notivora_link_tokens WHERE token_hash = ?',
      [hashCode(code)],
    )
    assert.equal(typeof token?.consumed_at, 'string')
  } finally {
    await after.close()
  }
})

test('replayed /start does not insert a second endpoint', async () => {
  const { handler, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const link = await createLink(handler)
  const code = startCodeFromUrl(link.url)
  assert.equal((await postStart(handler, startUpdate(code))).status, 200)
  assert.equal((await postStart(handler, startUpdate(code))).status, 200)
  assert.equal(await endpointCount(databaseUrl), 1)
})

test('a bad secret writes nothing', async () => {
  const { handler, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const link = await createLink(handler)
  const code = startCodeFromUrl(link.url)
  const rejected = await postStart(handler, startUpdate(code), 'wrong-secret')
  assert.equal(rejected.status, 401)
  assert.equal(await endpointCount(databaseUrl), 0)
  const driver = await openDriver(databaseUrl)
  try {
    const token = await driver.get<{ consumed_at: string | null }>(
      'SELECT consumed_at FROM notivora_link_tokens WHERE token_hash = ?',
      [hashCode(code)],
    )
    assert.equal(token?.consumed_at, null)
  } finally {
    await driver.close()
  }
})

test('send records one sendMessage call and replay does not', async () => {
  const { handler, notifications, telegram, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const link = await createLink(handler)
  await postStart(handler, startUpdate(startCodeFromUrl(link.url)))
  const sent = await notifications.send({
    idempotencyKey: 'telegram-once',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['telegram'],
    inline: { body: 'Invoice inv_1 is paid.' },
  })
  assert.equal(sent.status, 'sent')
  assert.equal(telegram.requests.length, 1)
  assert.equal(telegram.requests[0]?.chatId, CHAT_ID)
  assert.equal(telegram.requests[0]?.text, 'Invoice inv_1 is paid.')
  assert.equal(telegram.requests[0]?.url.includes('telegram_test_helper_token'), true)
  assert.equal(telegram.requests[0]?.url.endsWith('/sendMessage'), true)

  const replay = await notifications.send({
    idempotencyKey: 'telegram-once',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['telegram'],
    inline: { body: 'Invoice inv_2 is paid.' },
  })
  assert.equal(replay.notificationId, sent.notificationId)
  assert.equal(telegram.requests.length, 1)

  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ provider_message_id: string | null; status: string }>(
      'SELECT provider_message_id, status FROM notivora_deliveries WHERE notification_id = ?',
      [sent.notificationId],
    )
    assert.equal(row?.status, 'sent')
    assert.equal(row?.provider_message_id, '42')
  } finally {
    await driver.close()
  }
})

test('a revoked endpoint skips Telegram and still sends in-app', async () => {
  const { handler, notifications, telegram } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const link = await createLink(handler)
  await postStart(handler, startUpdate(startCodeFromUrl(link.url)))
  const listed = await handler(
    new Request('http://notivora.local/notivora/endpoints', {
      headers: { 'x-subject-id': 'user-1' },
    }),
  )
  const body = (await listed.json()) as { items: Array<{ id: string }> }
  const endpointId = body.items[0]?.id
  assert.ok(endpointId)
  const revoked = await handler(
    new Request(`http://notivora.local/notivora/endpoints/${endpointId}`, {
      method: 'DELETE',
      headers: { 'x-subject-id': 'user-1' },
    }),
  )
  assert.equal(revoked.status, 200)

  const sent = await notifications.send({
    idempotencyKey: 'telegram-revoked',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app', 'telegram'],
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(sent.deliveries.some((delivery) => delivery.channel === 'in_app' && delivery.status === 'sent'), true)
  assert.equal(
    sent.deliveries.some(
      (delivery) => delivery.channel === 'telegram' && delivery.status === 'skipped' && delivery.code === 'ADDRESS_MISSING',
    ),
    true,
  )
  assert.equal(telegram.requests.length, 0)
})

test('no endpoint skips Telegram with ADDRESS_MISSING and still sends in-app', async () => {
  const { notifications, telegram } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const sent = await notifications.send({
    idempotencyKey: 'telegram-missing',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app', 'telegram'],
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(sent.deliveries.some((delivery) => delivery.channel === 'in_app' && delivery.status === 'sent'), true)
  assert.equal(
    sent.deliveries.some(
      (delivery) => delivery.channel === 'telegram' && delivery.status === 'skipped' && delivery.code === 'ADDRESS_MISSING',
    ),
    true,
  )
  assert.equal(telegram.requests.length, 0)
})

test('other updates return 200 and write nothing', async () => {
  const { handler, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const ignored = await postStart(handler, {
    update_id: 2,
    message: { message_id: 2, chat: { id: 99 }, text: 'hello' },
  })
  assert.equal(ignored.status, 200)
  assert.equal(await endpointCount(databaseUrl), 0)
})

test('preset inbox does not mount the Telegram link or webhook', async () => {
  const { handler } = await createNotivoraForTests({ features: 'inbox' })
  const link = await handler(
    new Request('http://notivora.local/notivora/links/telegram', {
      method: 'POST',
      headers: { 'x-subject-id': 'user-1' },
    }),
  )
  assert.equal(link.status, 404)
  const webhook = await postStart(handler, startUpdate('abc'))
  assert.equal(webhook.status, 404)
})

test('unauthenticated link create is 401', async () => {
  const { handler } = await createNotivoraForTests({ features: [...FEATURES] })
  const response = await handler(
    new Request('http://notivora.local/notivora/links/telegram', { method: 'POST' }),
  )
  assert.equal(response.status, 401)
})

test('doctor JSON reports telegramConfigured and never prints the bot token', async () => {
  await withEnv(
    {
      NOTIVORA_TELEGRAM_BOT_TOKEN: PLANTED,
      NOTIVORA_TELEGRAM_WEBHOOK_SECRET: 'telegram-doctor-secret',
      NOTIVORA_TELEGRAM_BOT_USERNAME: 'notivora_bot',
    },
    async () => {
      const client = createNotivora({
        databaseUrl: sqliteMemoryUrl(`doctor-telegram-${Date.now()}`),
        features: [...FEATURES],
      })
      await client.migrate()
      const report = await client.doctor()
      assert.equal(report.ok, true)
      assert.equal(report.telegramConfigured, true)
      assert.equal(JSON.stringify(report).includes(PLANTED), false)
    },
  )
})

test('an empty Telegram token makes doctor not ok when telegram is selected', async () => {
  await withEnv(
    {
      NOTIVORA_TELEGRAM_BOT_TOKEN: undefined,
      NOTIVORA_TELEGRAM_WEBHOOK_SECRET: 'telegram-doctor-secret',
    },
    async () => {
      const client = createNotivora({
        databaseUrl: sqliteMemoryUrl(`doctor-telegram-missing-${Date.now()}`),
        features: 'telegram',
      })
      await client.migrate()
      const report = await client.doctor()
      assert.equal(report.ok, false)
      assert.equal(report.telegramConfigured, false)
    },
  )
})

test('a 4xx body that echoes the bot token does not store the token', async () => {
  const fake = createTelegramFakeFetch({
    status: 400,
    body: { ok: false, description: `bad token ${PLANTED}` },
  })
  const databaseUrl = sqliteMemoryUrl(`telegram-4xx-${Date.now()}`)
  const client = createNotivoraWithOptions({
    databaseUrl,
    features: [...FEATURES],
    fetch: fake.fetch,
    telegramFallback: {
      botToken: PLANTED,
      webhookSecret: WEBHOOK_SECRET,
      botUsername: 'notivora_test_bot',
    },
    telegramIncludeEnv: false,
  })
  await client.migrate()
  const handler = createNotivoraHandler({
    notifications: client,
    authenticate: async () => ({ subjectId: 'user-1' }),
  })
  const link = await createLink(handler)
  await postStart(handler, startUpdate(startCodeFromUrl(link.url)))
  const sent = await client.send({
    idempotencyKey: 'telegram-4xx',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['telegram'],
    inline: { body: 'Hello' },
  })
  assert.equal(sent.deliveries[0]?.status, 'failed')
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ last_error_code: string | null }>(
      'SELECT last_error_code FROM notivora_deliveries WHERE notification_id = ?',
      [sent.notificationId],
    )
    assert.equal(row?.last_error_code?.includes(PLANTED), false)
  } finally {
    await driver.close()
  }
})

test('a workspace webhook secret does not validate the install path', async () => {
  const previous = process.env.NOTIVORA_CONFIG_SECRET
  process.env.NOTIVORA_CONFIG_SECRET = 'notivora-config-secret-for-tests'
  const installSecret = 'telegram-install-webhook-do-not-leak'
  const workspaceSecret = 'telegram-workspace-webhook-do-not-leak'
  try {
    const databaseUrl = sqliteMemoryUrl(`telegram-workspace-secret-${Date.now()}`)
    const client = createNotivoraWithOptions({
      databaseUrl,
      features: [...FEATURES],
      telegramFallback: {
        botToken: 'telegram_test_helper_token',
        webhookSecret: installSecret,
        botUsername: 'notivora_test_bot',
      },
      telegramIncludeEnv: false,
    })
    await client.migrate()
    await client.config.setSecret({
      tenantId: 'acme',
      provider: 'telegram',
      values: { NOTIVORA_TELEGRAM_WEBHOOK_SECRET: workspaceSecret },
      actorSubjectId: 'admin-1',
    })
    const handler = createNotivoraHandler({
      notifications: client,
      authenticate: async () => ({ subjectId: 'user-1' }),
    })
    const link = await createLink(handler)
    const code = startCodeFromUrl(link.url)
    const rejected = await postStart(handler, startUpdate(code), workspaceSecret)
    assert.equal(rejected.status, 401)
    assert.equal(await endpointCount(databaseUrl), 0)
    const accepted = await postStart(handler, startUpdate(code), installSecret)
    assert.equal(accepted.status, 200)
    assert.equal(await endpointCount(databaseUrl), 1)
  } finally {
    if (previous === undefined) delete process.env.NOTIVORA_CONFIG_SECRET
    else process.env.NOTIVORA_CONFIG_SECRET = previous
  }
})

test('a missing workspace token does not use another workspace key', async () => {
  const previous = process.env.NOTIVORA_CONFIG_SECRET
  process.env.NOTIVORA_CONFIG_SECRET = 'notivora-config-secret-for-tests'
  try {
    const fake = createTelegramFakeFetch()
    const databaseUrl = sqliteMemoryUrl(`telegram-workspace-isolation-${Date.now()}`)
    const client = createNotivoraWithOptions({
      databaseUrl,
      features: [...FEATURES],
      fetch: fake.fetch,
      telegramIncludeEnv: false,
    })
    await client.migrate()
    await client.config.setSecret({
      tenantId: 'acme',
      provider: 'telegram',
      values: {
        NOTIVORA_TELEGRAM_BOT_TOKEN: 'acme-telegram-token',
        NOTIVORA_TELEGRAM_WEBHOOK_SECRET: WEBHOOK_SECRET,
        NOTIVORA_TELEGRAM_BOT_USERNAME: 'acme_bot',
      },
      actorSubjectId: 'admin-1',
    })
    const driver = await openDriver(databaseUrl)
    try {
      await driver.run(
        `INSERT INTO notivora_endpoints (id, scope, subject_id, tenant_id, channel, address, metadata_json, revoked_at, session_expires_at)
         VALUES ('ep-1', 'subject', 'user-1', NULL, 'telegram', '424242', NULL, NULL, NULL)`,
      )
    } finally {
      await driver.close()
    }
    await assert.rejects(
      () =>
        client.send({
          idempotencyKey: 'telegram-other-workspace',
          tenantId: 'other',
          to: { subjectId: 'user-1' },
          category: 'transactional',
          channels: ['telegram'],
          inline: { body: 'Hello' },
        }),
      (error: unknown) => error instanceof Error && 'code' in error && error.code === 'PROVIDER_NOT_CONFIGURED',
    )
    assert.equal(fake.requests.length, 0)
  } finally {
    if (previous === undefined) delete process.env.NOTIVORA_CONFIG_SECRET
    else process.env.NOTIVORA_CONFIG_SECRET = previous
  }
})

test('an expired /start writes nothing', async () => {
  const clock = createClock()
  const { handler, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
    clock,
  })
  const link = await createLink(handler)
  const code = startCodeFromUrl(link.url)
  clock.advance(15 * 60 * 1000 + 1)
  const started = await postStart(handler, startUpdate(code))
  assert.equal(started.status, 200)
  assert.equal(await endpointCount(databaseUrl), 0)
  const driver = await openDriver(databaseUrl)
  try {
    const token = await driver.get<{ consumed_at: string | null }>(
      'SELECT consumed_at FROM notivora_link_tokens WHERE token_hash = ?',
      [hashCode(code)],
    )
    assert.equal(token?.consumed_at, null)
  } finally {
    await driver.close()
  }
})

test('an empty bot username makes doctor not ok when telegram is selected', async () => {
  await withEnv(
    {
      NOTIVORA_TELEGRAM_BOT_TOKEN: 'telegram-doctor-token',
      NOTIVORA_TELEGRAM_WEBHOOK_SECRET: 'telegram-doctor-secret',
      NOTIVORA_TELEGRAM_BOT_USERNAME: undefined,
    },
    async () => {
      const client = createNotivora({
        databaseUrl: sqliteMemoryUrl(`doctor-telegram-username-${Date.now()}`),
        features: 'telegram',
      })
      await client.migrate()
      const report = await client.doctor()
      assert.equal(report.ok, false)
      assert.equal(report.telegramConfigured, true)
    },
  )
})

test('CLI doctor JSON reports telegramConfigured and never prints the env token', async () => {
  const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '../bin/notivora.js')
  const result = spawnSync(process.execPath, [cli, 'doctor', '--json'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      NOTIVORA_DATABASE_URL: 'sqlite::memory:',
      NOTIVORA_FEATURES: 'in-app,telegram',
      NOTIVORA_TELEGRAM_BOT_TOKEN: PLANTED,
      NOTIVORA_TELEGRAM_WEBHOOK_SECRET: 'telegram-cli-secret',
      NOTIVORA_TELEGRAM_BOT_USERNAME: 'notivora_bot',
    },
  })
  assert.equal(result.stdout.includes(PLANTED), false)
  const report = JSON.parse(result.stdout) as { telegramConfigured: boolean }
  assert.equal(report.telegramConfigured, true)
})

test('config.get reports telegram configured and never returns the token', async () => {
  const previous = process.env.NOTIVORA_CONFIG_SECRET
  process.env.NOTIVORA_CONFIG_SECRET = 'notivora-config-secret-for-tests'
  try {
    const client = createNotivora({
      databaseUrl: sqliteMemoryUrl(`telegram-config-${Date.now()}`),
      features: [...FEATURES],
    })
    await client.migrate()
    await client.config.setSecret({
      provider: 'telegram',
      values: {
        NOTIVORA_TELEGRAM_BOT_TOKEN: PLANTED,
        NOTIVORA_TELEGRAM_WEBHOOK_SECRET: WEBHOOK_SECRET,
        NOTIVORA_TELEGRAM_BOT_USERNAME: 'notivora_test_bot',
      },
      actorSubjectId: 'admin-1',
    })
    const listed = await client.config.get()
    assert.equal(JSON.stringify(listed).includes(PLANTED), false)
    assert.equal(listed.providers.find((provider) => provider.id === 'telegram')?.configured, true)
  } finally {
    if (previous === undefined) delete process.env.NOTIVORA_CONFIG_SECRET
    else process.env.NOTIVORA_CONFIG_SECRET = previous
  }
})

test('a fake 429 retries after backoff and posts again', async () => {
  const clock = createClock()
  let calls = 0
  const fetchImpl = async () => {
    calls += 1
    if (calls === 1) {
      return new Response(JSON.stringify({ ok: false, description: 'Too Many Requests' }), { status: 429 })
    }
    return new Response(JSON.stringify({ ok: true, result: { message_id: 7 } }), { status: 200 })
  }
  const { handler, notifications } = await createNotivoraForTests({
    features: [...FEATURES],
    clock,
    fetch: fetchImpl,
  })
  const link = await createLink(handler)
  await postStart(handler, startUpdate(startCodeFromUrl(link.url)))
  const sent = await notifications.send({
    idempotencyKey: 'telegram-429',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['telegram'],
    inline: { body: 'Retry' },
  })
  assert.equal(sent.status, 'queued')
  assert.equal(calls, 1)
  clock.advance(60_000)
  await notifications.dispatch()
  assert.equal(calls, 2)
})

test('an install Telegram token is used when the workspace has none', async () => {
  const previous = process.env.NOTIVORA_CONFIG_SECRET
  process.env.NOTIVORA_CONFIG_SECRET = 'notivora-config-secret-for-tests'
  try {
    const fake = createTelegramFakeFetch()
    const databaseUrl = sqliteMemoryUrl(`telegram-install-${Date.now()}`)
    const client = createNotivoraWithOptions({
      databaseUrl,
      features: [...FEATURES],
      fetch: fake.fetch,
      telegramIncludeEnv: false,
    })
    await client.migrate()
    await client.config.setSecret({
      provider: 'telegram',
      values: {
        NOTIVORA_TELEGRAM_BOT_TOKEN: 'install-telegram-token',
        NOTIVORA_TELEGRAM_WEBHOOK_SECRET: WEBHOOK_SECRET,
        NOTIVORA_TELEGRAM_BOT_USERNAME: 'notivora_test_bot',
      },
      actorSubjectId: 'admin-1',
    })
    const handler = createNotivoraHandler({
      notifications: client,
      authenticate: async () => ({ subjectId: 'user-1', tenantId: 'ten_a' }),
    })
    const link = await createLink(handler)
    await postStart(handler, startUpdate(startCodeFromUrl(link.url)))
    const sent = await client.send({
      idempotencyKey: 'telegram-install',
      tenantId: 'ten_a',
      to: { subjectId: 'user-1' },
      category: 'transactional',
      channels: ['telegram'],
      inline: { body: 'Hello' },
    })
    assert.equal(sent.status, 'sent')
    assert.equal(fake.requests[0]?.url.includes('install-telegram-token'), true)
  } finally {
    if (previous === undefined) delete process.env.NOTIVORA_CONFIG_SECRET
    else process.env.NOTIVORA_CONFIG_SECRET = previous
  }
})

test('a missing secret header writes nothing', async () => {
  const { handler, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const link = await createLink(handler)
  const code = startCodeFromUrl(link.url)
  const rejected = await handler(
    new Request('http://notivora.local/notivora/webhooks/telegram', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(startUpdate(code)),
    }),
  )
  assert.equal(rejected.status, 401)
  assert.equal(await endpointCount(databaseUrl), 0)
})

test('an empty webhook secret makes doctor not ok when telegram is selected', async () => {
  await withEnv(
    {
      NOTIVORA_TELEGRAM_BOT_TOKEN: 'telegram-doctor-token',
      NOTIVORA_TELEGRAM_WEBHOOK_SECRET: undefined,
      NOTIVORA_TELEGRAM_BOT_USERNAME: 'notivora_bot',
    },
    async () => {
      const client = createNotivora({
        databaseUrl: sqliteMemoryUrl(`doctor-telegram-webhook-${Date.now()}`),
        features: 'telegram',
      })
      await client.migrate()
      const report = await client.doctor()
      assert.equal(report.ok, false)
      assert.equal(report.telegramConfigured, false)
    },
  )
})

test('/start@bot with a code inserts the chat', async () => {
  const { handler, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const link = await createLink(handler)
  const code = startCodeFromUrl(link.url)
  const started = await postStart(handler, {
    update_id: 3,
    message: { message_id: 3, chat: { id: Number(CHAT_ID) }, text: `/start@notivora_test_bot ${code}` },
  })
  assert.equal(started.status, 200)
  assert.equal(await endpointCount(databaseUrl), 1)
})

test('HTTP link create ignores a body subjectId', async () => {
  const { handler, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const response = await handler(
    new Request('http://notivora.local/notivora/links/telegram', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-subject-id': 'user-a' },
      body: JSON.stringify({ subjectId: 'user-b' }),
    }),
  )
  assert.equal(response.status, 200)
  const link = (await response.json()) as { url: string }
  await postStart(handler, startUpdate(startCodeFromUrl(link.url)))
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ subject_id: string }>('SELECT subject_id FROM notivora_endpoints')
    assert.equal(row?.subject_id, 'user-a')
  } finally {
    await driver.close()
  }
})

test('a second bind revokes the previous chat and send uses the new one', async () => {
  const { handler, notifications, telegram, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const first = await createLink(handler)
  await postStart(handler, startUpdate(startCodeFromUrl(first.url), '111111'))
  const second = await createLink(handler)
  await postStart(handler, startUpdate(startCodeFromUrl(second.url), '222222'))
  const sent = await notifications.send({
    idempotencyKey: 'telegram-rebind',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['telegram'],
    inline: { body: 'Hello' },
  })
  assert.equal(sent.status, 'sent')
  assert.equal(telegram.requests.length, 1)
  assert.equal(telegram.requests[0]?.chatId, '222222')
  const driver = await openDriver(databaseUrl)
  try {
    const live = await driver.all<{ address: string; revoked_at: string | null }>(
      `SELECT address, revoked_at FROM notivora_endpoints WHERE channel = 'telegram'`,
    )
    assert.equal(live.filter((row) => row.revoked_at === null).length, 1)
    assert.equal(live.find((row) => row.revoked_at === null)?.address, '222222')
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
      return new Response(JSON.stringify({ ok: false, description: 'unavailable' }), { status: 500 })
    }
    return new Response(JSON.stringify({ ok: true, result: { message_id: 8 } }), { status: 200 })
  }
  const { handler, notifications } = await createNotivoraForTests({
    features: [...FEATURES],
    clock,
    fetch: fetchImpl,
  })
  const link = await createLink(handler)
  await postStart(handler, startUpdate(startCodeFromUrl(link.url)))
  const sent = await notifications.send({
    idempotencyKey: 'telegram-500',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['telegram'],
    inline: { body: 'Retry' },
  })
  assert.equal(sent.status, 'queued')
  assert.equal(calls, 1)
  clock.advance(60_000)
  await notifications.dispatch()
  assert.equal(calls, 2)
})

test('a large chat id is stored without losing digits', async () => {
  const { handler, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const link = await createLink(handler)
  const code = startCodeFromUrl(link.url)
  const started = await handler(
    new Request('http://notivora.local/notivora/webhooks/telegram', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-telegram-bot-api-secret-token': WEBHOOK_SECRET,
      },
      body: `{"update_id":4,"message":{"message_id":4,"chat":{"id":9007199254740993},"text":"/start ${code}"}}`,
    }),
  )
  assert.equal(started.status, 200)
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ address: string }>('SELECT address FROM notivora_endpoints')
    assert.equal(row?.address, '9007199254740993')
  } finally {
    await driver.close()
  }
})

test('a workspace Telegram token wins over the install token', async () => {
  const previous = process.env.NOTIVORA_CONFIG_SECRET
  process.env.NOTIVORA_CONFIG_SECRET = 'notivora-config-secret-for-tests'
  try {
    const fake = createTelegramFakeFetch()
    const databaseUrl = sqliteMemoryUrl(`telegram-workspace-token-${Date.now()}`)
    const client = createNotivoraWithOptions({
      databaseUrl,
      features: [...FEATURES],
      fetch: fake.fetch,
      telegramIncludeEnv: false,
    })
    await client.migrate()
    await client.config.setSecret({
      provider: 'telegram',
      values: {
        NOTIVORA_TELEGRAM_BOT_TOKEN: 'install-telegram-token',
        NOTIVORA_TELEGRAM_WEBHOOK_SECRET: WEBHOOK_SECRET,
        NOTIVORA_TELEGRAM_BOT_USERNAME: 'install_bot',
      },
      actorSubjectId: 'admin-1',
    })
    await client.config.setSecret({
      tenantId: 'acme',
      provider: 'telegram',
      values: {
        NOTIVORA_TELEGRAM_BOT_TOKEN: 'acme-telegram-token',
        NOTIVORA_TELEGRAM_BOT_USERNAME: 'acme_bot',
      },
      actorSubjectId: 'admin-1',
    })
    const handler = createNotivoraHandler({
      notifications: client,
      authenticate: async () => ({ subjectId: 'user-1', tenantId: 'acme' }),
    })
    const link = await createLink(handler)
    assert.match(link.url, /^https:\/\/t\.me\/acme_bot\?start=/)
    await postStart(handler, startUpdate(startCodeFromUrl(link.url)))
    const sent = await client.send({
      idempotencyKey: 'telegram-workspace-token',
      tenantId: 'acme',
      to: { subjectId: 'user-1' },
      category: 'transactional',
      channels: ['telegram'],
      inline: { body: 'Hello' },
    })
    assert.equal(sent.status, 'sent')
    assert.equal(fake.requests[0]?.url.includes('acme-telegram-token'), true)
    assert.equal(fake.requests[0]?.url.includes('install-telegram-token'), false)
  } finally {
    if (previous === undefined) delete process.env.NOTIVORA_CONFIG_SECRET
    else process.env.NOTIVORA_CONFIG_SECRET = previous
  }
})
