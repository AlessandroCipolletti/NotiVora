import assert from 'node:assert/strict'
import { createNotivoraForTests } from '../../packages/notivora/dist/testing/index.js'

const members = [
  { subjectId: 'user-owner', role: 'owner', email: 'owner@example.com' },
  { subjectId: 'user-member-1', role: 'member', email: 'member1@example.com' },
]

const { notifications, handler, actions, replies } = await createNotivoraForTests({
  features: 'interactive',
  routing: {
    transactional: { mode: 'fallback', channels: ['email', 'in_app'] },
  },
  resolveTenantRecipients: async () => members,
})

const approved = await notifications.send({
  idempotencyKey: 'interactive-preset:approve',
  actorSubjectId: 'user-member-1',
  tenantId: 'acme',
  audience: { roles: ['owner'] },
  category: 'transactional',
  channels: ['in_app', 'email'],
  inline: { title: 'Approve invoice', body: 'Approve invoice inv_1.' },
  actions: [{ id: 'approve', label: 'Approve' }],
})
assert.deepEqual(
  [...new Set(approved.deliveries.map((delivery) => delivery.subjectId))],
  ['user-owner'],
)
const ownerInbox = await notifications.inbox.list({ subjectId: 'user-owner' })
const token = ownerInbox.items[0]?.body?.match(/\/notivora\/actions\/([A-Za-z0-9_-]+)/)?.[1]
assert.ok(token)
const consumed = await handler(new Request(`http://notivora.local/notivora/actions/${token}`))
assert.equal(consumed.status, 200)
assert.equal(actions.calls.length, 1)
assert.equal(actions.calls[0]?.actionId, 'approve')

const asked = await notifications.send({
  idempotencyKey: 'interactive-preset:confirm',
  to: { subjectId: 'user-1', email: 'a@example.com' },
  category: 'transactional',
  channels: ['in_app', 'email'],
  inline: { title: 'Confirm', body: 'Can you confirm file_1?' },
  expectsReply: true,
})
assert.equal(asked.deliveries.some((delivery) => delivery.channel === 'in_app' && delivery.status === 'sent'), true)
const askedInbox = await notifications.inbox.list({ subjectId: 'user-1' })
const deliveryId = askedInbox.items[0]?.id
assert.ok(deliveryId)
const replied = await handler(
  new Request(`http://notivora.local/notivora/inbox/${deliveryId}/reply`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-subject-id': 'user-1' },
    body: JSON.stringify({ text: 'Confirmed.' }),
  }),
)
assert.equal(replied.status, 200)
assert.equal(replies.calls.length, 1)
assert.equal(replies.calls[0]?.text, 'Confirmed.')

console.log('interactive-preset: ok')
