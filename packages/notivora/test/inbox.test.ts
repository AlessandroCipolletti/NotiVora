import assert from 'node:assert/strict'
import test from 'node:test'
import type { Clock } from '../dist/clock.js'
import { createNotivoraHandler } from '../dist/http/index.js'
import { createNotivora } from '../dist/server/index.js'
import { createNotivoraForTests } from '../dist/testing/index.js'
import { sqliteMemoryUrl } from '../dist/storage/driver.js'

async function ready(features: string | readonly string[] = 'inbox') {
  const databaseUrl = sqliteMemoryUrl(`inbox-${Date.now()}-${Math.random()}`)
  const notifications = createNotivora({ databaseUrl, features })
  await notifications.migrate()
  return notifications
}

function handlerFor(
  notifications: ReturnType<typeof createNotivora>,
  auth: { subjectId: string; tenantId?: string; role?: 'owner' | 'member' } | null,
  throwing = false,
) {
  return createNotivoraHandler({
    notifications,
    authenticate: async () => {
      if (throwing) throw new Error('auth down')
      return auth
    },
  })
}

test('subject A does not see subject B inbox rows', async () => {
  const notifications = await ready()
  await notifications.send({
    idempotencyKey: 'for-a',
    to: { subjectId: 'user-a' },
    category: 'transactional',
    inline: { title: 'A', body: 'Only A' },
  })
  await notifications.send({
    idempotencyKey: 'for-b',
    to: { subjectId: 'user-b' },
    category: 'transactional',
    inline: { title: 'B', body: 'Only B' },
  })
  const handler = handlerFor(notifications, { subjectId: 'user-a' })
  const response = await handler(new Request('http://notivora.local/notivora/inbox'))
  assert.equal(response.status, 200)
  const body = (await response.json()) as { items: Array<{ title: string | null; body: string | null }> }
  assert.equal(body.items.length, 1)
  assert.equal(body.items[0]?.title, 'A')
  assert.equal(body.items[0]?.body, 'Only A')
})

test('tenant filter hides another tenant and a null tenant row', async () => {
  const notifications = await ready()
  await notifications.send({
    idempotencyKey: 'ten-1',
    tenantId: 'ten_1',
    to: { subjectId: 'user-a' },
    category: 'transactional',
    inline: { title: 'One' },
  })
  await notifications.send({
    idempotencyKey: 'ten-2',
    tenantId: 'ten_2',
    to: { subjectId: 'user-a' },
    category: 'transactional',
    inline: { title: 'Two' },
  })
  await notifications.send({
    idempotencyKey: 'ten-null',
    to: { subjectId: 'user-a' },
    category: 'transactional',
    inline: { title: 'Shared' },
  })
  const handler = handlerFor(notifications, { subjectId: 'user-a', tenantId: 'ten_1' })
  const response = await handler(new Request('http://notivora.local/notivora/inbox'))
  const body = (await response.json()) as { items: Array<{ title: string | null; tenantId: string | null }> }
  assert.deepEqual(
    body.items.map((item) => item.title),
    ['One'],
  )
  assert.equal(body.items.some((item) => item.tenantId === 'ten_2'), false)
  assert.equal(body.items.some((item) => item.tenantId === null), false)
  const personal = handlerFor(notifications, { subjectId: 'user-a' })
  const personalBody = (await (await personal(new Request('http://notivora.local/notivora/inbox'))).json()) as {
    items: Array<{ title: string | null }>
  }
  assert.equal(personalBody.items.some((item) => item.title === 'Shared'), true)
})

test('mark read sets readAt and another subject gets 404', async () => {
  const notifications = await ready()
  const sent = await notifications.send({
    idempotencyKey: 'read-1',
    to: { subjectId: 'user-a' },
    category: 'transactional',
    inline: { title: 'Read me' },
  })
  const deliveryId = sent.deliveries[0]?.id ?? ''
  const owner = handlerFor(notifications, { subjectId: 'user-a' })
  const first = await owner(
    new Request(`http://notivora.local/notivora/inbox/${deliveryId}/read`, { method: 'POST' }),
  )
  assert.equal(first.status, 200)
  const firstBody = (await first.json()) as { readAt: string }
  assert.equal(typeof firstBody.readAt, 'string')

  const second = await owner(
    new Request(`http://notivora.local/notivora/inbox/${deliveryId}/read`, { method: 'POST' }),
  )
  assert.equal(((await second.json()) as { readAt: string }).readAt, firstBody.readAt)

  const other = handlerFor(notifications, { subjectId: 'user-b' })
  const denied = await other(
    new Request(`http://notivora.local/notivora/inbox/${deliveryId}/read`, { method: 'POST' }),
  )
  assert.equal(denied.status, 404)
  assert.equal(((await denied.json()) as { code: string }).code, 'NOT_FOUND')
})

test('read-all marks only the visible unread rows', async () => {
  const notifications = await ready()
  await notifications.send({
    idempotencyKey: 'visible-1',
    tenantId: 'ten_1',
    to: { subjectId: 'user-a' },
    category: 'transactional',
    inline: { title: 'Visible' },
  })
  await notifications.send({
    idempotencyKey: 'hidden-2',
    tenantId: 'ten_2',
    to: { subjectId: 'user-a' },
    category: 'transactional',
    inline: { title: 'Hidden' },
  })
  await notifications.send({
    idempotencyKey: 'other-subject',
    tenantId: 'ten_1',
    to: { subjectId: 'user-b' },
    category: 'transactional',
    inline: { title: 'Other' },
  })
  const handler = handlerFor(notifications, { subjectId: 'user-a', tenantId: 'ten_1' })
  const marked = await handler(new Request('http://notivora.local/notivora/inbox/read-all', { method: 'POST' }))
  assert.equal(marked.status, 200)
  const listed = await handler(new Request('http://notivora.local/notivora/inbox'))
  const visible = (await listed.json()) as { items: Array<{ title: string | null; readAt: string | null }> }
  assert.equal(visible.items.length, 1)
  assert.equal(typeof visible.items[0]?.readAt, 'string')

  const hidden = handlerFor(notifications, { subjectId: 'user-a', tenantId: 'ten_2' })
  const hiddenList = (await (await hidden(new Request('http://notivora.local/notivora/inbox'))).json()) as {
    items: Array<{ readAt: string | null }>
  }
  assert.equal(hiddenList.items[0]?.readAt, null)
})

test('inbox without authenticate is 401 and a throw is 401', async () => {
  const notifications = await ready()
  const missing = handlerFor(notifications, null)
  const unauthenticated = await missing(new Request('http://notivora.local/notivora/inbox'))
  assert.equal(unauthenticated.status, 401)
  assert.equal(((await unauthenticated.json()) as { code: string }).code, 'UNAUTHENTICATED')

  const throwing = handlerFor(notifications, null, true)
  const thrown = await throwing(new Request('http://notivora.local/notivora/inbox'))
  assert.equal(thrown.status, 401)
})

test('query subjectId of someone else does not change the list', async () => {
  const notifications = await ready()
  await notifications.send({
    idempotencyKey: 'query-a',
    to: { subjectId: 'user-a' },
    category: 'transactional',
    inline: { title: 'Mine' },
  })
  await notifications.send({
    idempotencyKey: 'query-b',
    to: { subjectId: 'user-b' },
    category: 'transactional',
    inline: { title: 'Theirs' },
  })
  const handler = handlerFor(notifications, { subjectId: 'user-a' })
  const response = await handler(new Request('http://notivora.local/notivora/inbox?subjectId=user-b&tenantId=ten_9'))
  const body = (await response.json()) as { items: Array<{ title: string | null }> }
  assert.equal(body.items.length, 1)
  assert.equal(body.items[0]?.title, 'Mine')
})

test('inbox routes are not mounted when in-app is not selected', async () => {
  const notifications = await ready('telegram')
  const handler = handlerFor(notifications, { subjectId: 'user-a' })
  const response = await handler(new Request('http://notivora.local/notivora/inbox'))
  assert.equal(response.status, 404)
})

test('inbox ignores configureScope and a spoofed body subject', async () => {
  const notifications = await ready()
  await notifications.send({
    idempotencyKey: 'member-inbox',
    to: { subjectId: 'user-a' },
    category: 'transactional',
    inline: { title: 'Member' },
  })
  await notifications.send({
    idempotencyKey: 'other-inbox',
    to: { subjectId: 'user-b' },
    category: 'transactional',
    inline: { title: 'Other' },
  })
  const handler = createNotivoraHandler({
    notifications,
    authenticate: async () => ({ subjectId: 'user-a', role: 'member' }),
  })
  const listed = await handler(new Request('http://notivora.local/notivora/inbox'))
  assert.equal(listed.status, 200)
  const body = (await listed.json()) as {
    items: Array<{
      id: string
      notificationId: string
      title: string | null
      body: string | null
      readAt: string | null
      tenantId: string | null
      createdAt: string
    }>
  }
  assert.equal(body.items.length, 1)
  assert.equal(typeof body.items[0]?.id, 'string')
  assert.equal(typeof body.items[0]?.notificationId, 'string')
  assert.equal(body.items[0]?.readAt, null)
  assert.equal(typeof body.items[0]?.createdAt, 'string')

  const marked = await handler(
    new Request('http://notivora.local/notivora/inbox/read-all', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ subjectId: 'user-b', tenantId: 'ten_9' }),
    }),
  )
  assert.equal(marked.status, 200)
  const other = handlerFor(notifications, { subjectId: 'user-b' })
  const otherList = (await (await other(new Request('http://notivora.local/notivora/inbox'))).json()) as {
    items: Array<{ readAt: string | null }>
  }
  assert.equal(otherList.items[0]?.readAt, null)
})

test('inbox lists newest first', async () => {
  let current = new Date('2026-01-01T00:00:00.000Z')
  const clock: Clock = {
    now() {
      return current
    },
  }
  const { client: notifications } = await createNotivoraForTests({ clock })
  await notifications.send({
    idempotencyKey: 'older',
    to: { subjectId: 'user-a' },
    category: 'transactional',
    inline: { title: 'Older' },
  })
  current = new Date('2026-01-01T00:01:00.000Z')
  await notifications.send({
    idempotencyKey: 'newer',
    to: { subjectId: 'user-a' },
    category: 'transactional',
    inline: { title: 'Newer' },
  })
  const handler = handlerFor(notifications, { subjectId: 'user-a' })
  const body = (await (await handler(new Request('http://notivora.local/notivora/inbox'))).json()) as {
    items: Array<{ title: string | null }>
  }
  assert.deepEqual(
    body.items.map((item) => item.title),
    ['Newer', 'Older'],
  )
})

test('install in-app mounts the inbox and a workspace callback sees only that tenant', async () => {
  const notifications = await ready('telegram')
  await notifications.config.setFeatures({
    features: ['in-app'],
    actorSubjectId: 'admin-1',
  })
  await notifications.send({
    idempotencyKey: 'tenant-inbox',
    tenantId: 'ten_1',
    to: { subjectId: 'user-a' },
    category: 'transactional',
    inline: { title: 'Tenant' },
  })
  const tenantHandler = handlerFor(notifications, { subjectId: 'user-a', tenantId: 'ten_1' })
  const visible = await tenantHandler(new Request('http://notivora.local/notivora/inbox'))
  assert.equal(visible.status, 200)
  const visibleBody = (await visible.json()) as { items: Array<{ title: string | null }> }
  assert.deepEqual(
    visibleBody.items.map((item) => item.title),
    ['Tenant'],
  )
  const other = handlerFor(notifications, { subjectId: 'user-a', tenantId: 'ten_2' })
  const hidden = await other(new Request('http://notivora.local/notivora/inbox'))
  assert.equal(hidden.status, 200)
  const hiddenBody = (await hidden.json()) as { items: Array<{ title: string | null }> }
  assert.deepEqual(hiddenBody.items, [])
})

test('mark read of another tenant delivery is 404', async () => {
  const notifications = await ready()
  const sent = await notifications.send({
    idempotencyKey: 'other-tenant-read',
    tenantId: 'ten_2',
    to: { subjectId: 'user-a' },
    category: 'transactional',
    inline: { title: 'Hidden' },
  })
  const handler = handlerFor(notifications, { subjectId: 'user-a', tenantId: 'ten_1' })
  const response = await handler(
    new Request(`http://notivora.local/notivora/inbox/${sent.deliveries[0]?.id}/read`, { method: 'POST' }),
  )
  assert.equal(response.status, 404)
})

test('mark read of a null tenant delivery is 404 for a workspace callback', async () => {
  const notifications = await ready()
  const sent = await notifications.send({
    idempotencyKey: 'null-tenant-read',
    to: { subjectId: 'user-a' },
    category: 'transactional',
    inline: { title: 'Personal' },
  })
  const handler = handlerFor(notifications, { subjectId: 'user-a', tenantId: 'ten_1' })
  const response = await handler(
    new Request(`http://notivora.local/notivora/inbox/${sent.deliveries[0]?.id}/read`, { method: 'POST' }),
  )
  assert.equal(response.status, 404)
  const personal = handlerFor(notifications, { subjectId: 'user-a' })
  const listed = (await (await personal(new Request('http://notivora.local/notivora/inbox'))).json()) as {
    items: Array<{ readAt: string | null }>
  }
  assert.equal(listed.items[0]?.readAt, null)
})

test('read-all leaves a null tenant row unread for a workspace callback', async () => {
  const notifications = await ready()
  await notifications.send({
    idempotencyKey: 'workspace-unread',
    tenantId: 'ten_1',
    to: { subjectId: 'user-a' },
    category: 'transactional',
    inline: { title: 'Workspace' },
  })
  await notifications.send({
    idempotencyKey: 'personal-unread',
    to: { subjectId: 'user-a' },
    category: 'transactional',
    inline: { title: 'Personal' },
  })
  const workspace = handlerFor(notifications, { subjectId: 'user-a', tenantId: 'ten_1' })
  const marked = await workspace(new Request('http://notivora.local/notivora/inbox/read-all', { method: 'POST' }))
  assert.equal(marked.status, 200)
  const personal = handlerFor(notifications, { subjectId: 'user-a' })
  const listed = (await (await personal(new Request('http://notivora.local/notivora/inbox'))).json()) as {
    items: Array<{ title: string | null; readAt: string | null }>
  }
  const personalRow = listed.items.find((item) => item.title === 'Personal')
  const workspaceRow = listed.items.find((item) => item.title === 'Workspace')
  assert.equal(personalRow?.readAt, null)
  assert.equal(typeof workspaceRow?.readAt, 'string')
})

test('a custom prefix serves the inbox and health routes', async () => {
  const notifications = await ready()
  await notifications.send({
    idempotencyKey: 'prefix-1',
    to: { subjectId: 'user-a' },
    category: 'transactional',
    inline: { title: 'Prefixed' },
  })
  const handler = createNotivoraHandler({
    notifications,
    prefix: '/alerts',
    authenticate: async () => ({ subjectId: 'user-a' }),
  })
  const health = await handler(new Request('http://notivora.local/alerts/health'))
  assert.equal(health.status, 200)
  const inbox = await handler(new Request('http://notivora.local/alerts/inbox'))
  assert.equal(inbox.status, 200)
  const body = (await inbox.json()) as { items: Array<{ title: string | null }> }
  assert.equal(body.items[0]?.title, 'Prefixed')
})

test('send to in_app throws CHANNEL_NOT_ENABLED when in-app is off', async () => {
  const notifications = await ready('telegram')
  await assert.rejects(
    () =>
      notifications.send({
        idempotencyKey: 'no-inbox',
        to: { subjectId: 'user-a' },
        category: 'transactional',
        channels: ['in_app'],
        inline: { title: 'Nope' },
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'CHANNEL_NOT_ENABLED',
  )
})

test('a future in-app send stays out of the inbox until it is sent', async () => {
  let current = new Date('2026-01-01T00:00:00.000Z')
  const clock: Clock = {
    now() {
      return current
    },
  }
  const { notifications, handler } = await createNotivoraForTests({ clock })
  const sent = await notifications.send({
    idempotencyKey: 'later-inbox',
    to: { subjectId: 'user-a' },
    category: 'product',
    channels: ['in_app'],
    inline: { title: 'Later' },
    sendAt: '2026-01-01T01:00:00.000Z',
  })
  assert.equal(sent.status, 'queued')
  const hidden = await handler(
    new Request('http://notivora.local/notivora/inbox', {
      headers: { 'x-subject-id': 'user-a' },
    }),
  )
  assert.equal(((await hidden.json()) as { items: unknown[] }).items.length, 0)
  const queuedRead = await handler(
    new Request(`http://notivora.local/notivora/inbox/${sent.deliveries[0]?.id}/read`, {
      method: 'POST',
      headers: { 'x-subject-id': 'user-a' },
    }),
  )
  assert.equal(queuedRead.status, 404)

  current = new Date('2026-01-01T01:00:00.000Z')
  await notifications.dispatch()
  const visible = await handler(
    new Request('http://notivora.local/notivora/inbox', {
      headers: { 'x-subject-id': 'user-a' },
    }),
  )
  const body = (await visible.json()) as { items: Array<{ title: string | null }> }
  assert.equal(body.items.length, 1)
  assert.equal(body.items[0]?.title, 'Later')
})

test('health still skips authenticate when inbox is mounted', async () => {
  const notifications = await ready()
  const handler = handlerFor(notifications, null)
  const response = await handler(new Request('http://notivora.local/notivora/health'))
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { ok: true })
})
