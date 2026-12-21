import assert from 'node:assert/strict'
import { createNotivoraForTests } from '../../packages/notivora/dist/testing/index.js'

const { notifications } = await createNotivoraForTests({ features: 'inbox' })

const sent = await notifications.send({
  idempotencyKey: 'personal-send:recipe',
  to: { subjectId: 'admin-1' },
  category: 'security',
  channels: ['in_app'],
  inline: { title: 'New sign-in', body: 'A new session started.' },
})
assert.equal(sent.status, 'sent')
assert.equal(sent.deliveries.length, 1)

const inbox = await notifications.inbox.list({ subjectId: 'admin-1' })
assert.equal(inbox.items.length, 1)
assert.equal(inbox.items[0]?.tenantId, null)

console.log('personal-send: ok')
