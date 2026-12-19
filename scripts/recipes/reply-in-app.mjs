import assert from 'node:assert/strict'
import { createNotivoraForTests } from '../../packages/notivora/dist/testing/index.js'

const { notifications, handler, replies } = await createNotivoraForTests({
  features: ['in-app', 'replies'],
})

const sent = await notifications.send({
  idempotencyKey: 'reply-in-app:recipe',
  to: { subjectId: 'user-1' },
  category: 'transactional',
  channels: ['in_app'],
  inline: { title: 'Confirm', body: 'Can you confirm invoice inv_1?' },
  expectsReply: true,
})
assert.equal(sent.status, 'sent')

const inbox = await notifications.inbox.list({ subjectId: 'user-1' })
const deliveryId = inbox.items[0]?.id
assert.ok(deliveryId)

const first = await handler(
  new Request(`http://notivora.local/notivora/inbox/${deliveryId}/reply`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-subject-id': 'user-1' },
    body: JSON.stringify({ text: 'Confirmed.' }),
  }),
)
assert.equal(first.status, 200)
assert.equal(replies.calls.length, 1)
assert.equal(replies.calls[0].notificationId, sent.notificationId)

const second = await handler(
  new Request(`http://notivora.local/notivora/inbox/${deliveryId}/reply`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-subject-id': 'user-1' },
    body: JSON.stringify({ text: 'Again.' }),
  }),
)
assert.equal(second.status, 409)
assert.equal(replies.calls.length, 1)

console.log('reply-in-app: ok')
