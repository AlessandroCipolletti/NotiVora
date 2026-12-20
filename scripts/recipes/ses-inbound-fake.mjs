import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createNotivoraForTests } from '../../packages/notivora/dist/testing/index.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const { notifications, handler, replies } = await createNotivoraForTests({
  features: ['in-app', 'ses', 'replies'],
})

const sent = await notifications.send({
  idempotencyKey: 'ses-inbound-fake:recipe',
  to: { subjectId: 'user-1', email: 'a@example.com' },
  category: 'transactional',
  channels: ['email'],
  inline: { title: 'Confirm', body: 'Can you confirm invoice inv_1?' },
  expectsReply: true,
})
assert.equal(sent.status, 'sent')

const payload = JSON.parse(
  readFileSync(path.join(root, 'packages/notivora/test/fixtures/ses/received-thread.json'), 'utf8'),
)
const response = await handler(
  new Request('http://notivora.local/notivora/webhooks/ses', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  }),
)
assert.equal(response.status, 200)
assert.equal(replies.calls.length, 1)
assert.equal(replies.calls[0].correlation, 'provider_thread')
assert.equal(replies.calls[0].notificationId, sent.notificationId)

console.log('ses-inbound-fake: ok')
