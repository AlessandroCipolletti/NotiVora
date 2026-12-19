import assert from 'node:assert/strict'
import { actorNotice } from '../../packages/notivora/dist/types/index.js'
import { createNotivoraForTests } from '../../packages/notivora/dist/testing/index.js'

const members = [
  { subjectId: 'user-owner', role: 'owner' },
  { subjectId: 'user-member-1', role: 'member' },
  { subjectId: 'user-member-2', role: 'member' },
]

const { notifications } = await createNotivoraForTests({
  features: ['in-app', 'audiences'],
  resolveTenantRecipients: async () => members,
})

const sent = await notifications.send({
  ...actorNotice({ subjectId: 'user-member-1', tenantId: 'tenant-1', shared: false }),
  idempotencyKey: 'actor-notice:recipe',
  inline: { title: 'File ready', body: 'Done' },
})

assert.equal(sent.deliveries.length, 1)
assert.equal(sent.deliveries[0]?.subjectId, 'user-member-1')

const shared = await notifications.send({
  ...actorNotice({ subjectId: 'user-member-1', tenantId: 'tenant-1', shared: true }),
  idempotencyKey: 'actor-notice:recipe-shared',
  inline: { title: 'File ready', body: 'Done' },
})
assert.deepEqual(
  shared.deliveries.map((delivery) => delivery.subjectId).sort(),
  ['user-member-2', 'user-owner'],
)

console.log('actor-notice: ok')
