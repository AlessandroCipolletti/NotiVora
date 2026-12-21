import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { featureListReport } from '../dist/features/list.js'
import { createNotivoraHandler } from '../dist/http/index.js'
import { createNotivora } from '../dist/server/index.js'
import { openDriver, sqliteMemoryUrl } from '../dist/storage/driver.js'

const SLACK_URL = 'https://hooks.slack.com/services/T000/B000/secret-webhook-do-not-leak'

async function ready(features: string | readonly string[] = 'slack') {
  const databaseUrl = sqliteMemoryUrl(`endpoints-${Date.now()}-${Math.random()}`)
  const notifications = createNotivora({ databaseUrl, features })
  await notifications.migrate()
  return { notifications, databaseUrl }
}

function handlerFor(
  notifications: ReturnType<typeof createNotivora>,
  auth: {
    subjectId: string
    tenantId?: string
    role?: 'owner' | 'member'
    configureScope?: 'install' | 'tenant'
  } | null,
  throwing = false,
  prefix?: string,
) {
  return createNotivoraHandler({
    notifications,
    prefix,
    authenticate: async () => {
      if (throwing) throw new Error('auth down')
      return auth
    },
  })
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

async function insertSubjectEndpoint(
  databaseUrl: string,
  input: { subjectId: string; channel?: string; address?: string },
): Promise<string> {
  const id = randomUUID()
  const driver = await openDriver(databaseUrl)
  try {
    await driver.run(
      `INSERT INTO notivora_endpoints (id, scope, subject_id, tenant_id, channel, address, metadata_json, revoked_at, session_expires_at)
       VALUES (?, 'subject', ?, NULL, ?, ?, NULL, NULL, NULL)`,
      [id, input.subjectId, input.channel ?? 'telegram', input.address ?? '123456789'],
    )
  } finally {
    await driver.close()
  }
  return id
}

test('owner registers a Slack URL, list JSON hides the URL, and delete sets revoked_at', async () => {
  const { notifications, databaseUrl } = await ready()
  const handler = handlerFor(notifications, { subjectId: 'owner-1', tenantId: 'acme', role: 'owner' })
  const registered = await handler(
    new Request('http://notivora.local/notivora/endpoints', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channel: 'slack', url: SLACK_URL }),
    }),
  )
  assert.equal(registered.status, 200)
  const created = (await registered.json()) as { id: string; scope: string; channel: string; tenantId: string }
  assert.equal(created.scope, 'tenant')
  assert.equal(created.channel, 'slack')
  assert.equal(created.tenantId, 'acme')
  assert.equal(JSON.stringify(created).includes(SLACK_URL), false)

  const listed = await handler(new Request('http://notivora.local/notivora/endpoints'))
  assert.equal(listed.status, 200)
  const listText = await listed.text()
  assert.equal(listText.includes(SLACK_URL), false)
  assert.equal(listText.includes('hooks.slack.com'), false)
  const listBody = JSON.parse(listText) as {
    items: Array<{ id: string; scope: string; channel: string; tenantId: string | null; connected: boolean }>
  }
  assert.equal(listBody.items.length, 1)
  assert.equal(listBody.items[0]?.id, created.id)
  assert.equal(listBody.items[0]?.scope, 'tenant')
  assert.equal(listBody.items[0]?.channel, 'slack')
  assert.equal(listBody.items[0]?.connected, true)
  assert.equal('address' in (listBody.items[0] ?? {}), false)

  const revoked = await handler(
    new Request(`http://notivora.local/notivora/endpoints/${created.id}`, { method: 'DELETE' }),
  )
  assert.equal(revoked.status, 200)
  const after = await handler(new Request('http://notivora.local/notivora/endpoints'))
  const afterBody = (await after.json()) as {
    items: Array<{ id: string; revokedAt: string | null; connected: boolean }>
  }
  assert.equal(afterBody.items[0]?.id, created.id)
  assert.equal(typeof afterBody.items[0]?.revokedAt, 'string')
  assert.equal(afterBody.items[0]?.connected, true)
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ revoked_at: string | null; address: string }>(
      'SELECT revoked_at, address FROM notivora_endpoints WHERE id = ?',
      [created.id],
    )
    assert.equal(typeof row?.revoked_at, 'string')
    assert.equal(row?.address, SLACK_URL)
  } finally {
    await driver.close()
  }
})

test('member POST is 403 and inserts nothing', async () => {
  const { notifications, databaseUrl } = await ready()
  const handler = handlerFor(notifications, { subjectId: 'member-1', tenantId: 'acme', role: 'member' })
  const response = await handler(
    new Request('http://notivora.local/notivora/endpoints', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channel: 'slack', url: SLACK_URL }),
    }),
  )
  assert.equal(response.status, 403)
  assert.equal(((await response.json()) as { code: string }).code, 'FORBIDDEN')
  assert.equal(await endpointCount(databaseUrl), 0)
})

test('subject A cannot delete subject B row', async () => {
  const { notifications, databaseUrl } = await ready('telegram')
  const otherId = await insertSubjectEndpoint(databaseUrl, { subjectId: 'user-b' })
  const handler = handlerFor(notifications, { subjectId: 'user-a' })
  const response = await handler(
    new Request(`http://notivora.local/notivora/endpoints/${otherId}`, { method: 'DELETE' }),
  )
  assert.equal(response.status, 404)
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ revoked_at: string | null }>(
      'SELECT revoked_at FROM notivora_endpoints WHERE id = ?',
      [otherId],
    )
    assert.equal(row?.revoked_at, null)
  } finally {
    await driver.close()
  }
})

test('unauthenticated endpoint routes are 401', async () => {
  const { notifications } = await ready()
  const handler = handlerFor(notifications, null)
  const listed = await handler(new Request('http://notivora.local/notivora/endpoints'))
  assert.equal(listed.status, 401)
  assert.equal(((await listed.json()) as { code: string }).code, 'UNAUTHENTICATED')
  const created = await handler(
    new Request('http://notivora.local/notivora/endpoints', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channel: 'slack', url: SLACK_URL }),
    }),
  )
  assert.equal(created.status, 401)
})

test('inbox does not mount POST /notivora/endpoints', async () => {
  const { notifications } = await ready('inbox')
  const handler = handlerFor(notifications, { subjectId: 'owner-1', tenantId: 'acme', role: 'owner' })
  const response = await handler(
    new Request('http://notivora.local/notivora/endpoints', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channel: 'slack', url: SLACK_URL }),
    }),
  )
  assert.equal(response.status, 404)
  const listed = await handler(new Request('http://notivora.local/notivora/endpoints'))
  assert.equal(listed.status, 404)
})

test('non-https webhook URLs are 400 and the error omits the URL', async () => {
  const { notifications, databaseUrl } = await ready()
  const handler = handlerFor(notifications, { subjectId: 'owner-1', tenantId: 'acme', role: 'owner' })
  const response = await handler(
    new Request('http://notivora.local/notivora/endpoints', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channel: 'slack', url: 'http://hooks.slack.com/services/T000/B000/secret' }),
    }),
  )
  assert.equal(response.status, 400)
  const text = await response.text()
  assert.equal(text.includes('hooks.slack.com'), false)
  assert.equal(await endpointCount(databaseUrl), 0)
})

test('members do not receive tenant webhook rows', async () => {
  const { notifications } = await ready()
  await notifications.endpoints.register({ tenantId: 'acme', channel: 'slack', url: SLACK_URL })
  const member = handlerFor(notifications, { subjectId: 'member-1', tenantId: 'acme', role: 'member' })
  const listed = await member(new Request('http://notivora.local/notivora/endpoints'))
  assert.equal(listed.status, 200)
  const body = (await listed.json()) as { items: unknown[] }
  assert.equal(body.items.length, 0)
})

test('owner can register a Discord webhook and list JSON hides the URL', async () => {
  const discordUrl = 'https://discord.com/api/webhooks/1/secret-discord-do-not-leak'
  const { notifications } = await ready('discord')
  const handler = handlerFor(notifications, { subjectId: 'owner-1', tenantId: 'acme', role: 'owner' })
  const registered = await handler(
    new Request('http://notivora.local/notivora/endpoints', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channel: 'discord', url: discordUrl, tenantId: 'other' }),
    }),
  )
  assert.equal(registered.status, 200)
  const created = (await registered.json()) as { tenantId: string; channel: string }
  assert.equal(created.tenantId, 'acme')
  assert.equal(created.channel, 'discord')
  const listed = await handler(new Request('http://notivora.local/notivora/endpoints'))
  const text = await listed.text()
  assert.equal(text.includes(discordUrl), false)
  assert.equal(text.includes('discord.com/api/webhooks'), false)
})

test('a member cannot delete a tenant webhook', async () => {
  const { notifications, databaseUrl } = await ready()
  const created = await notifications.endpoints.register({
    tenantId: 'acme',
    channel: 'slack',
    url: SLACK_URL,
  })
  const member = handlerFor(notifications, { subjectId: 'member-1', tenantId: 'acme', role: 'member' })
  const response = await member(
    new Request(`http://notivora.local/notivora/endpoints/${created.id}`, { method: 'DELETE' }),
  )
  assert.equal(response.status, 404)
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ revoked_at: string | null }>(
      'SELECT revoked_at FROM notivora_endpoints WHERE id = ?',
      [created.id],
    )
    assert.equal(row?.revoked_at, null)
  } finally {
    await driver.close()
  }
})

test('telegram list redacts the chat id and omits the raw value', async () => {
  const { notifications, databaseUrl } = await ready('telegram')
  await insertSubjectEndpoint(databaseUrl, { subjectId: 'user-a', channel: 'telegram', address: '123456789' })
  const handler = handlerFor(notifications, { subjectId: 'user-a' })
  const listed = await handler(new Request('http://notivora.local/notivora/endpoints'))
  const text = await listed.text()
  assert.equal(text.includes('123456789'), false)
  const body = JSON.parse(text) as { items: Array<{ channel: string; chat?: string }> }
  assert.equal(body.items[0]?.channel, 'telegram')
  assert.equal(body.items[0]?.chat, '89')
})

test('web-push mounts the endpoint list route', async () => {
  const { notifications } = await ready('web-push')
  const handler = handlerFor(notifications, { subjectId: 'user-a' })
  const listed = await handler(new Request('http://notivora.local/notivora/endpoints'))
  assert.equal(listed.status, 200)
})

test('a second register revokes the previous tenant webhook for that channel', async () => {
  const { notifications, databaseUrl } = await ready()
  const first = await notifications.endpoints.register({
    tenantId: 'acme',
    channel: 'slack',
    url: SLACK_URL,
  })
  const secondUrl = 'https://hooks.slack.com/services/T000/B000/replacement-webhook'
  const second = await notifications.endpoints.register({
    tenantId: 'acme',
    channel: 'slack',
    url: secondUrl,
  })
  const listed = await notifications.endpoints.list({
    subjectId: 'owner-1',
    tenantId: 'acme',
    role: 'owner',
  })
  assert.equal(JSON.stringify(listed).includes(SLACK_URL), false)
  assert.equal(JSON.stringify(listed).includes(secondUrl), false)
  const live = listed.items.filter((item) => item.revokedAt === null)
  assert.equal(live.length, 1)
  assert.equal(live[0]?.id, second.id)
  const driver = await openDriver(databaseUrl)
  try {
    const previous = await driver.get<{ revoked_at: string | null }>(
      'SELECT revoked_at FROM notivora_endpoints WHERE id = ?',
      [first.id],
    )
    assert.equal(typeof previous?.revoked_at, 'string')
  } finally {
    await driver.close()
  }
})

test('a workspace that enables slack mounts the connection routes', async () => {
  const { notifications } = await ready('inbox')
  await notifications.config.setFeatures({
    features: ['in-app', 'slack'],
    actorSubjectId: 'admin-1',
  })
  const handler = handlerFor(notifications, { subjectId: 'owner-1', tenantId: 'acme', role: 'owner' })
  const registered = await handler(
    new Request('http://notivora.local/notivora/endpoints', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channel: 'slack', url: SLACK_URL }),
    }),
  )
  assert.equal(registered.status, 200)
  const other = handlerFor(notifications, { subjectId: 'owner-2', tenantId: 'other', role: 'owner' })
  const hidden = await other(
    new Request('http://notivora.local/notivora/endpoints', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channel: 'slack', url: SLACK_URL }),
    }),
  )
  assert.equal(hidden.status, 200)
})

test('an owner cannot list or delete another tenant webhook', async () => {
  const { notifications } = await ready()
  const created = await notifications.endpoints.register({
    tenantId: 'acme',
    channel: 'slack',
    url: SLACK_URL,
  })
  const other = handlerFor(notifications, { subjectId: 'owner-2', tenantId: 'other', role: 'owner' })
  const listed = await other(new Request('http://notivora.local/notivora/endpoints'))
  assert.equal(listed.status, 200)
  const body = (await listed.json()) as { items: unknown[] }
  assert.equal(body.items.length, 0)
  const revoked = await other(
    new Request(`http://notivora.local/notivora/endpoints/${created.id}`, { method: 'DELETE' }),
  )
  assert.equal(revoked.status, 404)
})

test('query and body subjectId cannot choose another subject', async () => {
  const { notifications, databaseUrl } = await ready('telegram')
  await insertSubjectEndpoint(databaseUrl, { subjectId: 'user-a', address: '111111111' })
  await insertSubjectEndpoint(databaseUrl, { subjectId: 'user-b', address: '222222222' })
  const handler = handlerFor(notifications, { subjectId: 'user-a' })
  const listed = await handler(new Request('http://notivora.local/notivora/endpoints?subjectId=user-b'))
  const body = (await listed.json()) as { items: Array<{ chat?: string }> }
  assert.equal(body.items.length, 1)
  assert.equal(body.items[0]?.chat, '11')
})

test('doctor JSON does not contain a registered webhook URL', async () => {
  const { notifications } = await ready()
  await notifications.endpoints.register({ tenantId: 'acme', channel: 'slack', url: SLACK_URL })
  const report = await notifications.doctor()
  assert.equal(JSON.stringify(report).includes(SLACK_URL), false)
  assert.equal(JSON.stringify(report).includes('hooks.slack.com'), false)
})

test('web-push list omits the subscription address', async () => {
  const pushAddress = '{"endpoint":"https://push.example/secret-subscription"}'
  const { notifications, databaseUrl } = await ready('web-push')
  await insertSubjectEndpoint(databaseUrl, {
    subjectId: 'user-a',
    channel: 'web_push',
    address: pushAddress,
  })
  const handler = handlerFor(notifications, { subjectId: 'user-a' })
  const listed = await handler(new Request('http://notivora.local/notivora/endpoints'))
  const text = await listed.text()
  assert.equal(text.includes(pushAddress), false)
  assert.equal(text.includes('push.example'), false)
  const body = JSON.parse(text) as { items: Array<{ channel: string }> }
  assert.equal(body.items[0]?.channel, 'web_push')
  assert.equal('address' in (body.items[0] ?? {}), false)
})

test('a subject can delete their own endpoint', async () => {
  const { notifications, databaseUrl } = await ready('telegram')
  const id = await insertSubjectEndpoint(databaseUrl, { subjectId: 'user-a' })
  const handler = handlerFor(notifications, { subjectId: 'user-a' })
  const response = await handler(new Request(`http://notivora.local/notivora/endpoints/${id}`, { method: 'DELETE' }))
  assert.equal(response.status, 200)
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ revoked_at: string | null }>(
      'SELECT revoked_at FROM notivora_endpoints WHERE id = ?',
      [id],
    )
    assert.equal(typeof row?.revoked_at, 'string')
  } finally {
    await driver.close()
  }
})

test('unauthenticated DELETE is 401 and a thrown authenticate is 401', async () => {
  const { notifications } = await ready()
  const missing = handlerFor(notifications, null)
  const deleted = await missing(
    new Request('http://notivora.local/notivora/endpoints/missing', { method: 'DELETE' }),
  )
  assert.equal(deleted.status, 401)
  const throwing = handlerFor(notifications, null, true)
  const thrown = await throwing(new Request('http://notivora.local/notivora/endpoints'))
  assert.equal(thrown.status, 401)
})

test('a custom prefix serves the endpoint routes', async () => {
  const { notifications } = await ready()
  const handler = handlerFor(
    notifications,
    { subjectId: 'owner-1', tenantId: 'acme', role: 'owner' },
    false,
    '/hooks',
  )
  const listed = await handler(new Request('http://notivora.local/hooks/endpoints'))
  assert.equal(listed.status, 200)
})

test('features list includes connection routes only when a connection feature is selected', () => {
  const report = featureListReport('slack')
  assert.equal(report.presets.find((preset) => preset.id === 'inbox')?.routes, 4)
  assert.equal(report.presets.find((preset) => preset.id === 'product')?.routes, 14)
  assert.equal(report.core.routes.includes('GET /notivora/endpoints'), false)
})

test('registering discord while only slack is selected is 400', async () => {
  const { notifications, databaseUrl } = await ready('slack')
  const handler = handlerFor(notifications, { subjectId: 'owner-1', tenantId: 'acme', role: 'owner' })
  const response = await handler(
    new Request('http://notivora.local/notivora/endpoints', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        channel: 'discord',
        url: 'https://discord.com/api/webhooks/1/secret-discord-do-not-leak',
      }),
    }),
  )
  assert.equal(response.status, 400)
  assert.equal(await endpointCount(databaseUrl), 0)
})

test('install owner POST without tenantId registers an install webhook', async () => {
  const { notifications, databaseUrl } = await ready()
  const installOwner = handlerFor(notifications, {
    subjectId: 'owner-1',
    role: 'owner',
    configureScope: 'install',
  })
  const registered = await installOwner(
    new Request('http://notivora.local/notivora/endpoints', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channel: 'slack', url: SLACK_URL }),
    }),
  )
  assert.equal(registered.status, 200)
  const created = (await registered.json()) as { scope: string; tenantId: string | null }
  assert.equal(created.scope, 'install')
  assert.equal(created.tenantId, null)
  assert.equal(await endpointCount(databaseUrl), 1)
})

test('owner POST without tenantId and without install scope is 403, and a caller without role is 403', async () => {
  const { notifications, databaseUrl } = await ready()
  const noTenant = handlerFor(notifications, { subjectId: 'owner-1', role: 'owner' })
  const missingTenant = await noTenant(
    new Request('http://notivora.local/notivora/endpoints', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channel: 'slack', url: SLACK_URL }),
    }),
  )
  assert.equal(missingTenant.status, 403)
  const noRole = handlerFor(notifications, { subjectId: 'owner-1', tenantId: 'acme' })
  const missingRole = await noRole(
    new Request('http://notivora.local/notivora/endpoints', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channel: 'slack', url: SLACK_URL }),
    }),
  )
  assert.equal(missingRole.status, 403)
  assert.equal(((await missingRole.json()) as { code: string }).code, 'FORBIDDEN')
  assert.equal(await endpointCount(databaseUrl), 0)
})

test('owner list returns subject rows and tenant rows together', async () => {
  const { notifications, databaseUrl } = await ready(['telegram', 'slack'])
  await insertSubjectEndpoint(databaseUrl, { subjectId: 'owner-1', address: '123456789' })
  await notifications.endpoints.register({ tenantId: 'acme', channel: 'slack', url: SLACK_URL })
  const handler = handlerFor(notifications, { subjectId: 'owner-1', tenantId: 'acme', role: 'owner' })
  const listed = await handler(new Request('http://notivora.local/notivora/endpoints'))
  assert.equal(listed.status, 200)
  const text = await listed.text()
  assert.equal(text.includes(SLACK_URL), false)
  assert.equal(text.includes('123456789'), false)
  const body = JSON.parse(text) as {
    items: Array<{ scope: string; channel: string; tenantId: string | null; chat?: string }>
  }
  assert.equal(body.items.length, 2)
  assert.equal(
    body.items.some((item) => item.scope === 'subject' && item.channel === 'telegram' && item.chat === '89'),
    true,
  )
  assert.equal(
    body.items.some((item) => item.scope === 'tenant' && item.channel === 'slack' && item.tenantId === 'acme'),
    true,
  )
})

test('SDK register stores a tenant webhook after the host admin check', async () => {
  const { notifications } = await ready()
  const created = await notifications.endpoints.register({
    tenantId: 'acme',
    channel: 'slack',
    url: SLACK_URL,
  })
  const listed = await notifications.endpoints.list({
    subjectId: 'owner-1',
    tenantId: 'acme',
    role: 'owner',
  })
  assert.equal(listed.items[0]?.id, created.id)
  assert.equal(JSON.stringify(listed).includes(SLACK_URL), false)
})
