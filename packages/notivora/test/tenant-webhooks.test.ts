import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createNotivoraHandler } from '../dist/http/index.js'
import { createNotivoraWithOptions } from '../dist/server/create.js'
import { featureListReport } from '../dist/features/list.js'
import { createNotivoraForTests, createResendFakeFetch, TEST_RESEND_WEBHOOK_SECRET } from '../dist/testing/index.js'
import { signTwilioRequest } from '../dist/channels/twilio-signature.js'
import { openDriver, sqliteMemoryUrl } from '../dist/storage/driver.js'
import type { FetchLike } from '../dist/channels/resend.js'
import type { SesSendClient } from '../dist/channels/ses.js'

const FEATURES = ['in-app', 'resend'] as const
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

function signPayload(secret: string, id: string, timestamp: string, payload: string): string {
  const raw = secret.startsWith('whsec_') ? secret.slice('whsec_'.length) : secret
  const digest = createHmac('sha256', Buffer.from(raw, 'base64')).update(`${id}.${timestamp}.${payload}`).digest('base64')
  return `v1,${digest}`
}

function sequentialResendFetch(): FetchLike {
  let next = 1
  const fake = createResendFakeFetch()
  return async (url, init) => {
    if (url === 'https://api.resend.com/emails') {
      await fake.fetch(url, init)
      const id = `re_${next}`
      next += 1
      return new Response(JSON.stringify({ id }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    return fake.fetch(url, init)
  }
}

function webhookRequest(options: {
  path: string
  payload: unknown
  secret: string
  id: string
}): Request {
  const payload = JSON.stringify(options.payload)
  const timestamp = String(Math.floor(Date.now() / 1000))
  return new Request(`http://notivora.local${options.path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'svix-id': options.id,
      'svix-timestamp': timestamp,
      'svix-signature': signPayload(options.secret, options.id, timestamp, payload),
    },
    body: payload,
  })
}

async function withConfigSecret<T>(run: () => Promise<T>): Promise<T> {
  const previous = process.env.NOTIVORA_CONFIG_SECRET
  process.env.NOTIVORA_CONFIG_SECRET = 'notivora-config-secret-for-tests'
  try {
    return await run()
  } finally {
    if (previous === undefined) delete process.env.NOTIVORA_CONFIG_SECRET
    else process.env.NOTIVORA_CONFIG_SECRET = previous
  }
}

async function deliveryStatus(databaseUrl: string, notificationId: string): Promise<string | undefined> {
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ status: string }>(
      'SELECT status FROM notivora_deliveries WHERE notification_id = ? AND channel = ?',
      [notificationId, 'email'],
    )
    return row?.status
  } finally {
    await driver.close()
  }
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

test('a workspace Resend secret updates the delivery on the workspace path', async () => {
  await withConfigSecret(async () => {
    const installSecret = `whsec_${Buffer.from('install-webhook-secret-one').toString('base64')}`
    const workspaceSecret = `whsec_${Buffer.from('workspace-webhook-secret-a').toString('base64')}`
    const databaseUrl = sqliteMemoryUrl(`tenant-webhook-ok-${Date.now()}`)
    const client = createNotivoraWithOptions({
      databaseUrl,
      features: [...FEATURES],
      fetch: sequentialResendFetch(),
      publicBaseUrl: 'http://notivora.local',
      resendIncludeEnv: false,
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
      values: {
        NOTIVORA_RESEND_API_KEY: 're_acme_key',
        NOTIVORA_EMAIL_FROM: 'acme@example.com',
        NOTIVORA_RESEND_WEBHOOK_SECRET: workspaceSecret,
      },
      actorSubjectId: 'admin-1',
    })
    const sent = await client.send({
      idempotencyKey: 'tenant-webhook-ok',
      tenantId: 'acme',
      to: { subjectId: 'user-1', email: 'a@example.com' },
      category: 'transactional',
      channels: ['email'],
      inline: { title: 'Hello', body: 'World' },
    })
    const handler = createNotivoraHandler({ notifications: client, authenticate: async () => null })
    const response = await handler(
      webhookRequest({
        path: '/notivora/webhooks/resend/acme',
        payload: { type: 'email.delivered', data: { email_id: 're_1', to: ['a@example.com'] } },
        secret: workspaceSecret,
        id: 'msg_workspace_ok',
      }),
    )
    assert.equal(response.status, 200)
    assert.equal(await deliveryStatus(databaseUrl, sent.notificationId), 'delivered')
  })
})

test('the install secret on a workspace path returns 401 and writes nothing', async () => {
  await withConfigSecret(async () => {
    const installSecret = `whsec_${Buffer.from('install-webhook-secret-two').toString('base64')}`
    const workspaceSecret = `whsec_${Buffer.from('workspace-webhook-secret-b').toString('base64')}`
    const databaseUrl = sqliteMemoryUrl(`tenant-webhook-install-${Date.now()}`)
    const client = createNotivoraWithOptions({
      databaseUrl,
      features: [...FEATURES],
      fetch: sequentialResendFetch(),
      resendIncludeEnv: false,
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
      values: {
        NOTIVORA_RESEND_API_KEY: 're_acme_key',
        NOTIVORA_EMAIL_FROM: 'acme@example.com',
        NOTIVORA_RESEND_WEBHOOK_SECRET: workspaceSecret,
      },
      actorSubjectId: 'admin-1',
    })
    const sent = await client.send({
      idempotencyKey: 'tenant-webhook-install',
      tenantId: 'acme',
      to: { subjectId: 'user-1', email: 'a@example.com' },
      category: 'transactional',
      channels: ['email'],
      inline: { title: 'Hello', body: 'World' },
    })
    const handler = createNotivoraHandler({ notifications: client, authenticate: async () => null })
    const response = await handler(
      webhookRequest({
        path: '/notivora/webhooks/resend/acme',
        payload: { type: 'email.delivered', data: { email_id: 're_1', to: ['a@example.com'] } },
        secret: installSecret,
        id: 'msg_install_on_workspace',
      }),
    )
    assert.equal(response.status, 401)
    assert.equal(((await response.json()) as { code: string }).code, 'INBOUND_SIGNATURE_INVALID')
    assert.equal(await eventCount(databaseUrl), 0)
    assert.equal(await deliveryStatus(databaseUrl, sent.notificationId), 'sent')
  })
})

test('two workspaces with different secrets each accept only their own signature', async () => {
  await withConfigSecret(async () => {
    const secretA = `whsec_${Buffer.from('workspace-webhook-secret-aa').toString('base64')}`
    const secretB = `whsec_${Buffer.from('workspace-webhook-secret-bb').toString('base64')}`
    const databaseUrl = sqliteMemoryUrl(`tenant-webhook-two-${Date.now()}`)
    const client = createNotivoraWithOptions({
      databaseUrl,
      features: [...FEATURES],
      fetch: sequentialResendFetch(),
      resendIncludeEnv: false,
    })
    await client.migrate()
    await client.config.setSecret({
      tenantId: 'ten_a',
      provider: 'resend',
      values: {
        NOTIVORA_RESEND_API_KEY: 're_a_key',
        NOTIVORA_EMAIL_FROM: 'a@example.com',
        NOTIVORA_RESEND_WEBHOOK_SECRET: secretA,
      },
      actorSubjectId: 'admin-1',
    })
    await client.config.setSecret({
      tenantId: 'ten_b',
      provider: 'resend',
      values: {
        NOTIVORA_RESEND_API_KEY: 're_b_key',
        NOTIVORA_EMAIL_FROM: 'b@example.com',
        NOTIVORA_RESEND_WEBHOOK_SECRET: secretB,
      },
      actorSubjectId: 'admin-1',
    })
    const sentA = await client.send({
      idempotencyKey: 'tenant-webhook-a',
      tenantId: 'ten_a',
      to: { subjectId: 'user-a', email: 'a@example.com' },
      category: 'transactional',
      channels: ['email'],
      inline: { title: 'Hello', body: 'World' },
    })
    const sentB = await client.send({
      idempotencyKey: 'tenant-webhook-b',
      tenantId: 'ten_b',
      to: { subjectId: 'user-b', email: 'b@example.com' },
      category: 'transactional',
      channels: ['email'],
      inline: { title: 'Hello', body: 'World' },
    })
    const handler = createNotivoraHandler({ notifications: client, authenticate: async () => null })
    const wrong = await handler(
      webhookRequest({
        path: '/notivora/webhooks/resend/ten_a',
        payload: { type: 'email.delivered', data: { email_id: 're_1', to: ['a@example.com'] } },
        secret: secretB,
        id: 'msg_wrong_workspace',
      }),
    )
    assert.equal(wrong.status, 401)
    assert.equal(await eventCount(databaseUrl), 0)
    const rightA = await handler(
      webhookRequest({
        path: '/notivora/webhooks/resend/ten_a',
        payload: { type: 'email.delivered', data: { email_id: 're_1', to: ['a@example.com'] } },
        secret: secretA,
        id: 'msg_right_a',
      }),
    )
    assert.equal(rightA.status, 200)
    assert.equal(await deliveryStatus(databaseUrl, sentA.notificationId), 'delivered')
    assert.equal(await deliveryStatus(databaseUrl, sentB.notificationId), 'sent')
    const rightB = await handler(
      webhookRequest({
        path: '/notivora/webhooks/resend/ten_b',
        payload: { type: 'email.delivered', data: { email_id: 're_2', to: ['b@example.com'] } },
        secret: secretB,
        id: 'msg_right_b',
      }),
    )
    assert.equal(rightB.status, 200)
    assert.equal(await deliveryStatus(databaseUrl, sentB.notificationId), 'delivered')
  })
})

test('config.get lists the workspace webhook URL and does not contain the secret', async () => {
  await withConfigSecret(async () => {
    const workspaceSecret = `whsec_${Buffer.from('workspace-webhook-secret-cfg').toString('base64')}`
    const client = createNotivoraWithOptions({
      databaseUrl: sqliteMemoryUrl(`tenant-webhook-config-${Date.now()}`),
      features: [...FEATURES],
      fetch: sequentialResendFetch(),
      publicBaseUrl: 'http://notivora.local',
      resendIncludeEnv: false,
    })
    await client.migrate()
    await client.config.setSecret({
      tenantId: 'acme',
      provider: 'resend',
      values: {
        NOTIVORA_RESEND_API_KEY: 're_acme_key',
        NOTIVORA_EMAIL_FROM: 'acme@example.com',
        NOTIVORA_RESEND_WEBHOOK_SECRET: workspaceSecret,
      },
      actorSubjectId: 'admin-1',
    })
    const listed = await client.config.get({ tenantId: 'acme' })
    assert.equal(listed.webhookUrls?.resend, 'http://notivora.local/notivora/webhooks/resend/acme')
    assert.equal(JSON.stringify(listed).includes(workspaceSecret), false)
    const install = await client.config.get()
    assert.equal(install.webhookUrls, undefined)
  })
})

test('the install path still accepts the install secret', async () => {
  await withConfigSecret(async () => {
    const installSecret = `whsec_${Buffer.from('install-webhook-secret-keep').toString('base64')}`
    const databaseUrl = sqliteMemoryUrl(`tenant-webhook-install-keep-${Date.now()}`)
    const client = createNotivoraWithOptions({
      databaseUrl,
      features: [...FEATURES],
      fetch: sequentialResendFetch(),
      resendIncludeEnv: false,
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
    const sent = await client.send({
      idempotencyKey: 'tenant-webhook-install-keep',
      to: { subjectId: 'user-1', email: 'a@example.com' },
      category: 'transactional',
      channels: ['email'],
      inline: { title: 'Hello', body: 'World' },
    })
    const handler = createNotivoraHandler({ notifications: client, authenticate: async () => null })
    const response = await handler(
      webhookRequest({
        path: '/notivora/webhooks/resend',
        payload: { type: 'email.delivered', data: { email_id: 're_1', to: ['a@example.com'] } },
        secret: installSecret,
        id: 'msg_install_keep',
      }),
    )
    assert.equal(response.status, 200)
    assert.equal(await deliveryStatus(databaseUrl, sent.notificationId), 'delivered')
  })
})

test('a workspace event does not change another workspace delivery', async () => {
  await withConfigSecret(async () => {
    const secretA = `whsec_${Buffer.from('workspace-webhook-secret-xa').toString('base64')}`
    const secretB = `whsec_${Buffer.from('workspace-webhook-secret-xb').toString('base64')}`
    const databaseUrl = sqliteMemoryUrl(`tenant-webhook-cross-${Date.now()}`)
    const client = createNotivoraWithOptions({
      databaseUrl,
      features: [...FEATURES],
      fetch: sequentialResendFetch(),
      resendIncludeEnv: false,
    })
    await client.migrate()
    await client.config.setSecret({
      tenantId: 'ten_a',
      provider: 'resend',
      values: {
        NOTIVORA_RESEND_API_KEY: 're_a_key',
        NOTIVORA_EMAIL_FROM: 'a@example.com',
        NOTIVORA_RESEND_WEBHOOK_SECRET: secretA,
      },
      actorSubjectId: 'admin-1',
    })
    await client.config.setSecret({
      tenantId: 'ten_b',
      provider: 'resend',
      values: {
        NOTIVORA_RESEND_API_KEY: 're_b_key',
        NOTIVORA_EMAIL_FROM: 'b@example.com',
        NOTIVORA_RESEND_WEBHOOK_SECRET: secretB,
      },
      actorSubjectId: 'admin-1',
    })
    const sentA = await client.send({
      idempotencyKey: 'tenant-webhook-cross-a',
      tenantId: 'ten_a',
      to: { subjectId: 'user-a', email: 'a@example.com' },
      category: 'transactional',
      channels: ['email'],
      inline: { title: 'Hello', body: 'World' },
    })
    const handler = createNotivoraHandler({ notifications: client, authenticate: async () => null })
    const response = await handler(
      webhookRequest({
        path: '/notivora/webhooks/resend/ten_b',
        payload: { type: 'email.delivered', data: { email_id: 're_1', to: ['a@example.com'] } },
        secret: secretB,
        id: 'msg_cross_workspace',
      }),
    )
    assert.equal(response.status, 200)
    assert.equal(await deliveryStatus(databaseUrl, sentA.notificationId), 'sent')
    assert.equal(await eventCount(databaseUrl), 1)
  })
})

test('a missing workspace secret returns 401 and writes nothing', async () => {
  await withConfigSecret(async () => {
    const installSecret = `whsec_${Buffer.from('install-webhook-secret-missing').toString('base64')}`
    const databaseUrl = sqliteMemoryUrl(`tenant-webhook-missing-${Date.now()}`)
    const client = createNotivoraWithOptions({
      databaseUrl,
      features: [...FEATURES],
      fetch: sequentialResendFetch(),
      resendIncludeEnv: false,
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
    const sent = await client.send({
      idempotencyKey: 'tenant-webhook-missing',
      tenantId: 'acme',
      to: { subjectId: 'user-1', email: 'a@example.com' },
      category: 'transactional',
      channels: ['email'],
      inline: { title: 'Hello', body: 'World' },
    })
    const handler = createNotivoraHandler({ notifications: client, authenticate: async () => null })
    const response = await handler(
      webhookRequest({
        path: '/notivora/webhooks/resend/acme',
        payload: { type: 'email.delivered', data: { email_id: 're_1', to: ['a@example.com'] } },
        secret: installSecret,
        id: 'msg_missing_workspace_secret',
      }),
    )
    assert.equal(response.status, 401)
    assert.equal(((await response.json()) as { code: string }).code, 'INBOUND_SIGNATURE_INVALID')
    assert.equal(await eventCount(databaseUrl), 0)
    assert.equal(await deliveryStatus(databaseUrl, sent.notificationId), 'sent')
  })
})

test('the environment secret does not validate a workspace path', async () => {
  await withConfigSecret(async () => {
    const envSecret = `whsec_${Buffer.from('env-webhook-secret-workspace').toString('base64')}`
    const previous = process.env.NOTIVORA_RESEND_WEBHOOK_SECRET
    process.env.NOTIVORA_RESEND_WEBHOOK_SECRET = envSecret
    const databaseUrl = sqliteMemoryUrl(`tenant-webhook-env-${Date.now()}`)
    try {
      const client = createNotivoraWithOptions({
        databaseUrl,
        features: [...FEATURES],
        fetch: sequentialResendFetch(),
      })
      await client.migrate()
      await client.config.setSecret({
        provider: 'resend',
        values: {
          NOTIVORA_RESEND_API_KEY: 're_install_key',
          NOTIVORA_EMAIL_FROM: 'noreply@example.com',
        },
        actorSubjectId: 'admin-1',
      })
      const sent = await client.send({
        idempotencyKey: 'tenant-webhook-env',
        tenantId: 'acme',
        to: { subjectId: 'user-1', email: 'a@example.com' },
        category: 'transactional',
        channels: ['email'],
        inline: { title: 'Hello', body: 'World' },
      })
      const handler = createNotivoraHandler({ notifications: client, authenticate: async () => null })
      const denied = await handler(
        webhookRequest({
          path: '/notivora/webhooks/resend/acme',
          payload: { type: 'email.delivered', data: { email_id: 're_1', to: ['a@example.com'] } },
          secret: envSecret,
          id: 'msg_env_on_workspace',
        }),
      )
      assert.equal(denied.status, 401)
      assert.equal(await eventCount(databaseUrl), 0)
      assert.equal(await deliveryStatus(databaseUrl, sent.notificationId), 'sent')
      const accepted = await handler(
        webhookRequest({
          path: '/notivora/webhooks/resend',
          payload: { type: 'email.delivered', data: { email_id: 're_1', to: ['a@example.com'] } },
          secret: envSecret,
          id: 'msg_env_on_install',
        }),
      )
      assert.equal(accepted.status, 200)
      assert.equal(await deliveryStatus(databaseUrl, sent.notificationId), 'delivered')
    } finally {
      if (previous === undefined) delete process.env.NOTIVORA_RESEND_WEBHOOK_SECRET
      else process.env.NOTIVORA_RESEND_WEBHOOK_SECRET = previous
    }
  })
})

test('the test helper fallback does not validate a workspace path', async () => {
  const { notifications, handler, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const sent = await notifications.send({
    idempotencyKey: 'tenant-webhook-helper',
    tenantId: 'acme',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    inline: { title: 'Hello', body: 'World' },
  })
  const payload = JSON.stringify({ type: 'email.delivered', data: { email_id: 're_1', to: ['a@example.com'] } })
  const timestamp = String(Math.floor(Date.now() / 1000))
  const response = await handler(
    new Request('http://notivora.local/notivora/webhooks/resend/acme', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'svix-id': 'msg_helper_workspace',
        'svix-timestamp': timestamp,
        'svix-signature': signPayload(TEST_RESEND_WEBHOOK_SECRET, 'msg_helper_workspace', timestamp, payload),
      },
      body: payload,
    }),
  )
  assert.equal(response.status, 401)
  assert.equal(await eventCount(databaseUrl), 0)
  assert.equal(await deliveryStatus(databaseUrl, sent.notificationId), 'sent')
})

test('a workspace bounce does not cancel another workspace queued sibling', async () => {
  await withConfigSecret(async () => {
    const secretA = `whsec_${Buffer.from('workspace-webhook-secret-ba').toString('base64')}`
    const secretB = `whsec_${Buffer.from('workspace-webhook-secret-bb2').toString('base64')}`
    const databaseUrl = sqliteMemoryUrl(`tenant-webhook-bounce-${Date.now()}`)
    const client = createNotivoraWithOptions({
      databaseUrl,
      features: [...FEATURES],
      fetch: sequentialResendFetch(),
      resendIncludeEnv: false,
    })
    await client.migrate()
    await client.config.setSecret({
      tenantId: 'ten_a',
      provider: 'resend',
      values: {
        NOTIVORA_RESEND_API_KEY: 're_a_key',
        NOTIVORA_EMAIL_FROM: 'a@example.com',
        NOTIVORA_RESEND_WEBHOOK_SECRET: secretA,
      },
      actorSubjectId: 'admin-1',
    })
    await client.config.setSecret({
      tenantId: 'ten_b',
      provider: 'resend',
      values: {
        NOTIVORA_RESEND_API_KEY: 're_b_key',
        NOTIVORA_EMAIL_FROM: 'b@example.com',
        NOTIVORA_RESEND_WEBHOOK_SECRET: secretB,
      },
      actorSubjectId: 'admin-1',
    })
    const sentA = await client.send({
      idempotencyKey: 'tenant-webhook-bounce-a',
      tenantId: 'ten_a',
      to: { subjectId: 'user-a', email: 'shared@example.com' },
      category: 'transactional',
      channels: ['email'],
      inline: { title: 'Hello', body: 'World' },
    })
    const queuedA = await client.send({
      idempotencyKey: 'tenant-webhook-bounce-a-queued',
      tenantId: 'ten_a',
      to: { subjectId: 'user-a2', email: 'shared@example.com' },
      category: 'transactional',
      channels: ['email'],
      inline: { title: 'Hello', body: 'World' },
      sendAt: '2099-01-01T00:00:00.000Z',
    })
    const queuedB = await client.send({
      idempotencyKey: 'tenant-webhook-bounce-b-queued',
      tenantId: 'ten_b',
      to: { subjectId: 'user-b', email: 'shared@example.com' },
      category: 'transactional',
      channels: ['email'],
      inline: { title: 'Hello', body: 'World' },
      sendAt: '2099-01-01T00:00:00.000Z',
    })
    const handler = createNotivoraHandler({ notifications: client, authenticate: async () => null })
    const response = await handler(
      webhookRequest({
        path: '/notivora/webhooks/resend/ten_a',
        payload: { type: 'email.bounced', data: { email_id: 're_1', to: ['shared@example.com'] } },
        secret: secretA,
        id: 'msg_workspace_bounce',
      }),
    )
    assert.equal(response.status, 200)
    assert.equal(await deliveryStatus(databaseUrl, sentA.notificationId), 'bounced')
    assert.equal(await deliveryStatus(databaseUrl, queuedA.notificationId), 'cancelled')
    assert.equal(await deliveryStatus(databaseUrl, queuedB.notificationId), 'queued')
  })
})

test('a workspace inbound reply does not attach another workspace window', async () => {
  await withConfigSecret(async () => {
    const secretA = `whsec_${Buffer.from('workspace-webhook-secret-ra').toString('base64')}`
    const secretB = `whsec_${Buffer.from('workspace-webhook-secret-rb').toString('base64')}`
    const databaseUrl = sqliteMemoryUrl(`tenant-webhook-reply-${Date.now()}`)
    const client = createNotivoraWithOptions({
      databaseUrl,
      features: ['in-app', 'resend', 'replies'],
      fetch: sequentialResendFetch(),
      resendIncludeEnv: false,
    })
    await client.migrate()
    await client.config.setSecret({
      tenantId: 'ten_a',
      provider: 'resend',
      values: {
        NOTIVORA_RESEND_API_KEY: 're_a_key',
        NOTIVORA_EMAIL_FROM: 'a@example.com',
        NOTIVORA_RESEND_WEBHOOK_SECRET: secretA,
        NOTIVORA_REPLY_DOMAIN: 'reply-a.example.com',
      },
      actorSubjectId: 'admin-1',
    })
    await client.config.setSecret({
      tenantId: 'ten_b',
      provider: 'resend',
      values: {
        NOTIVORA_RESEND_API_KEY: 're_b_key',
        NOTIVORA_EMAIL_FROM: 'b@example.com',
        NOTIVORA_RESEND_WEBHOOK_SECRET: secretB,
        NOTIVORA_REPLY_DOMAIN: 'reply-b.example.com',
      },
      actorSubjectId: 'admin-1',
    })
    const sentA = await client.send({
      idempotencyKey: 'tenant-webhook-reply-a',
      tenantId: 'ten_a',
      to: { subjectId: 'user-a', email: 'a@example.com' },
      category: 'transactional',
      channels: ['email'],
      inline: { title: 'Confirm', body: 'Can you confirm?' },
      expectsReply: true,
    })
    const handler = createNotivoraHandler({ notifications: client, authenticate: async () => null })
    const response = await handler(
      webhookRequest({
        path: '/notivora/webhooks/resend/ten_b',
        payload: {
          type: 'email.received',
          data: {
            email_id: 'in_cross',
            from: 'a@example.com',
            to: ['inbox@reply-b.example.com'],
            text: 'Yes.',
            headers: { 'In-Reply-To': '<re_1>' },
          },
        },
        secret: secretB,
        id: 'msg_cross_reply',
      }),
    )
    assert.equal(response.status, 200)
    const driver = await openDriver(databaseUrl)
    try {
      const window = await driver.get<{ status: string }>(
        'SELECT status FROM notivora_reply_windows WHERE notification_id = ?',
        [sentA.notificationId],
      )
      const inbound = await driver.get<{ notification_id: string | null; correlation: string }>(
        'SELECT notification_id, correlation FROM notivora_inbound_messages',
      )
      assert.equal(window?.status, 'open')
      assert.equal(inbound?.notification_id === sentA.notificationId, false)
    } finally {
      await driver.close()
    }
  })
})

test('SES, Twilio, and Telegram workspace paths accept only that workspace secret', async () => {
  await withConfigSecret(async () => {
    const sesClient: SesSendClient = {
      async send() {
        return { MessageId: 'ses-message-1' }
      },
    }
    const sesUrl = sqliteMemoryUrl(`tenant-webhook-ses-${Date.now()}`)
    const ses = createNotivoraWithOptions({
      databaseUrl: sesUrl,
      features: ['in-app', 'ses'],
      sesClient,
      snsVerifier: () => true,
      sesIncludeEnv: false,
    })
    await ses.migrate()
    await ses.config.setSecret({
      provider: 'ses',
      values: {
        NOTIVORA_SES_REGION: 'eu-west-1',
        NOTIVORA_SES_ACCESS_KEY_ID: 'ses_install_key',
        NOTIVORA_SES_SECRET_ACCESS_KEY: 'ses_install_secret',
        NOTIVORA_EMAIL_FROM: 'noreply@example.com',
      },
      actorSubjectId: 'admin-1',
    })
    const sesHandler = createNotivoraHandler({ notifications: ses, authenticate: async () => null })
    const sesMissing = await sesHandler(
      new Request('http://notivora.local/notivora/webhooks/ses/acme', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: readFileSync(path.join(root, 'packages/notivora/test/fixtures/ses/delivery.json'), 'utf8'),
      }),
    )
    assert.equal(sesMissing.status, 401)
    assert.equal(await eventCount(sesUrl), 0)
    await ses.config.setSecret({
      tenantId: 'acme',
      provider: 'ses',
      values: {
        NOTIVORA_SES_REGION: 'eu-west-1',
        NOTIVORA_SES_ACCESS_KEY_ID: 'ses_acme_key',
        NOTIVORA_SES_SECRET_ACCESS_KEY: 'ses_acme_secret',
        NOTIVORA_EMAIL_FROM: 'acme@example.com',
      },
      actorSubjectId: 'admin-1',
    })
    const sesSent = await ses.send({
      idempotencyKey: 'tenant-webhook-ses',
      tenantId: 'acme',
      to: { subjectId: 'user-1', email: 'a@example.com' },
      category: 'transactional',
      channels: ['email'],
      inline: { title: 'Hello', body: 'World' },
    })
    const sesOk = await sesHandler(
      new Request('http://notivora.local/notivora/webhooks/ses/acme', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: readFileSync(path.join(root, 'packages/notivora/test/fixtures/ses/delivery.json'), 'utf8'),
      }),
    )
    assert.equal(sesOk.status, 200)
    assert.equal(await deliveryStatus(sesUrl, sesSent.notificationId), 'delivered')

    const installToken = 'twilio-install-token-workspace'
    const workspaceToken = 'twilio-workspace-token-acme'
    const twilioUrl = sqliteMemoryUrl(`tenant-webhook-twilio-${Date.now()}`)
    const twilio = createNotivoraWithOptions({
      databaseUrl: twilioUrl,
      features: ['in-app', 'twilio-sms'],
      fetch: async () =>
        new Response(JSON.stringify({ sid: 'SM_1' }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        }),
      twilioIncludeEnv: false,
    })
    await twilio.migrate()
    await twilio.config.setSecret({
      provider: 'twilio-sms',
      values: {
        NOTIVORA_TWILIO_ACCOUNT_SID: 'ACinstall',
        NOTIVORA_TWILIO_AUTH_TOKEN: installToken,
        NOTIVORA_TWILIO_SMS_FROM: '+15555550100',
      },
      actorSubjectId: 'admin-1',
    })
    await twilio.config.setSecret({
      tenantId: 'acme',
      provider: 'twilio-sms',
      values: {
        NOTIVORA_TWILIO_ACCOUNT_SID: 'ACacme',
        NOTIVORA_TWILIO_AUTH_TOKEN: workspaceToken,
        NOTIVORA_TWILIO_SMS_FROM: '+15555550101',
      },
      actorSubjectId: 'admin-1',
    })
    const twilioSent = await twilio.send({
      idempotencyKey: 'tenant-webhook-twilio',
      tenantId: 'acme',
      to: { subjectId: 'user-1', phone: '+15555550199' },
      category: 'transactional',
      channels: ['sms'],
      inline: { body: 'Hello' },
    })
    const twilioHandler = createNotivoraHandler({ notifications: twilio, authenticate: async () => null })
    const twilioPath = 'http://notivora.local/notivora/webhooks/twilio/acme'
    const twilioFields = { MessageSid: 'SM_status', MessageStatus: 'delivered', From: '+15555550101', To: '+15555550199' }
    const twilioBody = new URLSearchParams(twilioFields).toString()
    const twilioDenied = await twilioHandler(
      new Request(twilioPath, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'x-twilio-signature': signTwilioRequest({ authToken: installToken, url: twilioPath, params: twilioFields }),
        },
        body: twilioBody,
      }),
    )
    assert.equal(twilioDenied.status, 401)
    assert.equal(await eventCount(twilioUrl), 0)
    const twilioOk = await twilioHandler(
      new Request(twilioPath, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'x-twilio-signature': signTwilioRequest({ authToken: workspaceToken, url: twilioPath, params: twilioFields }),
        },
        body: twilioBody,
      }),
    )
    assert.equal(twilioOk.status, 200)
    assert.equal(await eventCount(twilioUrl), 1)
    assert.equal(typeof twilioSent.notificationId, 'string')

    const installTelegram = 'telegram-install-webhook-workspace'
    const workspaceTelegram = 'telegram-workspace-webhook-acme'
    const telegram = createNotivoraWithOptions({
      databaseUrl: sqliteMemoryUrl(`tenant-webhook-telegram-${Date.now()}`),
      features: ['in-app', 'telegram'],
      telegramIncludeEnv: false,
    })
    await telegram.migrate()
    await telegram.config.setSecret({
      provider: 'telegram',
      values: {
        NOTIVORA_TELEGRAM_BOT_TOKEN: 'telegram-install-token',
        NOTIVORA_TELEGRAM_WEBHOOK_SECRET: installTelegram,
        NOTIVORA_TELEGRAM_BOT_USERNAME: 'notivora_test_bot',
      },
      actorSubjectId: 'admin-1',
    })
    await telegram.config.setSecret({
      tenantId: 'acme',
      provider: 'telegram',
      values: {
        NOTIVORA_TELEGRAM_BOT_TOKEN: 'telegram-acme-token',
        NOTIVORA_TELEGRAM_WEBHOOK_SECRET: workspaceTelegram,
        NOTIVORA_TELEGRAM_BOT_USERNAME: 'notivora_acme_bot',
      },
      actorSubjectId: 'admin-1',
    })
    const telegramHandler = createNotivoraHandler({ notifications: telegram, authenticate: async () => null })
    const telegramBody = JSON.stringify({ update_id: 9, message: { message_id: 9, chat: { id: 1 }, text: 'hello' } })
    const telegramDenied = await telegramHandler(
      new Request('http://notivora.local/notivora/webhooks/telegram/acme', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': installTelegram },
        body: telegramBody,
      }),
    )
    assert.equal(telegramDenied.status, 401)
    const telegramOk = await telegramHandler(
      new Request('http://notivora.local/notivora/webhooks/telegram/acme', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': workspaceTelegram },
        body: telegramBody,
      }),
    )
    assert.equal(telegramOk.status, 200)
  })
})

test('config.get and the tenant HTTP route return encoded webhook URLs for a custom prefix', async () => {
  await withConfigSecret(async () => {
    const workspaceSecret = `whsec_${Buffer.from('workspace-webhook-secret-prefix').toString('base64')}`
    const databaseUrl = sqliteMemoryUrl(`tenant-webhook-prefix-${Date.now()}`)
    const client = createNotivoraWithOptions({
      databaseUrl,
      features: [...FEATURES],
      fetch: sequentialResendFetch(),
      publicBaseUrl: 'https://hooks.example',
      httpPrefix: '/hooks',
      resendIncludeEnv: false,
    })
    await client.migrate()
    await client.config.setSecret({
      tenantId: 'acme/eu',
      provider: 'resend',
      values: {
        NOTIVORA_RESEND_API_KEY: 're_acme_key',
        NOTIVORA_EMAIL_FROM: 'acme@example.com',
        NOTIVORA_RESEND_WEBHOOK_SECRET: workspaceSecret,
      },
      actorSubjectId: 'admin-1',
    })
    const listed = await client.config.get({ tenantId: 'acme/eu' })
    assert.equal(listed.webhookUrls?.resend, 'https://hooks.example/hooks/webhooks/resend/acme%2Feu')
    const handler = createNotivoraHandler({
      notifications: client,
      prefix: '/hooks',
      authenticate: async (request) => {
        if (request.headers.get('x-role') === 'tenant') {
          return { subjectId: 'a1', tenantId: 'acme/eu', configureScope: 'tenant' }
        }
        return null
      },
    })
    const response = await handler(
      new Request('https://hooks.example/hooks/config/tenants/acme%2Feu', { headers: { 'x-role': 'tenant' } }),
    )
    assert.equal(response.status, 200)
    const body = (await response.json()) as { webhookUrls?: { resend?: string } }
    assert.equal(body.webhookUrls?.resend, 'https://hooks.example/hooks/webhooks/resend/acme%2Feu')
    assert.equal(JSON.stringify(body).includes(workspaceSecret), false)
    const sent = await client.send({
      idempotencyKey: 'tenant-webhook-encoded',
      tenantId: 'acme/eu',
      to: { subjectId: 'user-1', email: 'a@example.com' },
      category: 'transactional',
      channels: ['email'],
      inline: { title: 'Hello', body: 'World' },
    })
    const delivered = await handler(
      webhookRequest({
        path: '/hooks/webhooks/resend/acme%2Feu',
        payload: { type: 'email.delivered', data: { email_id: 're_1', to: ['a@example.com'] } },
        secret: workspaceSecret,
        id: 'msg_encoded_tenant',
      }),
    )
    assert.equal(delivered.status, 200)
    assert.equal(await deliveryStatus(databaseUrl, sent.notificationId), 'delivered')
  })
})

test('a malformed workspace webhook tenant id returns 401 and writes nothing', async () => {
  const { handler, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const response = await handler(
    new Request('http://notivora.local/notivora/webhooks/resend/%E0%A4%A', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    }),
  )
  assert.equal(response.status, 401)
  assert.equal(((await response.json()) as { code: string }).code, 'INBOUND_SIGNATURE_INVALID')
  assert.equal(await eventCount(databaseUrl), 0)
})

test('runtime-config webhook paths match features list JSON', () => {
  const doc = readFileSync(path.join(root, 'docs/agents/runtime-config.md'), 'utf8')
  const report = featureListReport()
  for (const feature of report.features) {
    if (feature.webhookPath) assert.equal(doc.includes(feature.webhookPath), true)
    if (feature.tenantWebhookPath) assert.equal(doc.includes(feature.tenantWebhookPath), true)
  }
  const listed = [...doc.matchAll(/POST \/notivora\/webhooks\/[a-z]+(?:\/:tenantId)?/g)].map((match) => match[0])
  const known = new Set(
    report.features.flatMap((feature) => [feature.webhookPath, feature.tenantWebhookPath].filter(Boolean)),
  )
  for (const pathName of listed) {
    assert.equal(known.has(pathName), true)
  }
})
