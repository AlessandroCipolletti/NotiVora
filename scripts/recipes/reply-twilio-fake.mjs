import assert from 'node:assert/strict'
import { createNotivoraForTests } from '../../packages/notivora/dist/testing/index.js'
import { signTwilioRequest } from '../../packages/notivora/dist/channels/twilio-signature.js'

const { notifications, handler, replies } = await createNotivoraForTests({
  features: ['in-app', 'twilio-sms', 'replies'],
})

const sent = await notifications.send({
  idempotencyKey: 'reply-twilio-fake:recipe',
  to: { subjectId: 'user-1', phone: '+15555550199' },
  category: 'transactional',
  channels: ['sms'],
  inline: { body: 'Can you confirm invoice inv_1?' },
  expectsReply: true,
})
assert.equal(sent.status, 'sent')

const url = 'http://notivora.local/notivora/webhooks/twilio'
const fields = {
  MessageSid: 'SM_recipe_reply',
  From: '+15555550199',
  To: '+15555550100',
  Body: 'Confirmed.',
}
const signature = signTwilioRequest({
  authToken: 'twilio_test_helper_token',
  url,
  params: fields,
})
const response = await handler(
  new Request(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'x-twilio-signature': signature,
    },
    body: new URLSearchParams(fields).toString(),
  }),
)
assert.equal(response.status, 200)
assert.equal(replies.calls.length, 1)
assert.equal(replies.calls[0].correlation, 'latest_open_window')
assert.equal(replies.calls[0].notificationId, sent.notificationId)

console.log('reply-twilio-fake: ok')
