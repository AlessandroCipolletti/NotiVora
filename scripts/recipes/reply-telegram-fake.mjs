import assert from 'node:assert/strict'
import { createNotivoraForTests } from '../../packages/notivora/dist/testing/index.js'

const { notifications, handler, replies } = await createNotivoraForTests({
  features: ['in-app', 'telegram', 'replies'],
})

const created = await handler(
  new Request('http://notivora.local/notivora/links/telegram', {
    method: 'POST',
    headers: { 'x-subject-id': 'user-1' },
  }),
)
assert.equal(created.status, 200)
const link = await created.json()
const code = new URL(link.url).searchParams.get('start')
assert.ok(code)

const started = await handler(
  new Request('http://notivora.local/notivora/webhooks/telegram', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-telegram-bot-api-secret-token': 'telegram_test_helper_webhook',
    },
    body: JSON.stringify({
      update_id: 1,
      message: { message_id: 1, chat: { id: 424242 }, text: `/start ${code}` },
    }),
  }),
)
assert.equal(started.status, 200)

const sent = await notifications.send({
  idempotencyKey: 'reply-telegram-fake:recipe',
  to: { subjectId: 'user-1' },
  category: 'transactional',
  channels: ['telegram'],
  inline: { body: 'Can you confirm invoice inv_1?' },
  expectsReply: true,
})
assert.equal(sent.status, 'sent')

const response = await handler(
  new Request('http://notivora.local/notivora/webhooks/telegram', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-telegram-bot-api-secret-token': 'telegram_test_helper_webhook',
    },
    body: JSON.stringify({
      update_id: 2,
      message: {
        message_id: 2,
        chat: { id: 424242 },
        text: 'Confirmed.',
        reply_to_message: { message_id: 42 },
      },
    }),
  }),
)
assert.equal(response.status, 200)
assert.equal(replies.calls.length, 1)
assert.equal(replies.calls[0].correlation, 'provider_thread')
assert.equal(replies.calls[0].notificationId, sent.notificationId)

console.log('reply-telegram-fake: ok')
