import assert from 'node:assert/strict'
import { createNotivoraForTests } from '../../packages/notivora/dist/testing/index.js'

const { notifications } = await createNotivoraForTests({
  features: ['in-app', 'resend', 'routing'],
  fetch: async () => new Response(JSON.stringify({ message: 'unavailable' }), { status: 500 }),
  routing: {
    transactional: { mode: 'fallback', channels: ['email', 'in_app'] },
  },
})

const sent = await notifications.send({
  idempotencyKey: 'fallback-route:recipe',
  to: { subjectId: 'user-1', email: 'a@example.com' },
  category: 'transactional',
  inline: { title: 'Hello', body: 'World' },
})
assert.equal(sent.deliveries.length, 1)
assert.equal(sent.deliveries[0]?.channel, 'in_app')
assert.equal(sent.deliveries[0]?.status, 'sent')

console.log('fallback-route: ok')
