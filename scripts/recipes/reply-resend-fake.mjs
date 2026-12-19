import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import {
  createNotivoraForTests,
  TEST_RESEND_WEBHOOK_SECRET,
} from '../../packages/notivora/dist/testing/index.js'

const clockStart = '2026-01-01T00:00:00.000Z'
const { notifications, handler, replies, resend } = await createNotivoraForTests({
  features: ['in-app', 'resend', 'replies'],
  clock: {
    now() {
      return new Date(clockStart)
    },
  },
})

const sent = await notifications.send({
  idempotencyKey: 'reply-resend-fake:recipe',
  to: { subjectId: 'user-1', email: 'a@example.com' },
  category: 'transactional',
  channels: ['email'],
  inline: { title: 'Confirm', body: 'Can you confirm invoice inv_1?' },
  expectsReply: true,
})
assert.equal(sent.status, 'sent')
const headers = resend.requests[0]?.body?.headers
const replyTo = headers && typeof headers === 'object' ? headers['Reply-To'] : ''
assert.equal(typeof replyTo, 'string')
assert.equal(String(replyTo).startsWith('n-'), true)

const payload = JSON.stringify({
  type: 'email.received',
  data: {
    email_id: 'in_recipe',
    from: 'a@example.com',
    to: [replyTo],
    text: 'Confirmed.',
  },
})
const id = 'msg_recipe_reply'
const timestamp = String(Math.floor(new Date(clockStart).getTime() / 1000))
const raw = TEST_RESEND_WEBHOOK_SECRET.slice('whsec_'.length)
const signature = `v1,${createHmac('sha256', Buffer.from(raw, 'base64')).update(`${id}.${timestamp}.${payload}`).digest('base64')}`
const response = await handler(
  new Request('http://notivora.local/notivora/webhooks/resend', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'svix-id': id,
      'svix-timestamp': timestamp,
      'svix-signature': signature,
    },
    body: payload,
  }),
)
assert.equal(response.status, 200)
assert.equal(replies.calls.length, 1)
assert.equal(replies.calls[0].correlation, 'reply_address')
assert.equal(replies.calls[0].notificationId, sent.notificationId)

console.log('reply-resend-fake: ok')
