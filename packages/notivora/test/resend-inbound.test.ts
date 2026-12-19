import assert from 'node:assert/strict'
import { createHash, createHmac } from 'node:crypto'
import test from 'node:test'
import type { Clock } from '../dist/clock.js'
import { FEATURES } from '../dist/features/registry.js'
import { createNotivoraWithOptions } from '../dist/server/create.js'
import {
  createNotivoraForTests,
  createResendFakeFetch,
  TEST_RESEND_WEBHOOK_SECRET,
} from '../dist/testing/index.js'
import { openDriver, sqliteMemoryUrl } from '../dist/storage/driver.js'

const FEATURES_ON = ['in-app', 'resend', 'replies', 'actions'] as const
const CLOCK_START = '2026-01-01T00:00:00.000Z'
const PLANTED_BODY = 'INBOUND_BODY_MARKER_DO_NOT_LEAK'

function createClock(start = CLOCK_START): Clock {
  const current = new Date(start)
  return {
    now() {
      return current
    },
  }
}

function unixSeconds(iso: string): string {
  return String(Math.floor(new Date(iso).getTime() / 1000))
}

function signPayload(secret: string, id: string, timestamp: string, payload: string): string {
  const raw = secret.startsWith('whsec_') ? secret.slice('whsec_'.length) : secret
  const digest = createHmac('sha256', Buffer.from(raw, 'base64')).update(`${id}.${timestamp}.${payload}`).digest('base64')
  return `v1,${digest}`
}

function webhookRequest(options: {
  payload: unknown
  secret?: string
  id?: string
  timestamp?: string
  signature?: string
}): Request {
  const payload = JSON.stringify(options.payload)
  const id = options.id ?? 'msg_inbound_1'
  const timestamp = options.timestamp ?? unixSeconds(CLOCK_START)
  const signature = options.signature ?? signPayload(options.secret ?? TEST_RESEND_WEBHOOK_SECRET, id, timestamp, payload)
  return new Request('http://notivora.local/notivora/webhooks/resend', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'svix-id': id,
      'svix-timestamp': timestamp,
      'svix-signature': signature,
    },
    body: payload,
  })
}

async function sendAsk(notifications: {
  send(input: {
    idempotencyKey: string
    to: { subjectId: string; email: string }
    category: 'transactional'
    channels: ['email']
    inline: { title: string; body: string }
    expectsReply: true
    actions?: Array<{ id: string; label: string }>
  }): Promise<{ notificationId: string }>
}, key: string, email = 'a@example.com') {
  return notifications.send({
    idempotencyKey: key,
    to: { subjectId: 'user-1', email },
    category: 'transactional',
    channels: ['email'],
    inline: { title: 'Confirm', body: 'Can you confirm?' },
    expectsReply: true,
  })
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

function replyToOf(body: Record<string, unknown> | undefined): string {
  const headers = body?.headers
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) return ''
  const value = (headers as Record<string, unknown>)['Reply-To']
  return typeof value === 'string' ? value : ''
}

test('outbound email with expectsReply sets Reply-To and stores the provider message id', async () => {
  const { notifications, resend, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_ON],
    clock: createClock(),
  })
  const sent = await sendAsk(notifications, 'reply-resend-address')
  const replyTo = replyToOf(resend.requests[0]?.body)
  assert.equal(replyTo.startsWith('n-'), true)
  assert.equal(replyTo.endsWith('@reply.notivora.test'), true)
  const driver = await openDriver(databaseUrl)
  try {
    const window = await driver.get<{ reply_token: string | null; address: string | null }>(
      'SELECT reply_token, address FROM notivora_reply_windows WHERE notification_id = ?',
      [sent.notificationId],
    )
    const delivery = await driver.get<{ provider_message_id: string | null }>(
      'SELECT provider_message_id FROM notivora_deliveries WHERE notification_id = ?',
      [sent.notificationId],
    )
    const token = replyTo.slice(2).split('@')[0] ?? ''
    assert.equal(window?.reply_token, createHash('sha256').update(token).digest('hex'))
    assert.notEqual(window?.reply_token, token)
    assert.equal(window?.address, 'a@example.com')
    assert.equal(delivery?.provider_message_id, 're_1')
  } finally {
    await driver.close()
  }
})

test('In-Reply-To matches one delivery and onReply gets provider_thread', async () => {
  const { notifications, handler, replies, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_ON],
    clock: createClock(),
  })
  const sent = await sendAsk(notifications, 'reply-resend-thread')
  const driver = await openDriver(databaseUrl)
  let messageId = ''
  try {
    const delivery = await driver.get<{ provider_message_id: string | null }>(
      'SELECT provider_message_id FROM notivora_deliveries WHERE notification_id = ?',
      [sent.notificationId],
    )
    messageId = delivery?.provider_message_id ?? ''
  } finally {
    await driver.close()
  }
  const response = await handler(
    webhookRequest({
      payload: {
        type: 'email.received',
        data: {
          email_id: 'in_1',
          from: 'a@example.com',
          to: ['inbox@reply.notivora.test'],
          text: 'Yes, confirmed.',
          headers: { 'In-Reply-To': `<${messageId}>` },
        },
      },
    }),
  )
  assert.equal(response.status, 200)
  assert.equal(replies.calls.length, 1)
  assert.equal(replies.calls[0]?.correlation, 'provider_thread')
  assert.equal(replies.calls[0]?.notificationId, sent.notificationId)
  assert.equal(replies.calls[0]?.text, 'Yes, confirmed.')
})

test('Reply-To token matches and onReply gets reply_address', async () => {
  const { notifications, handler, replies, resend } = await createNotivoraForTests({
    features: [...FEATURES_ON],
    clock: createClock(),
  })
  const sent = await sendAsk(notifications, 'reply-resend-token')
  const replyTo = replyToOf(resend.requests[0]?.body)
  const response = await handler(
    webhookRequest({
      id: 'msg_inbound_token',
      payload: {
        type: 'email.received',
        data: {
          email_id: 'in_2',
          from: 'a@example.com',
          to: [replyTo],
          text: 'Token reply.',
        },
      },
    }),
  )
  assert.equal(response.status, 200)
  assert.equal(replies.calls.length, 1)
  assert.equal(replies.calls[0]?.correlation, 'reply_address')
  assert.equal(replies.calls[0]?.notificationId, sent.notificationId)
})

test('one open window for the sender matches latest_open_window', async () => {
  const { notifications, handler, replies } = await createNotivoraForTests({
    features: [...FEATURES_ON],
    clock: createClock(),
  })
  const sent = await sendAsk(notifications, 'reply-resend-latest')
  const response = await handler(
    webhookRequest({
      id: 'msg_inbound_latest',
      payload: {
        type: 'email.received',
        data: {
          email_id: 'in_latest',
          from: 'a@example.com',
          to: ['inbox@reply.notivora.test'],
          text: 'Latest window.',
        },
      },
    }),
  )
  assert.equal(response.status, 200)
  assert.equal(replies.calls.length, 1)
  assert.equal(replies.calls[0]?.correlation, 'latest_open_window')
  assert.equal(replies.calls[0]?.notificationId, sent.notificationId)
})

test('two open windows without thread headers store one ambiguous row and do not call onAction', async () => {
  const { notifications, handler, replies, actions, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_ON],
    clock: createClock(),
  })
  await notifications.send({
    idempotencyKey: 'reply-resend-amb-1',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    inline: { title: 'One', body: 'First?' },
    expectsReply: true,
    actions: [{ id: 'approve', label: 'Approve' }],
  })
  await notifications.send({
    idempotencyKey: 'reply-resend-amb-2',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    inline: { title: 'Two', body: 'Second?' },
    expectsReply: true,
    actions: [{ id: 'approve', label: 'Approve' }],
  })
  const response = await handler(
    webhookRequest({
      id: 'msg_inbound_amb',
      payload: {
        type: 'email.received',
        data: {
          email_id: 'in_3',
          from: 'a@example.com',
          to: ['inbox@reply.notivora.test'],
          text: PLANTED_BODY,
        },
      },
    }),
  )
  assert.equal(response.status, 200)
  assert.equal(replies.calls.length, 1)
  assert.equal(replies.calls[0]?.correlation, 'ambiguous')
  assert.equal(actions.calls.length, 0)
  const driver = await openDriver(databaseUrl)
  try {
    const inbound = await driver.all<{ correlation: string; window_id: string | null }>(
      'SELECT correlation, window_id FROM notivora_inbound_messages',
    )
    const windows = await driver.all<{ status: string }>('SELECT status FROM notivora_reply_windows')
    assert.equal(inbound.length, 1)
    assert.equal(inbound[0]?.correlation, 'ambiguous')
    assert.equal(inbound[0]?.window_id, null)
    assert.equal(windows.every((row) => row.status === 'open'), true)
  } finally {
    await driver.close()
  }
})

test('duplicate svix-id does not insert a second inbound row', async () => {
  const { notifications, handler, replies, resend, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_ON],
    clock: createClock(),
  })
  await sendAsk(notifications, 'reply-resend-dup')
  const replyTo = replyToOf(resend.requests[0]?.body)
  const request = () =>
    webhookRequest({
      id: 'msg_inbound_dup',
      payload: {
        type: 'email.received',
        data: { email_id: 'in_4', from: 'a@example.com', to: [replyTo], text: 'Once.' },
      },
    })
  assert.equal((await handler(request())).status, 200)
  assert.equal((await handler(request())).status, 200)
  assert.equal(replies.calls.length, 1)
  const driver = await openDriver(databaseUrl)
  try {
    const inbound = await driver.get<{ count: number }>('SELECT COUNT(*) AS count FROM notivora_inbound_messages')
    assert.equal(inbound?.count, 1)
  } finally {
    await driver.close()
  }
})

test('a bad signature writes neither a provider event nor an inbound row', async () => {
  const { notifications, handler, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_ON],
    clock: createClock(),
  })
  await sendAsk(notifications, 'reply-resend-bad-sig')
  const response = await handler(
    webhookRequest({
      payload: {
        type: 'email.received',
        data: { email_id: 'in_5', from: 'a@example.com', to: ['n-x@reply.notivora.test'], text: PLANTED_BODY },
      },
      signature: 'v1,not-a-valid-signature',
    }),
  )
  assert.equal(response.status, 401)
  const driver = await openDriver(databaseUrl)
  try {
    const events = await driver.get<{ count: number }>('SELECT COUNT(*) AS count FROM notivora_provider_events')
    const inbound = await driver.get<{ count: number }>('SELECT COUNT(*) AS count FROM notivora_inbound_messages')
    assert.equal(events?.count, 0)
    assert.equal(inbound?.count, 0)
  } finally {
    await driver.close()
  }
})

test('SMTP remains send-only and has no inbound route', async () => {
  assert.equal(FEATURES.smtp.inbound, false)
  assert.deepEqual(FEATURES.smtp.routes, [])
  const { handler } = await createNotivoraForTests({
    features: ['smtp', 'replies'],
    clock: createClock(),
  })
  const response = await handler(
    new Request('http://notivora.local/notivora/webhooks/smtp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    }),
  )
  assert.equal(response.status, 404)
})

test('replies off ignores inbound mail and still marks delivered', async () => {
  const { notifications, handler, replies, databaseUrl } = await createNotivoraForTests({
    features: ['in-app', 'resend'],
    clock: createClock(),
  })
  const sent = await notifications.send({
    idempotencyKey: 'reply-resend-off',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    inline: { title: 'Hi', body: 'Hello' },
  })
  const inbound = await handler(
    webhookRequest({
      id: 'msg_inbound_off',
      payload: {
        type: 'email.received',
        data: { email_id: 'in_6', from: 'a@example.com', to: ['inbox@example.com'], text: PLANTED_BODY },
      },
    }),
  )
  assert.equal(inbound.status, 200)
  assert.equal(replies.calls.length, 0)
  const delivered = await handler(
    webhookRequest({
      id: 'msg_delivered_off',
      payload: { type: 'email.delivered', data: { email_id: 're_1', to: ['a@example.com'] } },
    }),
  )
  assert.equal(delivered.status, 200)
  const driver = await openDriver(databaseUrl)
  try {
    const tables = await driver.get<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'notivora_inbound_messages'",
    )
    const delivery = await driver.get<{ status: string }>(
      'SELECT status FROM notivora_deliveries WHERE notification_id = ?',
      [sent.notificationId],
    )
    assert.equal(tables, undefined)
    assert.equal(delivery?.status, 'delivered')
  } finally {
    await driver.close()
  }
})

test('doctor ok is false when resend and replies are on and the reply domain is empty', async () => {
  const client = createNotivoraWithOptions({
    databaseUrl: sqliteMemoryUrl(`reply-domain-${Date.now()}`),
    features: ['resend', 'replies'],
    resendIncludeEnv: false,
  })
  await client.migrate()
  const report = await client.doctor()
  assert.equal(report.ok, false)
  assert.equal(report.replyDomain, null)
  assert.equal(report.next.includes('Set NOTIVORA_REPLY_DOMAIN'), true)
  assert.equal(JSON.stringify(report).includes('whsec_'), false)
})

test('References matches one delivery and onReply gets provider_thread', async () => {
  const { notifications, handler, replies, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_ON],
    clock: createClock(),
  })
  const sent = await sendAsk(notifications, 'reply-resend-references')
  const driver = await openDriver(databaseUrl)
  let messageId = ''
  try {
    const delivery = await driver.get<{ provider_message_id: string | null }>(
      'SELECT provider_message_id FROM notivora_deliveries WHERE notification_id = ?',
      [sent.notificationId],
    )
    messageId = delivery?.provider_message_id ?? ''
  } finally {
    await driver.close()
  }
  const response = await handler(
    webhookRequest({
      id: 'msg_inbound_references',
      payload: {
        type: 'email.received',
        data: {
          email_id: 'in_ref',
          from: 'a@example.com',
          to: ['inbox@reply.notivora.test'],
          text: 'Via references.',
          headers: { References: `<other@example.com> <${messageId}@resend.dev>` },
        },
      },
    }),
  )
  assert.equal(response.status, 200)
  assert.equal(replies.calls[0]?.correlation, 'provider_thread')
  assert.equal(replies.calls[0]?.notificationId, sent.notificationId)
})

test('inbound text longer than 8192 is truncated', async () => {
  const { notifications, handler, replies, resend, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_ON],
    clock: createClock(),
  })
  await sendAsk(notifications, 'reply-resend-trunc')
  const replyTo = replyToOf(resend.requests[0]?.body)
  const long = `Z${'a'.repeat(8192)}`
  const response = await handler(
    webhookRequest({
      id: 'msg_inbound_trunc',
      payload: {
        type: 'email.received',
        data: { email_id: 'in_trunc', from: 'a@example.com', to: [replyTo], text: long },
      },
    }),
  )
  assert.equal(response.status, 200)
  assert.equal(replies.calls[0]?.text?.length, 8192)
  const driver = await openDriver(databaseUrl)
  try {
    const inbound = await driver.get<{ text: string | null }>('SELECT text FROM notivora_inbound_messages')
    assert.equal(inbound?.text?.length, 8192)
  } finally {
    await driver.close()
  }
})

test('a metadata-only webhook loads the received email and correlates provider_thread', async () => {
  const fake = createResendFakeFetch({
    receiving: {
      in_meta: {
        text: 'Fetched body.',
        headers: { 'In-Reply-To': '<re_1>' },
      },
    },
  })
  const { notifications, handler, replies } = await createNotivoraForTests({
    features: [...FEATURES_ON],
    clock: createClock(),
    fetch: fake.fetch,
  })
  const sent = await sendAsk(notifications, 'reply-resend-meta')
  const response = await handler(
    webhookRequest({
      id: 'msg_inbound_meta',
      payload: {
        type: 'email.received',
        data: {
          email_id: 'in_meta',
          from: 'a@example.com',
          to: ['inbox@reply.notivora.test'],
        },
      },
    }),
  )
  assert.equal(response.status, 200)
  assert.equal(replies.calls[0]?.correlation, 'provider_thread')
  assert.equal(replies.calls[0]?.notificationId, sent.notificationId)
  assert.equal(replies.calls[0]?.text, 'Fetched body.')
  assert.equal(fake.requests.some((row) => row.url.includes('/emails/receiving/in_meta')), true)
})

test('a missing reply domain throws PROVIDER_NOT_CONFIGURED and does not send', async () => {
  await withEnv(
    {
      NOTIVORA_REPLY_DOMAIN: undefined,
      NOTIVORA_RESEND_API_KEY: undefined,
      NOTIVORA_EMAIL_FROM: undefined,
    },
    async () => {
      const fake = createResendFakeFetch()
      const client = createNotivoraWithOptions({
        databaseUrl: sqliteMemoryUrl(`reply-domain-send-${Date.now()}`),
        features: ['in-app', 'resend', 'replies'],
        fetch: fake.fetch,
        resendFallback: {
          apiKey: 're_test_helper',
          from: 'noreply@notivora.test',
          webhookSecret: TEST_RESEND_WEBHOOK_SECRET,
        },
        resendIncludeEnv: false,
      })
      await client.migrate()
      await assert.rejects(
        () =>
          client.send({
            idempotencyKey: 'reply-domain-missing',
            to: { subjectId: 'user-1', email: 'a@example.com' },
            category: 'transactional',
            channels: ['email'],
            inline: { title: 'Confirm', body: 'Can you confirm?' },
            expectsReply: true,
          }),
        (error: unknown) => error instanceof Error && 'code' in error && error.code === 'PROVIDER_NOT_CONFIGURED',
      )
      assert.equal(fake.requests.length, 0)
    },
  )
})

test('a workspace without a reply domain does not use another workspace domain', async () => {
  await withEnv(
    {
      NOTIVORA_CONFIG_SECRET: 'notivora-config-secret-for-tests',
      NOTIVORA_REPLY_DOMAIN: undefined,
      NOTIVORA_RESEND_API_KEY: undefined,
      NOTIVORA_EMAIL_FROM: undefined,
    },
    async () => {
      const fake = createResendFakeFetch()
      const client = createNotivoraWithOptions({
        databaseUrl: sqliteMemoryUrl(`reply-domain-tenant-${Date.now()}`),
        features: ['in-app', 'resend', 'replies'],
        fetch: fake.fetch,
        resendIncludeEnv: false,
      })
      await client.migrate()
      await client.config.setSecret({
        provider: 'resend',
        tenantId: 'ten_b',
        values: {
          NOTIVORA_RESEND_API_KEY: 're_workspace_b_only_key',
          NOTIVORA_EMAIL_FROM: 'b@example.com',
          NOTIVORA_REPLY_DOMAIN: 'b.reply.test',
        },
        actorSubjectId: 'admin-1',
      })
      await assert.rejects(
        () =>
          client.send({
            idempotencyKey: 'reply-domain-tenant-a',
            tenantId: 'ten_a',
            to: { subjectId: 'user-1', email: 'a@example.com' },
            category: 'transactional',
            channels: ['email'],
            inline: { title: 'Confirm', body: 'Can you confirm?' },
            expectsReply: true,
          }),
        (error: unknown) => error instanceof Error && 'code' in error && error.code === 'PROVIDER_NOT_CONFIGURED',
      )
      const sent = await client.send({
        idempotencyKey: 'reply-domain-tenant-b',
        tenantId: 'ten_b',
        to: { subjectId: 'user-1', email: 'b@example.com' },
        category: 'transactional',
        channels: ['email'],
        inline: { title: 'Confirm', body: 'Can you confirm?' },
        expectsReply: true,
      })
      assert.equal(sent.status, 'sent')
      const posted = fake.requests.find((row) => row.url === 'https://api.resend.com/emails')
      const headers = posted?.body.headers
      const replyTo =
        headers && typeof headers === 'object' && !Array.isArray(headers)
          ? (headers as Record<string, unknown>)['Reply-To']
          : ''
      assert.equal(typeof replyTo, 'string')
      assert.equal(String(replyTo).endsWith('@b.reply.test'), true)
    },
  )
})

test('doctor may print the reply domain and never prints the webhook secret or inbound body', async () => {
  const { notifications, handler, resend } = await createNotivoraForTests({
    features: [...FEATURES_ON],
    clock: createClock(),
  })
  await sendAsk(notifications, 'reply-resend-doctor-domain')
  const replyTo = replyToOf(resend.requests[0]?.body)
  await handler(
    webhookRequest({
      id: 'msg_inbound_doctor',
      payload: {
        type: 'email.received',
        data: { email_id: 'in_doctor', from: 'a@example.com', to: [replyTo], text: PLANTED_BODY },
      },
    }),
  )
  const report = await notifications.doctor()
  const config = await notifications.config.get()
  assert.equal(report.replyDomain, 'reply.notivora.test')
  assert.equal(JSON.stringify(report).includes(PLANTED_BODY), false)
  assert.equal(JSON.stringify(report).includes('whsec_'), false)
  assert.equal(JSON.stringify(config).includes('reply.notivora.test'), false)
  assert.equal(JSON.stringify(config).includes(TEST_RESEND_WEBHOOK_SECRET), false)
})
