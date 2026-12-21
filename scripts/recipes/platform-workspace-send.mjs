import assert from 'node:assert/strict'
import { createNotivoraForTests } from '../../packages/notivora/dist/testing/index.js'

const { notifications } = await createNotivoraForTests({ features: 'inbox' })

const workspaceEnabled = true
if (workspaceEnabled) {
  const sent = await notifications.send({
    idempotencyKey: 'platform-workspace-send:recipe',
    tenantId: 'acme',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app'],
    inline: { title: 'Invoice paid', body: 'Invoice inv_1 is paid.' },
  })
  assert.equal(sent.status, 'sent')
}

await notifications.send({
  idempotencyKey: 'platform-workspace-send:personal',
  to: { subjectId: 'user-1' },
  category: 'security',
  channels: ['in_app'],
  inline: { title: 'New sign-in', body: 'A new session started.' },
})

const workspaceInbox = await notifications.inbox.list({ subjectId: 'user-1', tenantId: 'acme' })
assert.equal(workspaceInbox.items.length, 1)
assert.equal(workspaceInbox.items[0]?.tenantId, 'acme')

const personalInbox = await notifications.inbox.list({ subjectId: 'user-1' })
assert.equal(personalInbox.items.length, 2)

console.log('platform-workspace-send: ok')
