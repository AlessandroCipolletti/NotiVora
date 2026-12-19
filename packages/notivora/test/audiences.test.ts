import assert from 'node:assert/strict'
import test from 'node:test'
import type { Clock } from '../dist/clock.js'
import { createNotivora } from '../dist/server/index.js'
import { createNotivoraForTests } from '../dist/testing/index.js'
import { openDriver, sqliteMemoryUrl } from '../dist/storage/driver.js'
import type { TenantRecipient } from '../dist/types/index.js'

const MEMBERS: TenantRecipient[] = [
  { subjectId: 'user-owner', role: 'owner', email: 'owner@example.com' },
  { subjectId: 'user-member-1', role: 'member', email: 'member1@example.com' },
  { subjectId: 'user-member-2', role: 'member', email: 'member2@example.com' },
]

function createClock(start = '2026-01-01T00:00:00.000Z'): Clock {
  const current = new Date(start)
  return {
    now() {
      return current
    },
  }
}

async function counts(databaseUrl: string): Promise<{ notifications: number; deliveries: number }> {
  const driver = await openDriver(databaseUrl)
  try {
    const notifications = await driver.all<{ id: string }>('SELECT id FROM notivora_notifications')
    const deliveries = await driver.all<{ id: string }>('SELECT id FROM notivora_deliveries')
    return { notifications: notifications.length, deliveries: deliveries.length }
  } finally {
    await driver.close()
  }
}

test('roles fan-out skips the actor and creates one delivery per remaining person', async () => {
  let hookCalls = 0
  const { notifications, databaseUrl } = await createNotivoraForTests({
    features: ['in-app', 'audiences'],
    resolveTenantRecipients: async () => {
      hookCalls += 1
      return MEMBERS
    },
  })
  const sent = await notifications.send({
    idempotencyKey: 'workspace:event-1',
    actorSubjectId: 'user-owner',
    tenantId: 'tenant-1',
    audience: { roles: ['owner', 'member'], exceptActor: true },
    category: 'product',
    inline: { title: 'Shared', body: 'A file is ready' },
  })
  assert.equal(hookCalls, 1)
  assert.equal(sent.deliveries.length, 2)
  assert.deepEqual(
    sent.deliveries.map((delivery) => delivery.subjectId).sort(),
    ['user-member-1', 'user-member-2'],
  )
  assert.equal(sent.deliveries.every((delivery) => delivery.channel === 'in_app'), true)
  assert.equal((await counts(databaseUrl)).notifications, 1)
})

test('exceptActor defaults to true', async () => {
  const { notifications } = await createNotivoraForTests({
    features: ['in-app', 'audiences'],
    resolveTenantRecipients: async () => MEMBERS,
  })
  const sent = await notifications.send({
    idempotencyKey: 'workspace:default-actor',
    actorSubjectId: 'user-owner',
    tenantId: 'tenant-1',
    audience: { roles: ['owner', 'member'] },
    category: 'product',
    inline: { title: 'Shared' },
  })
  assert.equal(sent.deliveries.some((delivery) => delivery.subjectId === 'user-owner'), false)
  assert.equal(sent.deliveries.length, 2)
})

test('exceptActor false keeps the actor', async () => {
  const { notifications } = await createNotivoraForTests({
    features: ['in-app', 'audiences'],
    resolveTenantRecipients: async () => MEMBERS,
  })
  const sent = await notifications.send({
    idempotencyKey: 'workspace:keep-actor',
    actorSubjectId: 'user-owner',
    tenantId: 'tenant-1',
    audience: { roles: ['owner', 'member'], exceptActor: false },
    category: 'product',
    inline: { title: 'Shared' },
  })
  assert.equal(sent.deliveries.length, 3)
})

test('a founder role is not treated as owner', async () => {
  const { notifications } = await createNotivoraForTests({
    features: ['in-app', 'audiences'],
    resolveTenantRecipients: async () => [
      { subjectId: 'user-founder', role: 'founder' },
      { subjectId: 'user-owner', role: 'owner' },
    ],
  })
  const sent = await notifications.send({
    idempotencyKey: 'workspace:founder',
    tenantId: 'tenant-1',
    audience: { roles: ['owner'], exceptActor: false },
    category: 'product',
    inline: { title: 'Owners' },
  })
  assert.deepEqual(
    sent.deliveries.map((delivery) => delivery.subjectId),
    ['user-owner'],
  )
})

test('the cap counts remaining people after actor exclusion', async () => {
  const { notifications } = await createNotivoraForTests({
    features: ['in-app', 'audiences'],
    audiences: { maxRecipients: 2 },
    resolveTenantRecipients: async () => MEMBERS,
  })
  const sent = await notifications.send({
    idempotencyKey: 'workspace:cap-after-actor',
    actorSubjectId: 'user-owner',
    tenantId: 'tenant-1',
    audience: { roles: ['owner', 'member'], exceptActor: true },
    category: 'product',
    inline: { title: 'Shared' },
  })
  assert.equal(sent.deliveries.length, 2)
})

test('a cap of 2 with three remaining people throws and inserts nothing', async () => {
  const { notifications, databaseUrl } = await createNotivoraForTests({
    features: ['in-app', 'audiences'],
    audiences: { maxRecipients: 2 },
    resolveTenantRecipients: async () => MEMBERS,
  })
  await assert.rejects(
    () =>
      notifications.send({
        idempotencyKey: 'workspace:too-large',
        tenantId: 'tenant-1',
        audience: { roles: ['owner', 'member'], exceptActor: false },
        category: 'product',
        inline: { title: 'Shared' },
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'AUDIENCE_TOO_LARGE',
  )
  assert.deepEqual(await counts(databaseUrl), { notifications: 0, deliveries: 0 })
})

test('the default cap of 100 rejects 101 remaining people and inserts nothing', async () => {
  const { notifications, databaseUrl } = await createNotivoraForTests({
    features: ['in-app', 'audiences'],
  })
  const subjectIds = Array.from({ length: 101 }, (_, index) => `user-${index}`)
  await assert.rejects(
    () =>
      notifications.send({
        idempotencyKey: 'workspace:default-cap',
        audience: { subjectIds, exceptActor: false },
        category: 'product',
        inline: { title: 'Shared' },
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'AUDIENCE_TOO_LARGE',
  )
  assert.deepEqual(await counts(databaseUrl), { notifications: 0, deliveries: 0 })
})

test('explicit subjectIds does not call the resolver', async () => {
  let hookCalls = 0
  const { notifications } = await createNotivoraForTests({
    features: ['in-app', 'audiences'],
    resolveTenantRecipients: async () => {
      hookCalls += 1
      return MEMBERS
    },
  })
  const sent = await notifications.send({
    idempotencyKey: 'workspace:explicit',
    actorSubjectId: 'user-owner',
    tenantId: 'tenant-1',
    audience: { subjectIds: ['user-owner', 'user-member-1'], exceptActor: true },
    category: 'product',
    inline: { title: 'Direct' },
  })
  assert.equal(hookCalls, 0)
  assert.equal(sent.deliveries.length, 1)
  assert.equal(sent.deliveries[0]?.subjectId, 'user-member-1')
})

test('roles without resolveTenantRecipients throws RECIPIENT_RESOLVER_MISSING before insert', async () => {
  const { notifications, databaseUrl } = await createNotivoraForTests({
    features: ['in-app', 'audiences'],
  })
  await assert.rejects(
    () =>
      notifications.send({
        idempotencyKey: 'workspace:missing-hook',
        tenantId: 'tenant-1',
        audience: { roles: ['owner'] },
        category: 'product',
        inline: { title: 'Shared' },
      }),
    (error: unknown) =>
      error instanceof Error && 'code' in error && error.code === 'RECIPIENT_RESOLVER_MISSING',
  )
  assert.deepEqual(await counts(databaseUrl), { notifications: 0, deliveries: 0 })
})

test('replay does not double the delivery count', async () => {
  const { notifications, databaseUrl } = await createNotivoraForTests({
    features: ['in-app', 'audiences'],
    resolveTenantRecipients: async () => MEMBERS,
  })
  const input = {
    idempotencyKey: 'workspace:replay',
    actorSubjectId: 'user-owner',
    tenantId: 'tenant-1',
    audience: { roles: ['owner', 'member'], exceptActor: true },
    category: 'product' as const,
    inline: { title: 'Shared' },
  }
  const first = await notifications.send(input)
  const replay = await notifications.send(input)
  assert.equal(replay.notificationId, first.notificationId)
  assert.equal(replay.deliveries.length, 2)
  assert.deepEqual(await counts(databaseUrl), { notifications: 1, deliveries: 2 })
})

test('to and audience together throw AUDIENCE_AND_TO', async () => {
  const { notifications, databaseUrl } = await createNotivoraForTests({
    features: ['in-app', 'audiences'],
  })
  await assert.rejects(
    () =>
      notifications.send({
        idempotencyKey: 'workspace:both',
        to: { subjectId: 'user-1' },
        audience: { subjectIds: ['user-2'] },
        category: 'product',
        inline: { title: 'Shared' },
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'AUDIENCE_AND_TO',
  )
  assert.deepEqual(await counts(databaseUrl), { notifications: 0, deliveries: 0 })
})

test('expectsReply with two remaining people throws REPLY_REQUIRES_SINGLE_RECIPIENT', async () => {
  const { notifications, databaseUrl } = await createNotivoraForTests({
    features: ['in-app', 'audiences', 'replies'],
    resolveTenantRecipients: async () => MEMBERS,
  })
  await assert.rejects(
    () =>
      notifications.send({
        idempotencyKey: 'workspace:reply',
        actorSubjectId: 'user-owner',
        tenantId: 'tenant-1',
        audience: { roles: ['owner', 'member'], exceptActor: true },
        category: 'product',
        inline: { title: 'Shared' },
        expectsReply: true,
      }),
    (error: unknown) =>
      error instanceof Error && 'code' in error && error.code === 'REPLY_REQUIRES_SINGLE_RECIPIENT',
  )
  assert.deepEqual(await counts(databaseUrl), { notifications: 0, deliveries: 0 })
})

test('one opted-out person does not drop the others', async () => {
  const { notifications, handler } = await createNotivoraForTests({
    features: ['in-app', 'audiences', 'preferences'],
    resolveTenantRecipients: async () => MEMBERS,
  })
  const put = await handler(
    new Request('http://notivora.local/notivora/preferences', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'x-subject-id': 'user-member-1' },
      body: JSON.stringify({ category: 'product', channel: 'in_app', state: 'opted_out' }),
    }),
  )
  assert.equal(put.status, 200)
  const sent = await notifications.send({
    idempotencyKey: 'workspace:prefs',
    actorSubjectId: 'user-owner',
    tenantId: 'tenant-1',
    audience: { roles: ['owner', 'member'], exceptActor: true },
    category: 'product',
    inline: { title: 'Shared' },
  })
  assert.deepEqual(
    sent.deliveries.map((delivery) => delivery.subjectId),
    ['user-member-2'],
  )
})

test('email fan-out delivers each person their own address', async () => {
  const { notifications, capture } = await createNotivoraForTests({
    features: ['in-app', 'resend', 'audiences', 'preferences'],
    resolveTenantRecipients: async () => MEMBERS,
  })
  const sent = await notifications.send({
    idempotencyKey: 'workspace:email-fanout',
    actorSubjectId: 'user-owner',
    tenantId: 'tenant-1',
    audience: { roles: ['owner', 'member'], exceptActor: true },
    category: 'transactional',
    channels: ['email'],
    inline: { title: 'Mail', body: 'Hello' },
  })
  assert.equal(sent.deliveries.length, 2)
  assert.deepEqual(
    capture.messages.map((message) => message.to.email).sort(),
    ['member1@example.com', 'member2@example.com'],
  )
  assert.equal(
    capture.messages.every((message) => message.to.email !== 'owner@example.com'),
    true,
  )
})

test('a missing email marks ADDRESS_MISSING for that person and still notifies the others', async () => {
  const { notifications, capture, databaseUrl } = await createNotivoraForTests({
    features: ['resend', 'audiences'],
    resolveRecipient: async (subjectId) =>
      subjectId === 'user-b' ? { subjectId, email: 'b@example.com' } : { subjectId },
  })
  const sent = await notifications.send({
    idempotencyKey: 'workspace:missing-email',
    audience: { subjectIds: ['user-a', 'user-b'], exceptActor: false },
    category: 'transactional',
    channels: ['email'],
    inline: { title: 'Mail', body: 'Hello' },
  })
  const missing = sent.deliveries.find((delivery) => delivery.subjectId === 'user-a')
  const delivered = sent.deliveries.find((delivery) => delivery.subjectId === 'user-b')
  assert.equal(missing?.status, 'failed')
  assert.equal(delivered?.status, 'sent')
  assert.equal(capture.messages.length, 1)
  assert.equal(capture.messages[0]?.to.email, 'b@example.com')
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ last_error_code: string | null }>(
      'SELECT last_error_code FROM notivora_deliveries WHERE id = ?',
      [missing!.id],
    )
    assert.equal(row?.last_error_code, 'ADDRESS_MISSING')
  } finally {
    await driver.close()
  }
})

test('subjectIds wins over roles and does not call the resolver', async () => {
  let hookCalls = 0
  const { notifications } = await createNotivoraForTests({
    features: ['in-app', 'audiences'],
    resolveTenantRecipients: async () => {
      hookCalls += 1
      return MEMBERS
    },
  })
  const sent = await notifications.send({
    idempotencyKey: 'workspace:ids-win',
    audience: { roles: ['owner'], subjectIds: ['user-member-2'], exceptActor: false },
    category: 'product',
    inline: { title: 'Direct' },
  })
  assert.equal(hookCalls, 0)
  assert.deepEqual(
    sent.deliveries.map((delivery) => delivery.subjectId),
    ['user-member-2'],
  )
})

test('actor exclusion that leaves nobody stores a suppressed notification', async () => {
  const { notifications, databaseUrl } = await createNotivoraForTests({
    features: ['in-app', 'audiences'],
  })
  const first = await notifications.send({
    idempotencyKey: 'workspace:only-actor',
    actorSubjectId: 'user-owner',
    audience: { subjectIds: ['user-owner'] },
    category: 'product',
    inline: { title: 'Self' },
  })
  assert.equal(first.status, 'suppressed')
  assert.equal(first.deliveries.length, 0)
  const replay = await notifications.send({
    idempotencyKey: 'workspace:only-actor',
    actorSubjectId: 'user-owner',
    audience: { subjectIds: ['user-owner'] },
    category: 'product',
    inline: { title: 'Self' },
  })
  assert.equal(replay.notificationId, first.notificationId)
  assert.deepEqual(await counts(databaseUrl), { notifications: 1, deliveries: 0 })
})

test('expectsReply succeeds when actor exclusion leaves one person', async () => {
  const { notifications } = await createNotivoraForTests({
    features: ['in-app', 'audiences', 'replies'],
  })
  const sent = await notifications.send({
    idempotencyKey: 'workspace:reply-one',
    actorSubjectId: 'user-owner',
    audience: { subjectIds: ['user-owner', 'user-member-1'] },
    category: 'product',
    inline: { title: 'Ask' },
    expectsReply: true,
  })
  assert.equal(sent.deliveries.length, 1)
  assert.equal(sent.deliveries[0]?.subjectId, 'user-member-1')
})

test('fan-out inbox rows stay per subject', async () => {
  const { notifications, handler } = await createNotivoraForTests({
    features: ['in-app', 'audiences'],
    resolveTenantRecipients: async () => MEMBERS,
  })
  await notifications.send({
    idempotencyKey: 'workspace:inbox',
    actorSubjectId: 'user-owner',
    tenantId: 'tenant-1',
    audience: { roles: ['owner', 'member'], exceptActor: true },
    category: 'product',
    inline: { title: 'Shared', body: 'Hello' },
  })
  const first = await handler(
    new Request('http://notivora.local/notivora/inbox', {
      headers: { 'x-subject-id': 'user-member-1', 'x-tenant-id': 'tenant-1' },
    }),
  )
  const second = await handler(
    new Request('http://notivora.local/notivora/inbox', {
      headers: { 'x-subject-id': 'user-member-2', 'x-tenant-id': 'tenant-1' },
    }),
  )
  const actor = await handler(
    new Request('http://notivora.local/notivora/inbox', {
      headers: { 'x-subject-id': 'user-owner', 'x-tenant-id': 'tenant-1' },
    }),
  )
  assert.equal(((await first.json()) as { items: unknown[] }).items.length, 1)
  assert.equal(((await second.json()) as { items: unknown[] }).items.length, 1)
  assert.equal(((await actor.json()) as { items: unknown[] }).items.length, 0)
})

test('email fan-out writes a distinct unsubscribe header per person', async () => {
  const { notifications, capture } = await createNotivoraForTests({
    features: ['resend', 'audiences', 'preferences'],
    resolveTenantRecipients: async () => MEMBERS,
  })
  await notifications.send({
    idempotencyKey: 'workspace:unsub',
    actorSubjectId: 'user-owner',
    tenantId: 'tenant-1',
    audience: { roles: ['member'], exceptActor: false },
    category: 'transactional',
    channels: ['email'],
    inline: { title: 'Mail', body: 'Hello' },
  })
  const headers = capture.messages.map((message) => message.headers?.['List-Unsubscribe'])
  assert.equal(headers.length, 2)
  assert.equal(typeof headers[0], 'string')
  assert.equal(typeof headers[1], 'string')
  assert.notEqual(headers[0], headers[1])
})

test('revokeUndelivered leaves another tenant and another subject alone', async () => {
  const clock = createClock()
  const { notifications, databaseUrl } = await createNotivoraForTests({
    features: ['in-app', 'audiences'],
    clock,
  })
  const otherTenant = await notifications.send({
    idempotencyKey: 'workspace:other-tenant',
    tenantId: 'tenant-2',
    audience: { subjectIds: ['user-member-1'], exceptActor: false },
    category: 'product',
    inline: { title: 'Later' },
    sendAt: '2026-01-02T00:00:00.000Z',
  })
  const otherSubject = await notifications.send({
    idempotencyKey: 'workspace:other-subject',
    tenantId: 'tenant-1',
    audience: { subjectIds: ['user-member-2'], exceptActor: false },
    category: 'product',
    inline: { title: 'Later' },
    sendAt: '2026-01-02T00:00:00.000Z',
  })
  await notifications.revokeUndelivered({ tenantId: 'tenant-1', subjectId: 'user-member-1' })
  const driver = await openDriver(databaseUrl)
  try {
    const rows = await driver.all<{ id: string; status: string }>(
      'SELECT id, status FROM notivora_deliveries',
    )
    const byId = new Map(rows.map((row) => [row.id, row.status]))
    assert.equal(byId.get(otherTenant.deliveries[0]!.id), 'queued')
    assert.equal(byId.get(otherSubject.deliveries[0]!.id), 'queued')
  } finally {
    await driver.close()
  }
})

test('revokeUndelivered cancels a queued row and leaves a sent row', async () => {
  const clock = createClock()
  const { notifications, databaseUrl, handler } = await createNotivoraForTests({
    features: ['in-app', 'resend', 'audiences'],
    clock,
  })
  const queued = await notifications.send({
    idempotencyKey: 'workspace:queued',
    tenantId: 'tenant-1',
    audience: { subjectIds: ['user-member-1'], exceptActor: false },
    category: 'product',
    inline: { title: 'Later' },
    sendAt: '2026-01-02T00:00:00.000Z',
  })
  const sent = await notifications.send({
    idempotencyKey: 'workspace:sent-mail',
    tenantId: 'tenant-1',
    to: { subjectId: 'user-member-1', email: 'member1@example.com' },
    category: 'transactional',
    channels: ['email'],
    inline: { title: 'Mail', body: 'Hello' },
  })
  assert.equal(queued.deliveries[0]?.status, 'queued')
  assert.equal(sent.deliveries[0]?.status, 'sent')

  const unread = await notifications.send({
    idempotencyKey: 'workspace:unread',
    tenantId: 'tenant-1',
    to: { subjectId: 'user-member-1' },
    category: 'product',
    inline: { title: 'Inbox' },
  })
  assert.equal(unread.deliveries[0]?.status, 'sent')
  const before = await handler(
    new Request('http://notivora.local/notivora/inbox', {
      headers: { 'x-subject-id': 'user-member-1', 'x-tenant-id': 'tenant-1' },
    }),
  )
  const beforeBody = (await before.json()) as { items: Array<{ id: string }> }
  assert.equal(beforeBody.items.length, 1)

  const revoked = await notifications.revokeUndelivered({
    tenantId: 'tenant-1',
    subjectId: 'user-member-1',
  })
  assert.equal(revoked.cancelled >= 2, true)

  const driver = await openDriver(databaseUrl)
  try {
    const rows = await driver.all<{ id: string; status: string; channel: string }>(
      'SELECT id, status, channel FROM notivora_deliveries ORDER BY created_at, id',
    )
    const byId = new Map(rows.map((row) => [row.id, row]))
    assert.equal(byId.get(queued.deliveries[0]!.id)?.status, 'cancelled')
    assert.equal(byId.get(sent.deliveries[0]!.id)?.status, 'sent')
    assert.equal(byId.get(unread.deliveries[0]!.id)?.status, 'cancelled')
  } finally {
    await driver.close()
  }

  const after = await handler(
    new Request('http://notivora.local/notivora/inbox', {
      headers: { 'x-subject-id': 'user-member-1', 'x-tenant-id': 'tenant-1' },
    }),
  )
  const afterBody = (await after.json()) as { items: unknown[] }
  assert.equal(afterBody.items.length, 0)
})

test('revokeUndelivered throws FEATURE_NOT_ENABLED when audiences is off', async () => {
  const { notifications } = await createNotivoraForTests({ features: 'inbox' })
  await assert.rejects(
    () => notifications.revokeUndelivered({ tenantId: 'tenant-1', subjectId: 'user-1' }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'FEATURE_NOT_ENABLED',
  )
})

test('a read in-app row stays sent after revoke', async () => {
  const { notifications, handler, databaseUrl } = await createNotivoraForTests({
    features: ['in-app', 'audiences'],
  })
  const sent = await notifications.send({
    idempotencyKey: 'workspace:read',
    tenantId: 'tenant-1',
    to: { subjectId: 'user-member-1' },
    category: 'product',
    inline: { title: 'Inbox' },
  })
  const read = await handler(
    new Request(`http://notivora.local/notivora/inbox/${sent.deliveries[0]!.id}/read`, {
      method: 'POST',
      headers: { 'x-subject-id': 'user-member-1', 'x-tenant-id': 'tenant-1' },
    }),
  )
  assert.equal(read.status, 200)
  await notifications.revokeUndelivered({ tenantId: 'tenant-1', subjectId: 'user-member-1' })
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ status: string; read_at: string | null }>(
      'SELECT status, read_at FROM notivora_deliveries WHERE id = ?',
      [sent.deliveries[0]!.id],
    )
    assert.equal(row?.status, 'sent')
    assert.equal(typeof row?.read_at, 'string')
  } finally {
    await driver.close()
  }
})

test('runtimeConfig false hides revokeUndelivered when audiences is off', () => {
  const client = createNotivora({
    databaseUrl: 'sqlite::memory:',
    features: 'inbox',
    runtimeConfig: false,
  }) as unknown as Record<string, unknown>
  assert.throws(
    () => client.revokeUndelivered,
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'FEATURE_NOT_ENABLED',
  )
})

test('audience send throws FEATURE_NOT_ENABLED when audiences is off', async () => {
  const databaseUrl = sqliteMemoryUrl(`audiences-off-${Date.now()}`)
  const notifications = createNotivora({ databaseUrl, features: 'inbox' })
  await notifications.migrate()
  await assert.rejects(
    () =>
      notifications.send({
        idempotencyKey: 'workspace:off',
        audience: { subjectIds: ['user-1'] },
        category: 'product',
        inline: { title: 'Shared' },
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'FEATURE_NOT_ENABLED',
  )
})
