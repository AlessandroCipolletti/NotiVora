import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  createVapidAuthorization,
  decryptWebPushPayload,
  encryptWebPushPayload,
  generateVapidKeys,
} from '../dist/channels/web-push.js'
import { createNotivora } from '../dist/server/index.js'
import { createNotivoraWithOptions } from '../dist/server/create.js'
import { createNotivoraHandler } from '../dist/http/index.js'
import { createNotivoraForTests, createWebPushFakeFetch } from '../dist/testing/index.js'
import { openDriver, sqliteMemoryUrl } from '../dist/storage/driver.js'

const FEATURES = ['in-app', 'web-push'] as const
const PLANTED_ENDPOINT = 'https://push.example/secret-subscription-do-not-leak'

function browserSubscription(endpoint = PLANTED_ENDPOINT) {
  const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const publicJwk = pair.publicKey.export({ format: 'jwk' })
  const privateJwk = pair.privateKey.export({ format: 'jwk' })
  const publicKey = Buffer.concat([
    Buffer.from([0x04]),
    Buffer.from(publicJwk.x ?? '', 'base64url'),
    Buffer.from(publicJwk.y ?? '', 'base64url'),
  ])
  const auth = randomBytes(16)
  return {
    endpoint,
    keys: {
      p256dh: publicKey.toString('base64url'),
      auth: auth.toString('base64url'),
    },
    privateKey: Buffer.from(privateJwk.d ?? '', 'base64url'),
    publicKey,
    auth,
  }
}

async function putSubscription(
  handler: (request: Request) => Promise<Response>,
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
  subjectId = 'user-1',
) {
  const response = await handler(
    new Request('http://notivora.local/notivora/push-subscriptions', {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        'x-subject-id': subjectId,
      },
      body: JSON.stringify({
        endpoint: subscription.endpoint,
        keys: subscription.keys,
        subjectId: 'spoofed',
      }),
    }),
  )
  assert.equal(response.status, 200)
  return (await response.json()) as { id: string; channel: string }
}

async function unrevokedCount(databaseUrl: string, subjectId = 'user-1'): Promise<number> {
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM notivora_endpoints
       WHERE scope = 'subject' AND subject_id = ? AND channel = 'web_push' AND revoked_at IS NULL`,
      [subjectId],
    )
    return Number(row?.n ?? 0)
  } finally {
    await driver.close()
  }
}

test('in-tree VAPID signs a request and aes128gcm round-trips title and body', () => {
  const vapid = generateVapidKeys()
  const subscription = browserSubscription()
  const payload = Buffer.from(JSON.stringify({ title: 'Invoice', body: 'Paid' }))
  const encrypted = encryptWebPushPayload({
    userPublicKey: subscription.keys.p256dh,
    authSecret: subscription.keys.auth,
    payload,
  })
  const decrypted = decryptWebPushPayload({
    userPrivateKey: subscription.privateKey,
    userPublicKey: subscription.publicKey,
    authSecret: subscription.auth,
    body: encrypted,
  })
  assert.deepEqual(JSON.parse(decrypted.toString()), { title: 'Invoice', body: 'Paid' })
  const authorization = createVapidAuthorization({
    credentials: vapid,
    endpoint: subscription.endpoint,
  })
  assert.match(authorization, /^vapid t=/)
  assert.equal(authorization.includes(vapid.privateKey), false)
})

test('PUT then send records one push, DELETE then send records no further push', async () => {
  const { handler, notifications, webPush, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const subscription = browserSubscription()
  const created = await putSubscription(handler, subscription)
  assert.equal(created.channel, 'web_push')
  const sent = await notifications.send({
    idempotencyKey: 'push-once',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['web_push'],
    inline: { title: 'Invoice', body: 'Paid' },
  })
  assert.equal(sent.status, 'sent')
  assert.equal(webPush.requests.length, 1)
  assert.equal(webPush.requests[0]?.host, 'push.example')
  assert.equal(JSON.stringify(webPush.requests).includes(PLANTED_ENDPOINT), false)
  assert.equal(JSON.stringify(webPush.requests).includes(subscription.keys.auth), false)

  const replay = await notifications.send({
    idempotencyKey: 'push-once',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['web_push'],
    inline: { title: 'Invoice', body: 'Paid again' },
  })
  assert.equal(replay.notificationId, sent.notificationId)
  assert.equal(webPush.requests.length, 1)

  const deleted = await handler(
    new Request(`http://notivora.local/notivora/push-subscriptions/${created.id}`, {
      method: 'DELETE',
      headers: { 'x-subject-id': 'user-1' },
    }),
  )
  assert.equal(deleted.status, 200)
  const after = await notifications.send({
    idempotencyKey: 'push-after-delete',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app', 'web_push'],
    inline: { title: 'Invoice', body: 'Paid' },
  })
  assert.equal(
    after.deliveries.some(
      (delivery) => delivery.channel === 'web_push' && delivery.status === 'skipped' && delivery.code === 'ADDRESS_MISSING',
    ),
    true,
  )
  assert.equal(webPush.requests.length, 1)
  assert.equal(await unrevokedCount(databaseUrl), 0)
})

test('a second PUT leaves one unrevoked row', async () => {
  const { handler, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  await putSubscription(handler, browserSubscription('https://push.example/first'))
  await putSubscription(handler, browserSubscription('https://push.example/second'))
  assert.equal(await unrevokedCount(databaseUrl), 1)
})

test('list and doctor JSON do not contain the subscription endpoint or the auth key', async () => {
  const { handler, notifications } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const subscription = browserSubscription()
  await putSubscription(handler, subscription)
  const listed = await handler(
    new Request('http://notivora.local/notivora/endpoints', {
      headers: { 'x-subject-id': 'user-1' },
    }),
  )
  const listText = await listed.text()
  assert.equal(listText.includes(PLANTED_ENDPOINT), false)
  assert.equal(listText.includes('push.example'), false)
  assert.equal(listText.includes(subscription.keys.auth), false)
  assert.equal(listText.includes(subscription.keys.p256dh), false)
  const report = await notifications.doctor()
  const doctorText = JSON.stringify(report)
  assert.equal(doctorText.includes(PLANTED_ENDPOINT), false)
  assert.equal(doctorText.includes(subscription.keys.auth), false)
  assert.equal(report.vapidConfigured, true)
})

test('features inbox does not require VAPID keys', async () => {
  const previous = {
    publicKey: process.env.NOTIVORA_VAPID_PUBLIC_KEY,
    privateKey: process.env.NOTIVORA_VAPID_PRIVATE_KEY,
    subject: process.env.NOTIVORA_VAPID_SUBJECT,
  }
  delete process.env.NOTIVORA_VAPID_PUBLIC_KEY
  delete process.env.NOTIVORA_VAPID_PRIVATE_KEY
  delete process.env.NOTIVORA_VAPID_SUBJECT
  try {
    const client = createNotivora({
      databaseUrl: sqliteMemoryUrl(`inbox-no-vapid-${Date.now()}`),
      features: 'inbox',
    })
    await client.migrate()
    const report = await client.doctor()
    assert.equal(report.ok, true)
    assert.equal(report.vapidConfigured, false)
    const handler = createNotivoraHandler({
      notifications: client,
      authenticate: async () => ({ subjectId: 'user-1' }),
    })
    const put = await handler(
      new Request('http://notivora.local/notivora/push-subscriptions', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(browserSubscription()),
      }),
    )
    assert.equal(put.status, 404)
  } finally {
    if (previous.publicKey === undefined) delete process.env.NOTIVORA_VAPID_PUBLIC_KEY
    else process.env.NOTIVORA_VAPID_PUBLIC_KEY = previous.publicKey
    if (previous.privateKey === undefined) delete process.env.NOTIVORA_VAPID_PRIVATE_KEY
    else process.env.NOTIVORA_VAPID_PRIVATE_KEY = previous.privateKey
    if (previous.subject === undefined) delete process.env.NOTIVORA_VAPID_SUBJECT
    else process.env.NOTIVORA_VAPID_SUBJECT = previous.subject
  }
})

test('no subscription skips web_push with ADDRESS_MISSING', async () => {
  const { notifications, webPush } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const sent = await notifications.send({
    idempotencyKey: 'push-missing',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app', 'web_push'],
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(
    sent.deliveries.some(
      (delivery) => delivery.channel === 'web_push' && delivery.status === 'skipped' && delivery.code === 'ADDRESS_MISSING',
    ),
    true,
  )
  assert.equal(webPush.requests.length, 0)
})

test('unauthenticated PUT is 401 and another subject cannot delete the row', async () => {
  const { handler } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const missing = await handler(
    new Request('http://notivora.local/notivora/push-subscriptions', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(browserSubscription()),
    }),
  )
  assert.equal(missing.status, 401)
  const created = await putSubscription(handler, browserSubscription())
  const stolen = await handler(
    new Request(`http://notivora.local/notivora/push-subscriptions/${created.id}`, {
      method: 'DELETE',
      headers: { 'x-subject-id': 'user-2' },
    }),
  )
  assert.equal(stolen.status, 404)
})

test('a workspace without VAPID keys does not use another workspace key', async () => {
  const previous = process.env.NOTIVORA_CONFIG_SECRET
  process.env.NOTIVORA_CONFIG_SECRET = 'notivora-config-secret-for-tests'
  const vapid = generateVapidKeys()
  const fake = createWebPushFakeFetch()
  try {
    const databaseUrl = sqliteMemoryUrl(`push-workspace-${Date.now()}`)
    const client = createNotivoraWithOptions({
      databaseUrl,
      features: [...FEATURES],
      fetch: fake.fetch,
      vapidIncludeEnv: false,
    })
    await client.migrate()
    await client.config.setSecret({
      tenantId: 'acme',
      provider: 'web-push',
      values: {
        NOTIVORA_VAPID_PUBLIC_KEY: vapid.publicKey,
        NOTIVORA_VAPID_PRIVATE_KEY: vapid.privateKey,
        NOTIVORA_VAPID_SUBJECT: 'mailto:acme@example.invalid',
      },
      actorSubjectId: 'admin-1',
    })
    const subscription = browserSubscription()
    await client.pushSubscriptions.put({
      subjectId: 'user-1',
      subscription: { endpoint: subscription.endpoint, keys: subscription.keys },
    })
    await assert.rejects(
      () =>
        client.send({
          idempotencyKey: 'push-other-workspace',
          tenantId: 'other',
          to: { subjectId: 'user-1' },
          category: 'transactional',
          channels: ['web_push'],
          inline: { title: 'Hello', body: 'World' },
        }),
      (error: unknown) => error instanceof Error && 'code' in error && error.code === 'PROVIDER_NOT_CONFIGURED',
    )
    assert.equal(fake.requests.length, 0)
  } finally {
    if (previous === undefined) delete process.env.NOTIVORA_CONFIG_SECRET
    else process.env.NOTIVORA_CONFIG_SECRET = previous
  }
})

test('CLI doctor JSON reports vapidConfigured and never prints the private key', async () => {
  const vapid = generateVapidKeys()
  const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '../bin/notivora.js')
  const result = spawnSync(process.execPath, [cli, 'doctor', '--json'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      NOTIVORA_DATABASE_URL: 'sqlite::memory:',
      NOTIVORA_FEATURES: 'in-app,web-push',
      NOTIVORA_VAPID_PUBLIC_KEY: vapid.publicKey,
      NOTIVORA_VAPID_PRIVATE_KEY: vapid.privateKey,
      NOTIVORA_VAPID_SUBJECT: 'mailto:cli@example.invalid',
    },
  })
  assert.equal(result.stdout.includes(vapid.privateKey), false)
  const report = JSON.parse(result.stdout) as { vapidConfigured: boolean }
  assert.equal(report.vapidConfigured, true)
})

test('product preset page is tested', async () => {
  const { readFileSync } = await import('node:fs')
  const page = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../docs/agents/presets/product.md'), 'utf8')
  assert.equal(page.includes('Status: `tested`'), true)
  assert.equal(page.includes('Status: `untested`'), false)
})

test('PUT JSON omits the endpoint and keys, and invalid input is 400', async () => {
  const { handler } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  const subscription = browserSubscription()
  const created = await handler(
    new Request('http://notivora.local/notivora/push-subscriptions', {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        'x-subject-id': 'user-1',
      },
      body: JSON.stringify({ endpoint: subscription.endpoint, keys: subscription.keys }),
    }),
  )
  const text = await created.text()
  assert.equal(created.status, 200)
  assert.equal(text.includes(PLANTED_ENDPOINT), false)
  assert.equal(text.includes(subscription.keys.auth), false)
  assert.equal(text.includes(subscription.keys.p256dh), false)

  const insecure = await handler(
    new Request('http://notivora.local/notivora/push-subscriptions', {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        'x-subject-id': 'user-1',
      },
      body: JSON.stringify({
        endpoint: 'http://push.example/insecure',
        keys: subscription.keys,
      }),
    }),
  )
  assert.equal(insecure.status, 400)

  const badKeys = await handler(
    new Request('http://notivora.local/notivora/push-subscriptions', {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        'x-subject-id': 'user-1',
      },
      body: JSON.stringify({
        endpoint: subscription.endpoint,
        keys: { p256dh: subscription.keys.p256dh, auth: 'short' },
      }),
    }),
  )
  assert.equal(badKeys.status, 400)
})

test('a second PUT sends to the new host', async () => {
  const { handler, notifications, webPush } = await createNotivoraForTests({
    features: [...FEATURES],
  })
  await putSubscription(handler, browserSubscription('https://push.example/first'))
  await putSubscription(handler, browserSubscription('https://push-two.example/second'))
  const sent = await notifications.send({
    idempotencyKey: 'push-replaced',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['web_push'],
    inline: { title: 'Invoice', body: 'Paid' },
  })
  assert.equal(sent.status, 'sent')
  assert.equal(webPush.requests.length, 1)
  assert.equal(webPush.requests[0]?.host, 'push-two.example')
})

test('a 4xx body that echoes the endpoint or keys is not stored', async () => {
  const vapid = generateVapidKeys()
  const subscription = browserSubscription()
  const databaseUrl = sqliteMemoryUrl(`push-4xx-${Date.now()}`)
  const client = createNotivoraWithOptions({
    databaseUrl,
    features: [...FEATURES],
    fetch: async () =>
      new Response(`bad ${subscription.endpoint} ${subscription.keys.auth} ${vapid.privateKey}`, { status: 400 }),
    vapidFallback: vapid,
    vapidIncludeEnv: false,
  })
  await client.migrate()
  await client.pushSubscriptions.put({
    subjectId: 'user-1',
    subscription: { endpoint: subscription.endpoint, keys: subscription.keys },
  })
  const sent = await client.send({
    idempotencyKey: 'push-4xx',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['web_push'],
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(sent.deliveries.some((delivery) => delivery.channel === 'web_push' && delivery.status === 'failed'), true)
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ last_error_code: string | null }>(
      'SELECT last_error_code FROM notivora_deliveries WHERE notification_id = ?',
      [sent.notificationId],
    )
    const code = row?.last_error_code ?? ''
    assert.equal(code.includes(PLANTED_ENDPOINT), false)
    assert.equal(code.includes(subscription.keys.auth), false)
    assert.equal(code.includes(vapid.privateKey), false)
  } finally {
    await driver.close()
  }
})

test('HTTP 5xx retries and HTTP 410 revokes the subscription', async () => {
  const vapid = generateVapidKeys()
  const retryUrl = sqliteMemoryUrl(`push-5xx-${Date.now()}`)
  const retrying = createNotivoraWithOptions({
    databaseUrl: retryUrl,
    features: [...FEATURES],
    fetch: async () => new Response('unavailable', { status: 503 }),
    vapidFallback: vapid,
    vapidIncludeEnv: false,
  })
  await retrying.migrate()
  const retrySub = browserSubscription()
  await retrying.pushSubscriptions.put({
    subjectId: 'user-1',
    subscription: { endpoint: retrySub.endpoint, keys: retrySub.keys },
  })
  const queued = await retrying.send({
    idempotencyKey: 'push-5xx',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['web_push'],
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(queued.deliveries.some((delivery) => delivery.channel === 'web_push' && delivery.status === 'queued'), true)

  const goneUrl = sqliteMemoryUrl(`push-410-${Date.now()}`)
  const gone = createNotivoraWithOptions({
    databaseUrl: goneUrl,
    features: [...FEATURES],
    fetch: async () => new Response('gone', { status: 410 }),
    vapidFallback: vapid,
    vapidIncludeEnv: false,
  })
  await gone.migrate()
  const goneSub = browserSubscription()
  await gone.pushSubscriptions.put({
    subjectId: 'user-1',
    subscription: { endpoint: goneSub.endpoint, keys: goneSub.keys },
  })
  const failed = await gone.send({
    idempotencyKey: 'push-410',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['web_push'],
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(failed.deliveries.some((delivery) => delivery.channel === 'web_push' && delivery.status === 'failed'), true)
  assert.equal(await unrevokedCount(goneUrl), 0)
  const later = await gone.send({
    idempotencyKey: 'push-410-later',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app', 'web_push'],
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(
    later.deliveries.some(
      (delivery) => delivery.channel === 'web_push' && delivery.status === 'skipped' && delivery.code === 'ADDRESS_MISSING',
    ),
    true,
  )

  const missingUrl = sqliteMemoryUrl(`push-404-${Date.now()}`)
  const missing = createNotivoraWithOptions({
    databaseUrl: missingUrl,
    features: [...FEATURES],
    fetch: async () => new Response('missing', { status: 404 }),
    vapidFallback: vapid,
    vapidIncludeEnv: false,
  })
  await missing.migrate()
  const missingSub = browserSubscription()
  await missing.pushSubscriptions.put({
    subjectId: 'user-1',
    subscription: { endpoint: missingSub.endpoint, keys: missingSub.keys },
  })
  const gone404 = await missing.send({
    idempotencyKey: 'push-404',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['web_push'],
    inline: { title: 'Hello', body: 'World' },
  })
  assert.equal(gone404.deliveries.some((delivery) => delivery.channel === 'web_push' && delivery.status === 'failed'), true)
  assert.equal(await unrevokedCount(missingUrl), 0)
})

test('doctor is not ok when web-push is selected and VAPID keys are missing', async () => {
  const previous = {
    publicKey: process.env.NOTIVORA_VAPID_PUBLIC_KEY,
    privateKey: process.env.NOTIVORA_VAPID_PRIVATE_KEY,
    subject: process.env.NOTIVORA_VAPID_SUBJECT,
  }
  delete process.env.NOTIVORA_VAPID_PUBLIC_KEY
  delete process.env.NOTIVORA_VAPID_PRIVATE_KEY
  delete process.env.NOTIVORA_VAPID_SUBJECT
  try {
    const client = createNotivora({
      databaseUrl: sqliteMemoryUrl(`doctor-vapid-missing-${Date.now()}`),
      features: [...FEATURES],
    })
    await client.migrate()
    const report = await client.doctor()
    assert.equal(report.ok, false)
    assert.equal(report.vapidConfigured, false)
  } finally {
    if (previous.publicKey === undefined) delete process.env.NOTIVORA_VAPID_PUBLIC_KEY
    else process.env.NOTIVORA_VAPID_PUBLIC_KEY = previous.publicKey
    if (previous.privateKey === undefined) delete process.env.NOTIVORA_VAPID_PRIVATE_KEY
    else process.env.NOTIVORA_VAPID_PRIVATE_KEY = previous.privateKey
    if (previous.subject === undefined) delete process.env.NOTIVORA_VAPID_SUBJECT
    else process.env.NOTIVORA_VAPID_SUBJECT = previous.subject
  }
})

test('config.get reports web-push configured and never returns the private key', async () => {
  const previous = process.env.NOTIVORA_CONFIG_SECRET
  process.env.NOTIVORA_CONFIG_SECRET = 'notivora-config-secret-for-tests'
  const vapid = generateVapidKeys()
  try {
    const client = createNotivora({
      databaseUrl: sqliteMemoryUrl(`push-config-${Date.now()}`),
      features: [...FEATURES],
    })
    await client.migrate()
    await client.config.setSecret({
      provider: 'web-push',
      values: {
        NOTIVORA_VAPID_PUBLIC_KEY: vapid.publicKey,
        NOTIVORA_VAPID_PRIVATE_KEY: vapid.privateKey,
        NOTIVORA_VAPID_SUBJECT: 'mailto:config@example.invalid',
      },
      actorSubjectId: 'admin-1',
    })
    const listed = await client.config.get()
    assert.equal(JSON.stringify(listed).includes(vapid.privateKey), false)
    assert.equal(listed.providers.find((provider) => provider.id === 'web-push')?.configured, true)
  } finally {
    if (previous === undefined) delete process.env.NOTIVORA_CONFIG_SECRET
    else process.env.NOTIVORA_CONFIG_SECRET = previous
  }
})

test('a custom prefix serves the push-subscription routes', async () => {
  const { handler } = await createNotivoraForTests({
    features: [...FEATURES],
    prefix: '/hooks',
  })
  const subscription = browserSubscription()
  const created = await handler(
    new Request('http://notivora.local/hooks/push-subscriptions', {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        'x-subject-id': 'user-1',
      },
      body: JSON.stringify({ endpoint: subscription.endpoint, keys: subscription.keys }),
    }),
  )
  assert.equal(created.status, 200)
})

test('a workspace can enable web-push after an inbox install', async () => {
  const { notifications, handler } = await createNotivoraForTests({
    features: 'inbox',
  })
  await notifications.config.setFeatures({
    tenantId: 'acme',
    features: [...FEATURES],
    actorSubjectId: 'admin-1',
  })
  const subscription = browserSubscription()
  const created = await handler(
    new Request('http://notivora.local/notivora/push-subscriptions', {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        'x-subject-id': 'user-1',
        'x-tenant-id': 'acme',
      },
      body: JSON.stringify({ endpoint: subscription.endpoint, keys: subscription.keys }),
    }),
  )
  assert.equal(created.status, 200)
})
