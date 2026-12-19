import assert from 'node:assert/strict'
import { createNotivoraForTests } from '../../packages/notivora/dist/testing/index.js'

const { notifications, handler, actions } = await createNotivoraForTests({
  features: ['in-app', 'actions', 'audiences'],
})

const sent = await notifications.send({
  idempotencyKey: 'action-link:recipe',
  tenantId: 'acme',
  audience: { subjectIds: ['user-1', 'user-2'] },
  category: 'transactional',
  channels: ['in_app'],
  inline: { title: 'Approve', body: 'Please approve invoice inv_1.' },
  actions: [{ id: 'approve', label: 'Approve' }],
})
assert.equal(sent.status, 'sent')

const firstInbox = await notifications.inbox.list({ subjectId: 'user-1' })
const secondInbox = await notifications.inbox.list({ subjectId: 'user-2' })
const firstMatch = firstInbox.items[0].body.match(/\/notivora\/actions\/([A-Za-z0-9_-]+)/)
const secondMatch = secondInbox.items[0].body.match(/\/notivora\/actions\/([A-Za-z0-9_-]+)/)
assert.ok(firstMatch)
assert.ok(secondMatch)
assert.notEqual(firstMatch[1], secondMatch[1])

const consumed = await handler(new Request(`http://notivora.local/notivora/actions/${firstMatch[1]}`))
assert.equal(consumed.status, 200)
assert.equal(actions.calls.length, 1)
assert.equal(actions.calls[0].actionId, 'approve')
assert.equal(actions.calls[0].subjectId, 'user-1')

const second = await handler(
  new Request(`http://notivora.local/notivora/actions/${secondMatch[1]}`, { method: 'POST' }),
)
assert.equal(second.status, 409)
assert.equal((await second.json()).code, 'ACTION_ALREADY_TAKEN')
assert.equal(actions.calls.length, 1)

console.log('action-link: ok')
