import assert from 'node:assert/strict'
import { payvoraOwnerNotice } from '../../packages/notivora/dist/types/index.js'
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
  ...payvoraOwnerNotice('tenant-1'),
  idempotencyKey: 'payvora-owner-notice:recipe',
  inline: { title: 'Invoice paid', body: 'Thanks' },
})

assert.equal(sent.deliveries.length, 1)
assert.equal(sent.deliveries[0]?.subjectId, 'user-owner')
assert.equal(
  sent.deliveries.some((delivery) => delivery.subjectId.startsWith('user-member')),
  false,
)

console.log('payvora-owner-notice: ok')
