import assert from 'node:assert/strict'
import { createNotivoraForTests } from '../../packages/notivora/dist/testing/index.js'
import { openDriver } from '../../packages/notivora/dist/storage/driver.js'

const members = [
  { subjectId: 'user-owner', role: 'owner' },
  { subjectId: 'user-member-1', role: 'member' },
  { subjectId: 'user-member-2', role: 'member' },
]

const { notifications, databaseUrl } = await createNotivoraForTests({
  features: ['in-app', 'audiences'],
  resolveTenantRecipients: async () => members,
})

const sent = await notifications.send({
  idempotencyKey: 'workspace-fanout:recipe',
  actorSubjectId: 'user-owner',
  tenantId: 'tenant-1',
  audience: { roles: ['owner', 'member'], exceptActor: true },
  category: 'product',
  inline: { title: 'Shared', body: 'A workspace event' },
})

assert.equal(sent.deliveries.length, 2)
assert.deepEqual(
  sent.deliveries.map((delivery) => delivery.subjectId).sort(),
  ['user-member-1', 'user-member-2'],
)

const replay = await notifications.send({
  idempotencyKey: 'workspace-fanout:recipe',
  actorSubjectId: 'user-owner',
  tenantId: 'tenant-1',
  audience: { roles: ['owner', 'member'], exceptActor: true },
  category: 'product',
  inline: { title: 'Shared', body: 'A workspace event' },
})
assert.equal(replay.notificationId, sent.notificationId)
assert.equal(replay.deliveries.length, 2)

const driver = await openDriver(databaseUrl)
try {
  const notificationsRows = await driver.all('SELECT id FROM notivora_notifications')
  const deliveries = await driver.all('SELECT id FROM notivora_deliveries')
  assert.equal(notificationsRows.length, 1)
  assert.equal(deliveries.length, 2)
} finally {
  await driver.close()
}

console.log('workspace-fanout: ok')
