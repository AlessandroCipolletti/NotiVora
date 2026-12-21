import assert from 'node:assert/strict'
import { createNotivoraForTests } from '../../packages/notivora/dist/testing/index.js'
import { signVonageRequest } from '../../packages/notivora/dist/channels/vonage-signature.js'

const { notifications, handler, replies } = await createNotivoraForTests({
  features: ['in-app', 'vonage-sms', 'replies'],
})

const sent = await notifications.send({
  idempotencyKey: 'reply-vonage-fake:recipe',
  to: { subjectId: 'user-1', phone: '+15555550199' },
  category: 'transactional',
  channels: ['sms'],
  inline: { body: 'Can you confirm invoice inv_1?' },
  expectsReply: true,
})
assert.equal(sent.status, 'sent')

const rawBody = new URLSearchParams({
  messageId: 'vonage_recipe_reply',
  msisdn: '15555550199',
  to: 'NotiVora',
  text: 'Confirmed.',
}).toString()
const response = await handler(
  new Request('http://notivora.local/notivora/webhooks/vonage', {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      authorization: `Bearer ${signVonageRequest({ apiSecret: 'vonage_test_helper_secret', rawBody })}`,
    },
    body: rawBody,
  }),
)
assert.equal(response.status, 200)
assert.equal(replies.calls.length, 1)
assert.equal(replies.calls[0].correlation, 'latest_open_window')
assert.equal(replies.calls[0].notificationId, sent.notificationId)

console.log('reply-vonage-fake: ok')
