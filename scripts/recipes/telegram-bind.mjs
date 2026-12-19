import assert from 'node:assert/strict'
import { createNotivoraForTests } from '../../packages/notivora/dist/testing/index.js'

const { notifications, handler, telegram } = await createNotivoraForTests({
  features: ['in-app', 'telegram'],
})

const created = await handler(
  new Request('http://notivora.local/notivora/links/telegram', {
    method: 'POST',
    headers: { 'x-subject-id': 'user-1' },
  }),
)
assert.equal(created.status, 200)
const link = await created.json()
assert.match(link.url, /^https:\/\/t\.me\/notivora_test_bot\?start=/)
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
  idempotencyKey: 'telegram-bind:recipe',
  to: { subjectId: 'user-1' },
  category: 'transactional',
  channels: ['telegram'],
  inline: { body: 'Invoice inv_1 is paid.' },
})
assert.equal(sent.status, 'sent')
assert.equal(telegram.requests.length, 1)
assert.equal(telegram.requests[0].chatId, '424242')
assert.equal(telegram.requests[0].text, 'Invoice inv_1 is paid.')

const replay = await notifications.send({
  idempotencyKey: 'telegram-bind:recipe',
  to: { subjectId: 'user-1' },
  category: 'transactional',
  channels: ['telegram'],
  inline: { body: 'Invoice inv_2 is paid.' },
})
assert.equal(replay.notificationId, sent.notificationId)
assert.equal(telegram.requests.length, 1)

console.log('telegram-bind: ok')
