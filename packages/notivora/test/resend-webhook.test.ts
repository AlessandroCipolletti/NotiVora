import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import test from 'node:test'
import type { Clock } from '../dist/clock.js'
import { createNotivoraHandler } from '../dist/http/index.js'
import { createNotivora } from '../dist/server/index.js'
import { defineTemplates } from '../dist/server/index.js'
import {
  createNotivoraForTests,
  createResendFakeFetch,
  TEST_RESEND_WEBHOOK_SECRET,
} from '../dist/testing/index.js'
import { openDriver, sqliteMemoryUrl } from '../dist/storage/driver.js'

const FEATURES = ['in-app', 'resend', 'templates'] as const
const PLANTED = 'whsec_planted_webhook_secret_do_not_leak'
const CLOCK_START = '2026-01-01T00:00:00.000Z'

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
  const id = options.id ?? 'msg_1'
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

async function eventCount(databaseUrl: string): Promise<number> {
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ n: number }>('SELECT COUNT(*) AS n FROM notivora_provider_events')
    return Number(row?.n ?? 0)
  } finally {
    await driver.close()
  }
}

async function deliveryByNotification(
  databaseUrl: string,
  notificationId: string,
): Promise<{ status: string; provider_message_id: string | null } | undefined> {
  const driver = await openDriver(databaseUrl)
  try {
    return await driver.get<{ status: string; provider_message_id: string | null }>(
      'SELECT status, provider_message_id FROM notivora_deliveries WHERE notification_id = ?',
      [notificationId],
    )
  } finally {
    await driver.close()
  }
}

test('a bad Resend signature returns 401 and writes zero provider events', async () => {
  const { handler, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
    templates,
    clock: createClock(),
  })
  const response = await handler(
    webhookRequest({
      payload: { type: 'email.delivered', data: { email_id: 're_1', to: ['a@example.com'] } },
      signature: 'v1,not-a-valid-signature',
    }),
  )
  assert.equal(response.status, 401)
  assert.deepEqual(await response.json(), { code: 'INBOUND_SIGNATURE_INVALID' })
  assert.equal(await eventCount(databaseUrl), 0)
})

test('a timestamp older than 5 minutes returns 401 and writes nothing', async () => {
  const { handler, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
    templates,
    clock: createClock(),
  })
  const timestamp = unixSeconds('2025-12-31T23:54:00.000Z')
  const payload = { type: 'email.delivered', data: { email_id: 're_1', to: ['a@example.com'] } }
  const response = await handler(webhookRequest({ payload, timestamp }))
  assert.equal(response.status, 401)
  assert.equal(await eventCount(databaseUrl), 0)
})

test('a missing Svix header returns 401 and writes nothing', async () => {
  const { handler, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
    templates,
    clock: createClock(),
  })
  const payload = JSON.stringify({ type: 'email.delivered', data: { email_id: 're_1', to: ['a@example.com'] } })
  const response = await handler(
    new Request('http://notivora.local/notivora/webhooks/resend', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: payload,
    }),
  )
  assert.equal(response.status, 401)
  assert.deepEqual(await response.json(), { code: 'INBOUND_SIGNATURE_INVALID' })
  assert.equal(await eventCount(databaseUrl), 0)
})

test('a timestamp more than 5 minutes in the future returns 401 and writes nothing', async () => {
  const { handler, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
    templates,
    clock: createClock(),
  })
  const timestamp = unixSeconds('2026-01-01T00:06:00.000Z')
  const payload = { type: 'email.delivered', data: { email_id: 're_1', to: ['a@example.com'] } }
  const response = await handler(webhookRequest({ payload, timestamp }))
  assert.equal(response.status, 401)
  assert.equal(await eventCount(databaseUrl), 0)
})

test('a delivered event updates one row and does not use authenticate', async () => {
  const { notifications, handler, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
    templates,
    clock: createClock(),
  })
  const sent = await notifications.send({
    idempotencyKey: 'webhook-delivered',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    template: 'invoice-paid',
    data: { invoiceId: 'inv_1' },
  })
  assert.equal(sent.deliveries[0]?.status, 'sent')
  const response = await handler(
    webhookRequest({
      payload: { type: 'email.delivered', data: { email_id: 're_1', to: ['a@example.com'] } },
    }),
  )
  assert.equal(response.status, 200)
  const row = await deliveryByNotification(databaseUrl, sent.notificationId)
  assert.equal(row?.status, 'delivered')
  assert.equal(await eventCount(databaseUrl), 1)
})

test('the same event id twice does not double-insert and does not throw', async () => {
  const { notifications, handler, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
    templates,
    clock: createClock(),
  })
  const sent = await notifications.send({
    idempotencyKey: 'webhook-dup',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    template: 'invoice-paid',
    data: { invoiceId: 'inv_1' },
  })
  const payload = { type: 'email.delivered', data: { email_id: 're_1', to: ['a@example.com'] } }
  const first = await handler(webhookRequest({ payload, id: 'msg_dup' }))
  const second = await handler(webhookRequest({ payload, id: 'msg_dup' }))
  assert.equal(first.status, 200)
  assert.equal(second.status, 200)
  assert.equal(await eventCount(databaseUrl), 1)
  const row = await deliveryByNotification(databaseUrl, sent.notificationId)
  assert.equal(row?.status, 'delivered')
})

test('a bounce cancels a queued sibling and a new send does not create an email delivery', async () => {
  let nextId = 1
  const fake = createResendFakeFetch()
  const fetchImpl = async (url: string, init?: RequestInit) => {
    const response = await fake.fetch(url, init)
    const body = (await response.json()) as { id: string }
    return new Response(JSON.stringify({ ...body, id: `re_bounce_${nextId++}` }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  const { notifications, handler, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
    templates,
    clock: createClock(),
    fetch: fetchImpl,
  })
  const first = await notifications.send({
    idempotencyKey: 'webhook-bounce-1',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    template: 'invoice-paid',
    data: { invoiceId: 'inv_1' },
  })
  const queued = await notifications.send({
    idempotencyKey: 'webhook-bounce-2',
    to: { subjectId: 'user-2', email: 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    template: 'invoice-paid',
    data: { invoiceId: 'inv_2' },
    sendAt: '2026-01-02T00:00:00.000Z',
  })
  const queuedSecurity = await notifications.send({
    idempotencyKey: 'webhook-bounce-2-security',
    to: { subjectId: 'user-2b', email: 'a@example.com' },
    category: 'security',
    channels: ['email'],
    template: 'invoice-paid',
    data: { invoiceId: 'inv_2b' },
    sendAt: '2026-01-02T00:00:00.000Z',
  })
  assert.equal(first.deliveries[0]?.status, 'sent')
  assert.equal(queued.deliveries[0]?.status, 'queued')
  assert.equal(queuedSecurity.deliveries[0]?.status, 'queued')
  const bounce = await handler(
    webhookRequest({
      id: 'msg_bounce',
      payload: { type: 'email.bounced', data: { email_id: 're_bounce_1', to: ['a@example.com'] } },
    }),
  )
  assert.equal(bounce.status, 200)
  assert.equal((await deliveryByNotification(databaseUrl, first.notificationId))?.status, 'bounced')
  assert.equal((await deliveryByNotification(databaseUrl, queued.notificationId))?.status, 'cancelled')
  assert.equal((await deliveryByNotification(databaseUrl, queuedSecurity.notificationId))?.status, 'cancelled')

  const blocked = await notifications.send({
    idempotencyKey: 'webhook-bounce-3',
    to: { subjectId: 'user-3', email: 'a@example.com' },
    category: 'security',
    channels: ['email'],
    template: 'invoice-paid',
    data: { invoiceId: 'inv_3' },
  })
  assert.equal(blocked.status, 'suppressed')
  assert.equal(blocked.deliveries.length, 0)

  const mixed = await notifications.send({
    idempotencyKey: 'webhook-bounce-4',
    to: { subjectId: 'user-4', email: 'A@Example.com' },
    category: 'security',
    channels: ['email', 'in_app'],
    template: 'invoice-paid',
    data: { invoiceId: 'inv_4' },
  })
  assert.equal(mixed.deliveries.length, 1)
  assert.equal(mixed.deliveries[0]?.channel, 'in_app')
  assert.equal(mixed.deliveries[0]?.status, 'sent')

  const replayBounce = await handler(
    webhookRequest({
      id: 'msg_bounce',
      payload: { type: 'email.bounced', data: { email_id: 're_bounce_1', to: ['a@example.com'] } },
    }),
  )
  assert.equal(replayBounce.status, 200)

  const driver = await openDriver(databaseUrl)
  try {
    const suppression = await driver.get<{ reason: string; kind: string }>(
      'SELECT reason, kind FROM notivora_suppressions WHERE address = ?',
      ['a@example.com'],
    )
    assert.equal(suppression?.kind, 'email')
    assert.equal(suppression?.reason, 'bounce')
    const stored = await driver.get<{ n: number }>(
      'SELECT COUNT(*) AS n FROM notivora_notifications WHERE idempotency_key = ?',
      ['webhook-bounce-3'],
    )
    assert.equal(Number(stored?.n ?? 0), 1)
    assert.equal(await eventCount(databaseUrl), 1)
    assert.equal((await deliveryByNotification(databaseUrl, queued.notificationId))?.status, 'cancelled')
  } finally {
    await driver.close()
  }
})

test('a complaint suppresses the address with reason complaint', async () => {
  const { notifications, handler, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
    templates,
    clock: createClock(),
  })
  const sent = await notifications.send({
    idempotencyKey: 'webhook-complaint',
    to: { subjectId: 'user-1', email: 'b@example.com' },
    category: 'transactional',
    channels: ['email'],
    template: 'invoice-paid',
    data: { invoiceId: 'inv_1' },
  })
  const queued = await notifications.send({
    idempotencyKey: 'webhook-complaint-queued',
    to: { subjectId: 'user-1b', email: 'b@example.com' },
    category: 'security',
    channels: ['email'],
    template: 'invoice-paid',
    data: { invoiceId: 'inv_1b' },
    sendAt: '2026-01-02T00:00:00.000Z',
  })
  assert.equal(queued.deliveries[0]?.status, 'queued')
  const response = await handler(
    webhookRequest({
      id: 'msg_complaint',
      payload: { type: 'email.complained', data: { email_id: 're_1', to: ['b@example.com'] } },
    }),
  )
  assert.equal(response.status, 200)
  assert.equal((await deliveryByNotification(databaseUrl, sent.notificationId))?.status, 'bounced')
  assert.equal((await deliveryByNotification(databaseUrl, queued.notificationId))?.status, 'cancelled')
  const blocked = await notifications.send({
    idempotencyKey: 'webhook-complaint-2',
    to: { subjectId: 'user-2', email: 'b@example.com' },
    category: 'security',
    channels: ['email'],
    template: 'invoice-paid',
    data: { invoiceId: 'inv_2' },
  })
  assert.equal(blocked.status, 'suppressed')
  const driver = await openDriver(databaseUrl)
  try {
    const suppression = await driver.get<{ reason: string }>(
      'SELECT reason FROM notivora_suppressions WHERE address = ?',
      ['b@example.com'],
    )
    assert.equal(suppression?.reason, 'complaint')
  } finally {
    await driver.close()
  }
})

test('an unhandled event type returns 200 and does not change the delivery', async () => {
  const { notifications, handler, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
    templates,
    clock: createClock(),
  })
  const sent = await notifications.send({
    idempotencyKey: 'webhook-ignore',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    template: 'invoice-paid',
    data: { invoiceId: 'inv_1' },
  })
  const response = await handler(
    webhookRequest({
      id: 'msg_open',
      payload: { type: 'email.opened', data: { email_id: 're_1', to: ['a@example.com'] } },
    }),
  )
  assert.equal(response.status, 200)
  assert.equal((await deliveryByNotification(databaseUrl, sent.notificationId))?.status, 'sent')
})

test('a custom prefix mounts the Resend webhook path', async () => {
  const { notifications, handler, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
    templates,
    clock: createClock(),
    prefix: '/hooks',
  })
  const sent = await notifications.send({
    idempotencyKey: 'webhook-prefix',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    template: 'invoice-paid',
    data: { invoiceId: 'inv_1' },
  })
  const payload = { type: 'email.delivered', data: { email_id: 're_1', to: ['a@example.com'] } }
  const body = JSON.stringify(payload)
  const id = 'msg_prefix'
  const timestamp = unixSeconds(CLOCK_START)
  const response = await handler(
    new Request('http://notivora.local/hooks/webhooks/resend', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'svix-id': id,
        'svix-timestamp': timestamp,
        'svix-signature': signPayload(TEST_RESEND_WEBHOOK_SECRET, id, timestamp, body),
      },
      body,
    }),
  )
  assert.equal(response.status, 200)
  assert.equal((await deliveryByNotification(databaseUrl, sent.notificationId))?.status, 'delivered')
})

test('the webhook route is absent when resend is not selected', async () => {
  const { handler } = await createNotivoraForTests({ features: 'inbox', clock: createClock() })
  const response = await handler(
    webhookRequest({
      payload: { type: 'email.delivered', data: { email_id: 're_1' } },
    }),
  )
  assert.equal(response.status, 404)
})

test('a workspace that enables resend keeps the install webhook mounted', async () => {
  const previous = {
    config: process.env.NOTIVORA_CONFIG_SECRET,
    key: process.env.NOTIVORA_RESEND_API_KEY,
    from: process.env.NOTIVORA_EMAIL_FROM,
    webhook: process.env.NOTIVORA_RESEND_WEBHOOK_SECRET,
  }
  process.env.NOTIVORA_CONFIG_SECRET = 'notivora-config-secret-for-tests'
  process.env.NOTIVORA_RESEND_API_KEY = 're_tenant_resend_key'
  process.env.NOTIVORA_EMAIL_FROM = 'noreply@example.com'
  process.env.NOTIVORA_RESEND_WEBHOOK_SECRET = TEST_RESEND_WEBHOOK_SECRET
  try {
    const fake = createResendFakeFetch()
    const databaseUrl = sqliteMemoryUrl(`webhook-tenant-resend-${Date.now()}`)
    const client = createNotivora({
      databaseUrl,
      features: 'inbox',
      fetch: fake.fetch,
    })
    await client.migrate()
    await client.config.setFeatures({
      tenantId: 'acme',
      features: [...FEATURES],
      actorSubjectId: 'admin-1',
    })
    const sent = await client.send({
      idempotencyKey: 'webhook-tenant-resend',
      tenantId: 'acme',
      to: { subjectId: 'user-1', email: 'a@example.com' },
      category: 'transactional',
      channels: ['email'],
      inline: { title: 'Invoice inv_1', body: 'Paid inv_1' },
    })
    assert.equal(sent.status, 'sent')
    const handler = createNotivoraHandler({
      notifications: client,
      authenticate: async () => null,
    })
    const payload = { type: 'email.delivered', data: { email_id: 're_1', to: ['a@example.com'] } }
    const body = JSON.stringify(payload)
    const timestamp = String(Math.floor(Date.now() / 1000))
    const response = await handler(
      new Request('http://notivora.local/notivora/webhooks/resend', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'svix-id': 'msg_tenant_resend',
          'svix-timestamp': timestamp,
          'svix-signature': signPayload(TEST_RESEND_WEBHOOK_SECRET, 'msg_tenant_resend', timestamp, body),
        },
        body,
      }),
    )
    assert.equal(response.status, 200)
    assert.equal((await deliveryByNotification(databaseUrl, sent.notificationId))?.status, 'delivered')
  } finally {
    if (previous.config === undefined) delete process.env.NOTIVORA_CONFIG_SECRET
    else process.env.NOTIVORA_CONFIG_SECRET = previous.config
    if (previous.key === undefined) delete process.env.NOTIVORA_RESEND_API_KEY
    else process.env.NOTIVORA_RESEND_API_KEY = previous.key
    if (previous.from === undefined) delete process.env.NOTIVORA_EMAIL_FROM
    else process.env.NOTIVORA_EMAIL_FROM = previous.from
    if (previous.webhook === undefined) delete process.env.NOTIVORA_RESEND_WEBHOOK_SECRET
    else process.env.NOTIVORA_RESEND_WEBHOOK_SECRET = previous.webhook
  }
})

test('an install webhook secret validates the install path and config.get never returns it', async () => {
  const previous = {
    config: process.env.NOTIVORA_CONFIG_SECRET,
    key: process.env.NOTIVORA_RESEND_API_KEY,
    from: process.env.NOTIVORA_EMAIL_FROM,
    webhook: process.env.NOTIVORA_RESEND_WEBHOOK_SECRET,
  }
  process.env.NOTIVORA_CONFIG_SECRET = 'notivora-config-secret-for-tests'
  delete process.env.NOTIVORA_RESEND_API_KEY
  delete process.env.NOTIVORA_EMAIL_FROM
  delete process.env.NOTIVORA_RESEND_WEBHOOK_SECRET
  const installSecret = 'whsec_install_webhook_secret_do_not_leak'
  const workspaceSecret = 'whsec_workspace_webhook_secret_do_not_leak'
  try {
    const fake = createResendFakeFetch()
    const databaseUrl = sqliteMemoryUrl(`webhook-install-${Date.now()}`)
    const client = createNotivora({
      databaseUrl,
      features: [...FEATURES],
      templates,
      fetch: fake.fetch,
    })
    await client.migrate()
    await client.config.setSecret({
      provider: 'resend',
      values: {
        NOTIVORA_RESEND_API_KEY: 're_install_key',
        NOTIVORA_EMAIL_FROM: 'noreply@example.com',
        NOTIVORA_RESEND_WEBHOOK_SECRET: installSecret,
      },
      actorSubjectId: 'admin-1',
    })
    await client.config.setSecret({
      tenantId: 'acme',
      provider: 'resend',
      values: { NOTIVORA_RESEND_WEBHOOK_SECRET: workspaceSecret },
      actorSubjectId: 'admin-1',
    })
    const listed = await client.config.get()
    assert.equal(JSON.stringify(listed).includes(installSecret), false)
    assert.equal(JSON.stringify(listed).includes(workspaceSecret), false)

    const sent = await client.send({
      idempotencyKey: 'webhook-install-secret',
      to: { subjectId: 'user-1', email: 'a@example.com' },
      category: 'transactional',
      channels: ['email'],
      template: 'invoice-paid',
      data: { invoiceId: 'inv_1' },
    })
    const handler = createNotivoraHandler({
      notifications: client,
      authenticate: async () => null,
    })
    const payload = { type: 'email.delivered', data: { email_id: 're_1', to: ['a@example.com'] } }
    const body = JSON.stringify(payload)
    const timestamp = String(Math.floor(Date.now() / 1000))
    const workspaceSigned = await handler(
      new Request('http://notivora.local/notivora/webhooks/resend', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'svix-id': 'msg_workspace',
          'svix-timestamp': timestamp,
          'svix-signature': signPayload(workspaceSecret, 'msg_workspace', timestamp, body),
        },
        body,
      }),
    )
    assert.equal(workspaceSigned.status, 401)
    assert.equal(await eventCount(databaseUrl), 0)

    const installSigned = await handler(
      new Request('http://notivora.local/notivora/webhooks/resend', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'svix-id': 'msg_install',
          'svix-timestamp': timestamp,
          'svix-signature': signPayload(installSecret, 'msg_install', timestamp, body),
        },
        body,
      }),
    )
    assert.equal(installSigned.status, 200)
    assert.equal((await deliveryByNotification(databaseUrl, sent.notificationId))?.status, 'delivered')
  } finally {
    if (previous.config === undefined) delete process.env.NOTIVORA_CONFIG_SECRET
    else process.env.NOTIVORA_CONFIG_SECRET = previous.config
    if (previous.key === undefined) delete process.env.NOTIVORA_RESEND_API_KEY
    else process.env.NOTIVORA_RESEND_API_KEY = previous.key
    if (previous.from === undefined) delete process.env.NOTIVORA_EMAIL_FROM
    else process.env.NOTIVORA_EMAIL_FROM = previous.from
    if (previous.webhook === undefined) delete process.env.NOTIVORA_RESEND_WEBHOOK_SECRET
    else process.env.NOTIVORA_RESEND_WEBHOOK_SECRET = previous.webhook
  }
})

test('a missing webhook secret returns 401 and writes nothing', async () => {
  const previous = {
    key: process.env.NOTIVORA_RESEND_API_KEY,
    from: process.env.NOTIVORA_EMAIL_FROM,
    webhook: process.env.NOTIVORA_RESEND_WEBHOOK_SECRET,
  }
  process.env.NOTIVORA_RESEND_API_KEY = 're_missing_webhook'
  process.env.NOTIVORA_EMAIL_FROM = 'noreply@example.com'
  delete process.env.NOTIVORA_RESEND_WEBHOOK_SECRET
  try {
    const fake = createResendFakeFetch()
    const databaseUrl = sqliteMemoryUrl(`webhook-missing-${Date.now()}`)
    const client = createNotivora({
      databaseUrl,
      features: [...FEATURES],
      templates,
      fetch: fake.fetch,
    })
    await client.migrate()
    await client.send({
      idempotencyKey: 'webhook-missing-secret',
      to: { subjectId: 'user-1', email: 'a@example.com' },
      category: 'transactional',
      channels: ['email'],
      template: 'invoice-paid',
      data: { invoiceId: 'inv_1' },
    })
    const handler = createNotivoraHandler({
      notifications: client,
      authenticate: async () => null,
    })
    const payload = { type: 'email.delivered', data: { email_id: 're_1', to: ['a@example.com'] } }
    const body = JSON.stringify(payload)
    const timestamp = String(Math.floor(Date.now() / 1000))
    const response = await handler(
      new Request('http://notivora.local/notivora/webhooks/resend', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'svix-id': 'msg_missing',
          'svix-timestamp': timestamp,
          'svix-signature': signPayload(TEST_RESEND_WEBHOOK_SECRET, 'msg_missing', timestamp, body),
        },
        body,
      }),
    )
    assert.equal(response.status, 401)
    assert.equal(await eventCount(databaseUrl), 0)
  } finally {
    if (previous.key === undefined) delete process.env.NOTIVORA_RESEND_API_KEY
    else process.env.NOTIVORA_RESEND_API_KEY = previous.key
    if (previous.from === undefined) delete process.env.NOTIVORA_EMAIL_FROM
    else process.env.NOTIVORA_EMAIL_FROM = previous.from
    if (previous.webhook === undefined) delete process.env.NOTIVORA_RESEND_WEBHOOK_SECRET
    else process.env.NOTIVORA_RESEND_WEBHOOK_SECRET = previous.webhook
  }
})

test('doctor JSON does not print the webhook secret', async () => {
  const previous = {
    key: process.env.NOTIVORA_RESEND_API_KEY,
    from: process.env.NOTIVORA_EMAIL_FROM,
    webhook: process.env.NOTIVORA_RESEND_WEBHOOK_SECRET,
  }
  process.env.NOTIVORA_RESEND_API_KEY = 're_live_doctor_key'
  process.env.NOTIVORA_EMAIL_FROM = 'noreply@example.com'
  process.env.NOTIVORA_RESEND_WEBHOOK_SECRET = PLANTED
  try {
    const client = createNotivora({
      databaseUrl: sqliteMemoryUrl(`doctor-webhook-${Date.now()}`),
      features: [...FEATURES],
    })
    await client.migrate()
    const report = await client.doctor()
    const json = JSON.stringify(report)
    assert.equal(json.includes(PLANTED), false)
    assert.equal(report.ok, true)
    const missing = createNotivora({
      databaseUrl: sqliteMemoryUrl(`doctor-webhook-missing-${Date.now()}`),
      features: [...FEATURES],
    })
    await missing.migrate()
    delete process.env.NOTIVORA_RESEND_WEBHOOK_SECRET
    const missingReport = await missing.doctor()
    assert.equal(missingReport.ok, false)
    assert.equal(JSON.stringify(missingReport).includes(PLANTED), false)
  } finally {
    if (previous.key === undefined) delete process.env.NOTIVORA_RESEND_API_KEY
    else process.env.NOTIVORA_RESEND_API_KEY = previous.key
    if (previous.from === undefined) delete process.env.NOTIVORA_EMAIL_FROM
    else process.env.NOTIVORA_EMAIL_FROM = previous.from
    if (previous.webhook === undefined) delete process.env.NOTIVORA_RESEND_WEBHOOK_SECRET
    else process.env.NOTIVORA_RESEND_WEBHOOK_SECRET = previous.webhook
  }
})
