import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  actorNotice,
  bindAuthvoraMemberRemoved,
  isNotivoraError,
  payvoraOwnerNotice,
} from '../dist/types/index.js'
import {
  actorNotice as actorNoticeFromServer,
  bindAuthvoraMemberRemoved as bindAuthvoraMemberRemovedFromServer,
  payvoraOwnerNotice as payvoraOwnerNoticeFromServer,
} from '../dist/server/index.js'
import { createNotivoraForTests } from '../dist/testing/index.js'
import { openDriver } from '../dist/storage/driver.js'

const MEMBERS = [
  { subjectId: 'user-owner', role: 'owner' },
  { subjectId: 'user-member-1', role: 'member' },
  { subjectId: 'user-member-2', role: 'member' },
]

test('payvoraOwnerNotice returns an owner audience and does not send', () => {
  assert.deepEqual(payvoraOwnerNotice('acct-1'), {
    tenantId: 'acct-1',
    audience: { roles: ['owner'], exceptActor: true },
    category: 'transactional',
  })
})

test('actorNotice returns a single recipient when shared is false', () => {
  assert.deepEqual(actorNotice({ subjectId: 'user-1', tenantId: 'tenant-1', shared: false }), {
    to: { subjectId: 'user-1' },
    tenantId: 'tenant-1',
    category: 'product',
  })
})

test('actorNotice returns a tenant audience when shared is true', () => {
  assert.deepEqual(actorNotice({ subjectId: 'user-1', tenantId: 'tenant-1', shared: true }), {
    actorSubjectId: 'user-1',
    tenantId: 'tenant-1',
    audience: { roles: ['owner', 'member'], exceptActor: true },
    category: 'product',
  })
})

test('owner-only fan-out skips a member role', async () => {
  const { notifications } = await createNotivoraForTests({
    features: ['in-app', 'audiences'],
    resolveTenantRecipients: async () => MEMBERS,
  })
  const sent = await notifications.send({
    ...payvoraOwnerNotice('tenant-1'),
    idempotencyKey: 'payvora:invoice-paid:inv_1',
    inline: { title: 'Invoice paid' },
  })
  assert.deepEqual(
    sent.deliveries.map((delivery) => delivery.subjectId),
    ['user-owner'],
  )
})

test('shared false creates one delivery', async () => {
  const { notifications } = await createNotivoraForTests({
    features: ['in-app', 'audiences'],
    resolveTenantRecipients: async () => MEMBERS,
  })
  const sent = await notifications.send({
    ...actorNotice({ subjectId: 'user-member-1', tenantId: 'tenant-1', shared: false }),
    idempotencyKey: 'filevora:file-ready:file_1',
    inline: { title: 'File ready' },
  })
  assert.equal(sent.deliveries.length, 1)
  assert.equal(sent.deliveries[0]?.subjectId, 'user-member-1')
})

test('shared true fans out and skips the actor', async () => {
  const { notifications } = await createNotivoraForTests({
    features: ['in-app', 'audiences'],
    resolveTenantRecipients: async () => MEMBERS,
  })
  const sent = await notifications.send({
    ...actorNotice({ subjectId: 'user-member-1', tenantId: 'tenant-1', shared: true }),
    idempotencyKey: 'filevora:file-ready:file_shared',
    inline: { title: 'File ready' },
  })
  assert.deepEqual(
    sent.deliveries.map((delivery) => delivery.subjectId).sort(),
    ['user-member-2', 'user-owner'],
  )
})

test('payvoraOwnerNotice skips an owner actor when the host passes actorSubjectId', async () => {
  const { notifications } = await createNotivoraForTests({
    features: ['in-app', 'audiences'],
    resolveTenantRecipients: async () => [
      { subjectId: 'user-owner-1', role: 'owner' },
      { subjectId: 'user-owner-2', role: 'owner' },
      { subjectId: 'user-member-1', role: 'member' },
    ],
  })
  const sent = await notifications.send({
    ...payvoraOwnerNotice('tenant-1'),
    actorSubjectId: 'user-owner-1',
    idempotencyKey: 'payvora:payment-failed:pay_1',
    inline: { title: 'Payment failed' },
  })
  assert.deepEqual(
    sent.deliveries.map((delivery) => delivery.subjectId),
    ['user-owner-2'],
  )
})

test('bindAuthvoraMemberRemoved revokes undelivered work for that user', async () => {
  const { notifications, databaseUrl } = await createNotivoraForTests({
    features: ['in-app', 'resend', 'audiences'],
    clock: {
      now() {
        return new Date('2026-01-01T00:00:00.000Z')
      },
    },
  })
  const queued = await notifications.send({
    idempotencyKey: 'member-removed:queued',
    tenantId: 'tenant-1',
    to: { subjectId: 'user-member-1' },
    category: 'product',
    inline: { title: 'Later' },
    sendAt: '2026-01-02T00:00:00.000Z',
  })
  const sent = await notifications.send({
    idempotencyKey: 'member-removed:sent',
    tenantId: 'tenant-1',
    to: { subjectId: 'user-member-1', email: 'member1@example.com' },
    category: 'transactional',
    channels: ['email'],
    inline: { title: 'Mail', body: 'Hello' },
  })
  const onMemberRemoved = bindAuthvoraMemberRemoved(notifications)
  await onMemberRemoved({ tenantId: 'tenant-1', userId: 'user-member-1' })
  const driver = await openDriver(databaseUrl)
  try {
    const queuedRow = await driver.get<{ status: string }>(
      'SELECT status FROM notivora_deliveries WHERE id = ?',
      [queued.deliveries[0]!.id],
    )
    const sentRow = await driver.get<{ status: string }>(
      'SELECT status FROM notivora_deliveries WHERE id = ?',
      [sent.deliveries[0]!.id],
    )
    assert.equal(queuedRow?.status, 'cancelled')
    assert.equal(sentRow?.status, 'sent')
  } finally {
    await driver.close()
  }
})

test('blank helper ids throw INVALID_INPUT', async () => {
  assert.throws(
    () => payvoraOwnerNotice('  '),
    (error: unknown) => isNotivoraError(error) && error.code === 'INVALID_INPUT',
  )
  assert.throws(
    () => actorNotice({ subjectId: '', tenantId: 'tenant-1', shared: false }),
    (error: unknown) => isNotivoraError(error) && error.code === 'INVALID_INPUT',
  )
  const onMemberRemoved = bindAuthvoraMemberRemoved({
    async revokeUndelivered() {
      throw new Error('revoke should not run')
    },
  })
  await assert.rejects(
    () => onMemberRemoved({ tenantId: 'tenant-1', userId: ' ' }),
    (error: unknown) => isNotivoraError(error) && error.code === 'INVALID_INPUT',
  )
})

test('helpers trim ids', () => {
  assert.equal(payvoraOwnerNotice('  acct-1  ').tenantId, 'acct-1')
  assert.deepEqual(actorNotice({ subjectId: ' user-1 ', tenantId: ' tenant-1 ', shared: false }), {
    to: { subjectId: 'user-1' },
    tenantId: 'tenant-1',
    category: 'product',
  })
})

test('payvoraOwnerNotice skips a founder role that was not mapped to owner', async () => {
  const { notifications } = await createNotivoraForTests({
    features: ['in-app', 'audiences'],
    resolveTenantRecipients: async () => [
      { subjectId: 'user-founder', role: 'founder' },
      { subjectId: 'user-owner', role: 'owner' },
    ],
  })
  const sent = await notifications.send({
    ...payvoraOwnerNotice('tenant-1'),
    idempotencyKey: 'payvora:invoice-paid:founder',
    inline: { title: 'Invoice paid' },
  })
  assert.deepEqual(
    sent.deliveries.map((delivery) => delivery.subjectId),
    ['user-owner'],
  )
})

test('payvoraOwnerNotice send throws FEATURE_NOT_ENABLED when audiences is off', async () => {
  const { notifications } = await createNotivoraForTests({
    features: ['in-app'],
    resolveTenantRecipients: async () => MEMBERS,
  })
  await assert.rejects(
    () =>
      notifications.send({
        ...payvoraOwnerNotice('tenant-1'),
        idempotencyKey: 'payvora:invoice-paid:no-audiences',
        inline: { title: 'Invoice paid' },
      }),
    (error: unknown) => isNotivoraError(error) && error.code === 'FEATURE_NOT_ENABLED',
  )
})

test('shared true throws FEATURE_NOT_ENABLED when audiences is off', async () => {
  const { notifications } = await createNotivoraForTests({
    features: ['in-app'],
    resolveTenantRecipients: async () => MEMBERS,
  })
  await assert.rejects(
    () =>
      notifications.send({
        ...actorNotice({ subjectId: 'user-member-1', tenantId: 'tenant-1', shared: true }),
        idempotencyKey: 'filevora:file-ready:no-audiences',
        inline: { title: 'File ready' },
      }),
    (error: unknown) => isNotivoraError(error) && error.code === 'FEATURE_NOT_ENABLED',
  )
})

test('shared false still sends when audiences is off', async () => {
  const { notifications } = await createNotivoraForTests({ features: ['in-app'] })
  const sent = await notifications.send({
    ...actorNotice({ subjectId: 'user-member-1', tenantId: 'tenant-1', shared: false }),
    idempotencyKey: 'filevora:file-ready:inbox',
    inline: { title: 'File ready' },
  })
  assert.equal(sent.deliveries.length, 1)
  assert.equal(sent.deliveries[0]?.subjectId, 'user-member-1')
})

test('bindAuthvoraMemberRemoved throws FEATURE_NOT_ENABLED when audiences is off', async () => {
  const { notifications } = await createNotivoraForTests({ features: ['in-app'] })
  const onMemberRemoved = bindAuthvoraMemberRemoved(notifications)
  await assert.rejects(
    () => onMemberRemoved({ tenantId: 'tenant-1', userId: 'user-member-1' }),
    (error: unknown) => isNotivoraError(error) && error.code === 'FEATURE_NOT_ENABLED',
  )
})

test('notivora/types and notivora/server export the sibling notice helpers', async () => {
  const types = await import('../dist/types/index.js')
  assert.equal(typeof types.bindAuthvoraMemberRemoved, 'function')
  assert.equal(typeof types.payvoraOwnerNotice, 'function')
  assert.equal(typeof types.actorNotice, 'function')
  assert.equal(typeof bindAuthvoraMemberRemovedFromServer, 'function')
  assert.equal(typeof payvoraOwnerNoticeFromServer, 'function')
  assert.equal(typeof actorNoticeFromServer, 'function')
})

test('package.json does not depend on sibling packages', () => {
  const pkgPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '../package.json')
  const text = readFileSync(pkgPath, 'utf8')
  for (const name of ['authvora', 'payvora', 'filevora', 'genvora']) {
    assert.equal(text.includes(name), false)
  }
})
