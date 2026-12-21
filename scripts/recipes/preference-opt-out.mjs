import assert from 'node:assert/strict'
import { createNotivoraForTests } from '../../packages/notivora/dist/testing/index.js'

const { notifications, handler, resend } = await createNotivoraForTests({
  features: ['in-app', 'resend', 'preferences'],
})

const put = await handler(
  new Request('http://notivora.local/notivora/preferences', {
    method: 'PUT',
    headers: { 'content-type': 'application/json', 'x-subject-id': 'user-1' },
    body: JSON.stringify({ category: 'product', channel: 'email', state: 'opted_out' }),
  }),
)
assert.equal(put.status, 200)

const sent = await notifications.send({
  idempotencyKey: 'preference-opt-out:recipe',
  to: { subjectId: 'user-1', email: 'a@example.com' },
  category: 'product',
  channels: ['email', 'in_app'],
  inline: { title: 'Hello', body: 'World' },
})
assert.equal(sent.deliveries.length, 1)
assert.equal(sent.deliveries[0]?.channel, 'in_app')
assert.equal(resend.requests.length, 0)

console.log('preference-opt-out: ok')
