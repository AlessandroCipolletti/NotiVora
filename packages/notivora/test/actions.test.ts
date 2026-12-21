import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createNotivora } from '../dist/server/index.js'
import { createNotivoraWithOptions } from '../dist/server/create.js'
import { createNotivoraForTests } from '../dist/testing/index.js'
import { openDriver, sqliteMemoryUrl } from '../dist/storage/driver.js'

const FEATURES = ['in-app', 'actions', 'audiences'] as const

function tokenFrom(text: string | null | undefined): string {
  const match = text?.match(/\/notivora\/actions\/([A-Za-z0-9_-]+)/)
  assert.ok(match?.[1], 'expected an action token in the rendered body')
  return match[1]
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

test('two recipients each get a token and the first consume wins', async () => {
  const { notifications, handler, actions } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const sent = await notifications.send({
    idempotencyKey: 'actions-two',
    tenantId: 'acme',
    audience: { subjectIds: ['user-1', 'user-2'] },
    category: 'transactional',
    channels: ['in_app'],
    inline: { title: 'Approve', body: 'Please approve.' },
    actions: [{ id: 'approve', label: 'Approve' }],
  })
  const firstInbox = await notifications.inbox.list({ subjectId: 'user-1' })
  const secondInbox = await notifications.inbox.list({ subjectId: 'user-2' })
  const firstToken = tokenFrom(firstInbox.items[0]?.body)
  const secondToken = tokenFrom(secondInbox.items[0]?.body)
  assert.notEqual(firstToken, secondToken)
  assert.equal(firstInbox.items[0]?.body?.includes('Please approve.'), true)
  assert.equal(firstInbox.items[0]?.body?.includes('http://notivora.local/notivora/actions/'), true)
  assert.equal(firstInbox.items[0]?.body?.includes('Approve:'), true)

  const consumed = await handler(new Request(`http://notivora.local/notivora/actions/${firstToken}`))
  assert.equal(consumed.status, 200)
  assert.equal(actions.calls.length, 1)
  assert.equal(actions.calls[0]?.notificationId, sent.notificationId)
  assert.equal(actions.calls[0]?.actionId, 'approve')
  assert.equal(actions.calls[0]?.subjectId, 'user-1')

  const second = await handler(
    new Request(`http://notivora.local/notivora/actions/${secondToken}`, { method: 'POST' }),
  )
  assert.equal(second.status, 409)
  assert.equal(((await second.json()) as { code: string }).code, 'ACTION_ALREADY_TAKEN')
  assert.equal(actions.calls.length, 1)
})

test('an expired token does not call onAction', async () => {
  let current = new Date('2026-01-01T00:00:00.000Z')
  const clock = {
    now() {
      return current
    },
  }
  const { notifications, handler, actions } = await createNotivoraForTests({
    features: ['in-app', 'actions'],
    clock,
  })
  await notifications.send({
    idempotencyKey: 'actions-expired',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app'],
    inline: { body: 'Please approve.' },
    actions: [{ id: 'approve', label: 'Approve' }],
  })
  const inbox = await notifications.inbox.list({ subjectId: 'user-1' })
  const token = tokenFrom(inbox.items[0]?.body)
  current = new Date('2026-01-09T00:00:00.000Z')
  const expired = await handler(new Request(`http://notivora.local/notivora/actions/${token}`))
  assert.equal(expired.status, 410)
  assert.equal(((await expired.json()) as { code: string }).code, 'ACTION_EXPIRED')
  assert.equal(actions.calls.length, 0)
})

test('the token value does not appear in doctor JSON', async () => {
  await withEnv({ NOTIVORA_ACTION_SECRET: 'action-secret-for-doctor' }, async () => {
    const { notifications } = await createNotivoraForTests({
      features: ['in-app', 'actions'],
    })
    await notifications.send({
      idempotencyKey: 'actions-doctor',
      to: { subjectId: 'user-1' },
      category: 'transactional',
      channels: ['in_app'],
      inline: { body: 'Please approve.' },
      actions: [{ id: 'approve', label: 'Approve' }],
    })
    const inbox = await notifications.inbox.list({ subjectId: 'user-1' })
    const token = tokenFrom(inbox.items[0]?.body)
    const report = await notifications.doctor()
    assert.equal(JSON.stringify(report).includes(token), false)
    assert.equal(JSON.stringify(report).includes('action-secret-for-doctor'), false)
    assert.equal(JSON.stringify(report).includes('test-action-secret'), false)
  })
})

test('send with actions throws FEATURE_NOT_ENABLED when the feature is off', async () => {
  const { notifications } = await createNotivoraForTests({ features: 'inbox' })
  await assert.rejects(
    () =>
      notifications.send({
        idempotencyKey: 'actions-off',
        to: { subjectId: 'user-1' },
        category: 'transactional',
        inline: { body: 'Please approve.' },
        actions: [{ id: 'approve', label: 'Approve' }],
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'FEATURE_NOT_ENABLED',
  )
  await assert.rejects(
    () => notifications.consumeAction('missing-token'),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'FEATURE_NOT_ENABLED',
  )
})

test('stores only the token hash and a missing token is ACTION_NOT_FOUND', async () => {
  const { notifications, handler, databaseUrl } = await createNotivoraForTests({
    features: ['in-app', 'actions'],
  })
  await notifications.send({
    idempotencyKey: 'actions-hash',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app'],
    inline: { body: 'Please approve.' },
    actions: [{ id: 'approve', label: 'Approve' }],
  })
  const inbox = await notifications.inbox.list({ subjectId: 'user-1' })
  const token = tokenFrom(inbox.items[0]?.body)
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ token_hash: string }>('SELECT token_hash FROM notivora_actions')
    assert.equal(row?.token_hash, createHash('sha256').update(token).digest('hex'))
    assert.equal(row?.token_hash.includes(token), false)
  } finally {
    await driver.close()
  }
  const missing = await handler(new Request('http://notivora.local/notivora/actions/not-a-real-token'))
  assert.equal(missing.status, 404)
  assert.equal(((await missing.json()) as { code: string }).code, 'ACTION_NOT_FOUND')
})

test('a throw from onAction still leaves the token consumed', async () => {
  const { notifications, handler, actions } = await createNotivoraForTests({
    features: ['in-app', 'actions'],
    onAction: async () => {
      throw new Error('host failed')
    },
  })
  await notifications.send({
    idempotencyKey: 'actions-throw',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app'],
    inline: { body: 'Please approve.' },
    actions: [{ id: 'approve', label: 'Approve' }],
  })
  const inbox = await notifications.inbox.list({ subjectId: 'user-1' })
  const token = tokenFrom(inbox.items[0]?.body)
  const failed = await handler(new Request(`http://notivora.local/notivora/actions/${token}`, { method: 'POST' }))
  assert.equal(failed.status, 400)
  const retry = await handler(new Request(`http://notivora.local/notivora/actions/${token}`))
  assert.equal(retry.status, 409)
  assert.equal(((await retry.json()) as { code: string }).code, 'ACTION_ALREADY_TAKEN')
  assert.equal(actions.calls.length, 1)
})

test('email and SMS bodies append the action link', async () => {
  const { notifications, capture, twilio } = await createNotivoraForTests({
    features: ['in-app', 'resend', 'twilio-sms', 'actions'],
  })
  await notifications.send({
    idempotencyKey: 'actions-channels',
    to: { subjectId: 'user-1', email: 'user@example.com', phone: '+15555550100' },
    category: 'transactional',
    channels: ['email', 'sms'],
    inline: { title: 'Approve', body: 'Please approve.' },
    actions: [{ id: 'approve', label: 'Approve' }],
  })
  const email = capture.messages.find((message) => message.channel === 'email')
  assert.equal(email?.body?.includes('Please approve.'), true)
  assert.equal(email?.body?.includes('http://notivora.local/notivora/actions/'), true)
  assert.equal(twilio.requests[0]?.body?.includes('http://notivora.local/notivora/actions/'), true)
  assert.equal(twilio.requests[0]?.body?.includes('reply 1'), false)
})

test('Vonage SMS appends the action link', async () => {
  const { notifications, vonage } = await createNotivoraForTests({
    features: ['in-app', 'vonage-sms', 'actions'],
  })
  await notifications.send({
    idempotencyKey: 'actions-vonage',
    to: { subjectId: 'user-1', phone: '+15555550100' },
    category: 'transactional',
    channels: ['sms'],
    inline: { body: 'Please approve.' },
    actions: [{ id: 'approve', label: 'Approve' }],
  })
  assert.equal(vonage.requests[0]?.text?.includes('Please approve.'), true)
  assert.equal(vonage.requests[0]?.text?.includes('http://notivora.local/notivora/actions/'), true)
  assert.equal(vonage.requests[0]?.text?.includes('reply 1'), false)
})

test('doctor is not ok when actions is selected and the secret is missing', async () => {
  await withEnv({ NOTIVORA_ACTION_SECRET: undefined }, async () => {
    const databaseUrl = sqliteMemoryUrl(`doctor-actions-${Date.now()}`)
    const notifications = createNotivora({ databaseUrl, features: ['in-app', 'actions'] })
    await notifications.migrate()
    const report = await notifications.doctor()
    assert.equal(report.ok, false)
    assert.equal(report.providers.find((provider) => provider.id === 'actions')?.configured, false)
    assert.equal(report.next.some((hint) => hint.includes('NOTIVORA_ACTION_SECRET')), true)
  })
})

test('action routes return 404 when the feature is off', async () => {
  const { handler } = await createNotivoraForTests({ features: 'inbox' })
  const response = await handler(new Request('http://notivora.local/notivora/actions/any-token'))
  assert.equal(response.status, 404)
})

test('replay does not mint a second token', async () => {
  const { notifications, databaseUrl } = await createNotivoraForTests({
    features: ['in-app', 'actions'],
  })
  const input = {
    idempotencyKey: 'actions-replay',
    to: { subjectId: 'user-1' },
    category: 'transactional' as const,
    channels: ['in_app'] as Array<'in_app'>,
    inline: { body: 'Please approve.' },
    actions: [{ id: 'approve', label: 'Approve' }],
  }
  const first = await notifications.send(input)
  const replay = await notifications.send(input)
  assert.equal(replay.notificationId, first.notificationId)
  const driver = await openDriver(databaseUrl)
  try {
    const rows = await driver.all<{ token_hash: string }>('SELECT token_hash FROM notivora_actions')
    assert.equal(rows.length, 1)
  } finally {
    await driver.close()
  }
})

test('consuming approve leaves a reject token open', async () => {
  const { notifications, handler, actions } = await createNotivoraForTests({
    features: ['in-app', 'actions'],
  })
  await notifications.send({
    idempotencyKey: 'actions-two-ids',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app'],
    inline: { body: 'Please decide.' },
    actions: [
      { id: 'approve', label: 'Approve' },
      { id: 'reject', label: 'Reject' },
    ],
  })
  const inbox = await notifications.inbox.list({ subjectId: 'user-1' })
  const body = inbox.items[0]?.body ?? ''
  const tokens = [...body.matchAll(/\/notivora\/actions\/([A-Za-z0-9_-]+)/g)].map((match) => match[1])
  assert.equal(tokens.length, 2)
  const approve = await handler(new Request(`http://notivora.local/notivora/actions/${tokens[0]}`))
  assert.equal(approve.status, 200)
  assert.equal(actions.calls.length, 1)
  assert.equal(actions.calls[0]?.actionId, 'approve')
  const reject = await handler(new Request(`http://notivora.local/notivora/actions/${tokens[1]}`, { method: 'POST' }))
  assert.equal(reject.status, 200)
  assert.equal(actions.calls.length, 2)
  assert.equal(actions.calls[1]?.actionId, 'reject')
})

test('the same token cannot be consumed twice', async () => {
  const { notifications, handler, actions } = await createNotivoraForTests({
    features: ['in-app', 'actions'],
  })
  await notifications.send({
    idempotencyKey: 'actions-twice',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app'],
    inline: { body: 'Please approve.' },
    actions: [{ id: 'approve', label: 'Approve' }],
  })
  const inbox = await notifications.inbox.list({ subjectId: 'user-1' })
  const token = tokenFrom(inbox.items[0]?.body)
  const first = await handler(new Request(`http://notivora.local/notivora/actions/${token}`))
  assert.equal(first.status, 200)
  const second = await handler(new Request(`http://notivora.local/notivora/actions/${token}`, { method: 'POST' }))
  assert.equal(second.status, 409)
  assert.equal(((await second.json()) as { code: string }).code, 'ACTION_ALREADY_TAKEN')
  assert.equal(actions.calls.length, 1)
})

test('Slack text includes the action link', async () => {
  const slackUrl = 'https://hooks.slack.com/services/T/B/actions'
  const { handler, notifications, slack } = await createNotivoraForTests({
    features: ['in-app', 'slack', 'actions'],
  })
  const registered = await handler(
    new Request('http://notivora.local/notivora/endpoints', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-subject-id': 'owner-1',
        'x-tenant-id': 'acme',
        'x-role': 'owner',
      },
      body: JSON.stringify({ channel: 'slack', url: slackUrl }),
    }),
  )
  assert.equal(registered.status, 200)
  await notifications.send({
    idempotencyKey: 'actions-slack',
    tenantId: 'acme',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['slack'],
    inline: { body: 'Please approve.' },
    actions: [{ id: 'approve', label: 'Approve' }],
  })
  assert.equal(slack.requests.length, 1)
  assert.equal(slack.requests[0]?.text?.includes('Please approve.'), true)
  assert.equal(slack.requests[0]?.text?.includes('http://notivora.local/notivora/actions/'), true)
})

test('a custom prefix is used in the action link', async () => {
  const { notifications, handler } = await createNotivoraForTests({
    features: ['in-app', 'actions'],
    prefix: '/n',
  })
  await notifications.send({
    idempotencyKey: 'actions-prefix',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app'],
    inline: { body: 'Please approve.' },
    actions: [{ id: 'approve', label: 'Approve' }],
  })
  const inbox = await notifications.inbox.list({ subjectId: 'user-1' })
  const match = inbox.items[0]?.body?.match(/\/n\/actions\/([A-Za-z0-9_-]+)/)
  assert.ok(match?.[1])
  const consumed = await handler(new Request(`http://notivora.local/n/actions/${match[1]}`))
  assert.equal(consumed.status, 200)
})

test('a workspace that enables actions can consume a tenant token', async () => {
  const { notifications, handler, actions } = await createNotivoraForTests({
    features: 'inbox',
  })
  await notifications.config.setFeatures({
    tenantId: 'acme',
    features: ['in-app', 'actions'],
    actorSubjectId: 'admin-1',
  })
  await notifications.send({
    idempotencyKey: 'actions-tenant',
    tenantId: 'acme',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app'],
    inline: { body: 'Please approve.' },
    actions: [{ id: 'approve', label: 'Approve' }],
  })
  const inbox = await notifications.inbox.list({ subjectId: 'user-1', tenantId: 'acme' })
  const token = tokenFrom(inbox.items[0]?.body)
  const consumed = await handler(new Request(`http://notivora.local/notivora/actions/${token}`))
  assert.equal(consumed.status, 200)
  assert.equal(actions.calls.length, 1)
})

test('a workspace that disables actions rejects send and consume', async () => {
  const { notifications, handler } = await createNotivoraForTests({
    features: ['in-app', 'actions'],
  })
  await notifications.send({
    idempotencyKey: 'actions-before-disable',
    tenantId: 'acme',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app'],
    inline: { body: 'Please approve.' },
    actions: [{ id: 'approve', label: 'Approve' }],
  })
  const inbox = await notifications.inbox.list({ subjectId: 'user-1', tenantId: 'acme' })
  const token = tokenFrom(inbox.items[0]?.body)
  await notifications.config.setFeatures({
    tenantId: 'acme',
    features: ['in-app'],
    actorSubjectId: 'admin-1',
  })
  await assert.rejects(
    () =>
      notifications.send({
        idempotencyKey: 'actions-after-disable',
        tenantId: 'acme',
        to: { subjectId: 'user-1' },
        category: 'transactional',
        channels: ['in_app'],
        inline: { body: 'Please approve.' },
        actions: [{ id: 'approve', label: 'Approve' }],
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'FEATURE_NOT_ENABLED',
  )
  const blocked = await handler(new Request(`http://notivora.local/notivora/actions/${token}`))
  assert.equal(blocked.status, 404)
})

test('send with actions fails when the secret or public base URL is missing', async () => {
  await withEnv({ NOTIVORA_ACTION_SECRET: undefined, NOTIVORA_PUBLIC_BASE_URL: undefined }, async () => {
    const missingSecret = createNotivora({
      databaseUrl: sqliteMemoryUrl(`actions-no-secret-${Date.now()}`),
      features: ['in-app', 'actions'],
      publicBaseUrl: 'https://notify.example',
    })
    await missingSecret.migrate()
    await assert.rejects(
      () =>
        missingSecret.send({
          idempotencyKey: 'actions-no-secret',
          to: { subjectId: 'user-1' },
          category: 'transactional',
          inline: { body: 'Please approve.' },
          actions: [{ id: 'approve', label: 'Approve' }],
        }),
      (error: unknown) => error instanceof Error && 'code' in error && error.code === 'PROVIDER_NOT_CONFIGURED',
    )

    const missingBase = createNotivora({
      databaseUrl: sqliteMemoryUrl(`actions-no-base-${Date.now()}`),
      features: ['in-app', 'actions'],
    })
    await missingBase.migrate()
    await withEnv({ NOTIVORA_ACTION_SECRET: 'action-secret-for-send' }, async () => {
      await assert.rejects(
        () =>
          missingBase.send({
            idempotencyKey: 'actions-no-base',
            to: { subjectId: 'user-1' },
            category: 'transactional',
            inline: { body: 'Please approve.' },
            actions: [{ id: 'approve', label: 'Approve' }],
          }),
        (error: unknown) => error instanceof Error && 'code' in error && error.code === 'INVALID_INPUT',
      )
    })
  })
})

test('config.get reports actions configured and never returns the secret', async () => {
  const previous = process.env.NOTIVORA_CONFIG_SECRET
  process.env.NOTIVORA_CONFIG_SECRET = 'notivora-config-secret-for-tests'
  const planted = 'action-secret-do-not-leak'
  try {
    const client = createNotivora({
      databaseUrl: sqliteMemoryUrl(`actions-config-${Date.now()}`),
      features: ['in-app', 'actions'],
    })
    await client.migrate()
    await client.config.setSecret({
      provider: 'actions',
      values: { NOTIVORA_ACTION_SECRET: planted },
      actorSubjectId: 'admin-1',
    })
    const listed = await client.config.get()
    assert.equal(JSON.stringify(listed).includes(planted), false)
    assert.equal(listed.providers.find((provider) => provider.id === 'actions')?.configured, true)
  } finally {
    if (previous === undefined) delete process.env.NOTIVORA_CONFIG_SECRET
    else process.env.NOTIVORA_CONFIG_SECRET = previous
  }
})

test('a workspace without an action secret does not use another workspace secret', async () => {
  const previous = process.env.NOTIVORA_CONFIG_SECRET
  process.env.NOTIVORA_CONFIG_SECRET = 'notivora-config-secret-for-tests'
  try {
    const databaseUrl = sqliteMemoryUrl(`actions-workspace-${Date.now()}`)
    const client = createNotivoraWithOptions({
      databaseUrl,
      features: ['in-app', 'actions'],
      actionIncludeEnv: false,
      publicBaseUrl: 'http://notivora.local',
    })
    await client.migrate()
    await client.config.setSecret({
      tenantId: 'acme',
      provider: 'actions',
      values: { NOTIVORA_ACTION_SECRET: 'acme-action-secret' },
      actorSubjectId: 'admin-1',
    })
    await assert.rejects(
      () =>
        client.send({
          idempotencyKey: 'actions-other-workspace',
          tenantId: 'other',
          to: { subjectId: 'user-1' },
          category: 'transactional',
          channels: ['in_app'],
          inline: { body: 'Please approve.' },
          actions: [{ id: 'approve', label: 'Approve' }],
        }),
      (error: unknown) => error instanceof Error && 'code' in error && error.code === 'PROVIDER_NOT_CONFIGURED',
    )
  } finally {
    if (previous === undefined) delete process.env.NOTIVORA_CONFIG_SECRET
    else process.env.NOTIVORA_CONFIG_SECRET = previous
  }
})

test('CLI doctor JSON does not contain the action token', async () => {
  await withEnv(
    {
      NOTIVORA_ACTION_SECRET: 'action-secret-for-cli-doctor',
      NOTIVORA_PUBLIC_BASE_URL: 'https://notify.example',
    },
    async () => {
      const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '../bin/notivora.js')
      const dir = mkdtempSync(path.join(tmpdir(), 'notivora-actions-doctor-'))
      const databaseUrl = `sqlite:${path.join(dir, 'doctor.db')}`
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        NOTIVORA_DATABASE_URL: databaseUrl,
        NOTIVORA_FEATURES: 'in-app,actions',
        NOTIVORA_ACTION_SECRET: 'action-secret-for-cli-doctor',
        NOTIVORA_PUBLIC_BASE_URL: 'https://notify.example',
      }
      const notifications = createNotivora({
        databaseUrl,
        features: ['in-app', 'actions'],
        publicBaseUrl: 'https://notify.example',
      })
      await notifications.migrate()
      await notifications.send({
        idempotencyKey: 'actions-cli-doctor',
        to: { subjectId: 'user-1' },
        category: 'transactional',
        channels: ['in_app'],
        inline: { body: 'Please approve.' },
        actions: [{ id: 'approve', label: 'Approve' }],
      })
      const inbox = await notifications.inbox.list({ subjectId: 'user-1' })
      const token = tokenFrom(inbox.items[0]?.body)
      const result = spawnSync(process.execPath, [cli, 'doctor', '--json'], { encoding: 'utf8', env })
      assert.equal(result.stdout.includes(token), false)
      assert.equal(result.stdout.includes('action-secret-for-cli-doctor'), false)
      const report = JSON.parse(result.stdout) as { ok: boolean }
      assert.equal(report.ok, true)
    },
  )
})

test('SMS uses reply 1 when replies is also on', async () => {
  const { notifications, twilio } = await createNotivoraForTests({
    features: ['in-app', 'twilio-sms', 'actions', 'replies'],
  })
  await notifications.send({
    idempotencyKey: 'actions-sms-reply',
    to: { subjectId: 'user-1', phone: '+15555550100' },
    category: 'transactional',
    channels: ['sms'],
    inline: { body: 'Please approve.' },
    actions: [{ id: 'approve', label: 'Approve' }],
  })
  assert.equal(twilio.requests[0]?.body?.includes('reply 1 for Approve'), true)
  assert.equal(twilio.requests[0]?.body?.includes('http://notivora.local/notivora/actions/'), false)
})
