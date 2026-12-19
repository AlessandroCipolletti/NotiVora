import assert from 'node:assert/strict'
import { createNotivoraForTests } from '../../packages/notivora/dist/testing/index.js'

const { notifications, handler, capture } = await createNotivoraForTests({ features: 'inbox' })

const sent = await notifications.send({
  idempotencyKey: 'inbox-send:recipe',
  to: { subjectId: 'user-1' },
  category: 'product',
  channels: ['in_app'],
  inline: { title: 'Hello', body: 'Inbox recipe' },
})
assert.equal(sent.status, 'sent')
assert.equal(sent.deliveries.length, 1)
assert.equal(capture.messages.length, 0)

const listed = await handler(
  new Request('http://notivora.local/notivora/inbox', {
    headers: { 'x-subject-id': 'user-1' },
  }),
)
assert.equal(listed.status, 200)
const body = await listed.json()
assert.equal(body.items.length, 1)
assert.equal(body.items[0].title, 'Hello')
assert.equal(body.items[0].readAt, null)

const read = await handler(
  new Request(`http://notivora.local/notivora/inbox/${body.items[0].id}/read`, {
    method: 'POST',
    headers: { 'x-subject-id': 'user-1' },
  }),
)
assert.equal(read.status, 200)

const after = await handler(
  new Request('http://notivora.local/notivora/inbox', {
    headers: { 'x-subject-id': 'user-1' },
  }),
)
const afterBody = await after.json()
assert.equal(typeof afterBody.items[0].readAt, 'string')

console.log('inbox-send: ok')
