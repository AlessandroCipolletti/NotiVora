import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import {
  createNotivoraForTests,
  TEST_RESEND_WEBHOOK_SECRET,
} from '../../packages/notivora/dist/testing/index.js'
import { defineTemplates } from '../../packages/notivora/dist/server/index.js'
import { openDriver } from '../../packages/notivora/dist/storage/driver.js'

const templates = defineTemplates({
  'invoice-paid': {
    defaultLocale: 'en',
    data: {},
    channels: {
      email: { subject: 'Invoice {{invoiceId}}', text: 'Paid {{invoiceId}}' },
    },
  },
})

function signPayload(secret, id, timestamp, payload) {
  const raw = secret.startsWith('whsec_') ? secret.slice('whsec_'.length) : secret
  const digest = createHmac('sha256', Buffer.from(raw, 'base64')).update(`${id}.${timestamp}.${payload}`).digest('base64')
  return `v1,${digest}`
}

const { notifications, handler, databaseUrl } = await createNotivoraForTests({
  features: ['in-app', 'resend', 'templates'],
  templates,
})

const sent = await notifications.send({
  idempotencyKey: 'resend-bounce:recipe',
  to: { subjectId: 'user-1', email: 'a@example.com' },
  category: 'transactional',
  channels: ['email'],
  template: 'invoice-paid',
  data: { invoiceId: 'inv_1' },
})
assert.equal(sent.status, 'sent')

const payload = JSON.stringify({
  type: 'email.bounced',
  data: { email_id: 're_1', to: ['a@example.com'] },
})
const id = 'msg_recipe_bounce'
const timestamp = String(Math.floor(Date.now() / 1000))
const response = await handler(
  new Request('http://notivora.local/notivora/webhooks/resend', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'svix-id': id,
      'svix-timestamp': timestamp,
      'svix-signature': signPayload(TEST_RESEND_WEBHOOK_SECRET, id, timestamp, payload),
    },
    body: payload,
  }),
)
assert.equal(response.status, 200)

const blocked = await notifications.send({
  idempotencyKey: 'resend-bounce:recipe-2',
  to: { subjectId: 'user-2', email: 'a@example.com' },
  category: 'security',
  channels: ['email'],
  template: 'invoice-paid',
  data: { invoiceId: 'inv_2' },
})
assert.equal(blocked.status, 'suppressed')
assert.equal(blocked.deliveries.length, 0)

const driver = await openDriver(databaseUrl)
try {
  const row = await driver.get('SELECT status FROM notivora_deliveries WHERE notification_id = ?', [sent.notificationId])
  assert.equal(row.status, 'bounced')
} finally {
  await driver.close()
}

console.log('resend-bounce: ok')
