import assert from 'node:assert/strict'
import { createNotivoraForTests } from '../../packages/notivora/dist/testing/index.js'
import { defineTemplates } from '../../packages/notivora/dist/server/index.js'
import { signTwilioRequest } from '../../packages/notivora/dist/channels/twilio-signature.js'
import { openDriver } from '../../packages/notivora/dist/storage/driver.js'

const templates = defineTemplates({
  'invoice-paid': {
    defaultLocale: 'en',
    data: {},
    channels: {
      whatsapp: { providerTemplate: 'HX_invoice_paid', language: 'en' },
    },
  },
})

const { notifications, handler, twilio, databaseUrl } = await createNotivoraForTests({
  features: ['twilio-whatsapp', 'templates', 'replies'],
  templates,
})

const sent = await notifications.send({
  idempotencyKey: 'whatsapp-session:recipe',
  to: { subjectId: 'user-1', phone: '+15555550199' },
  category: 'transactional',
  channels: ['whatsapp'],
  template: 'invoice-paid',
  data: {},
  expectsReply: true,
})
assert.equal(sent.status, 'sent')
assert.equal(twilio.requests[0].contentSid, 'HX_invoice_paid')

const url = 'http://notivora.local/notivora/webhooks/twilio'
const fields = {
  MessageSid: 'SM_whatsapp_recipe',
  From: 'whatsapp:+15555550199',
  To: 'whatsapp:+15555550100',
  Body: 'Paid.',
}
const inbound = await handler(
  new Request(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'x-twilio-signature': signTwilioRequest({
        authToken: 'twilio_test_helper_token',
        url,
        params: fields,
      }),
    },
    body: new URLSearchParams(fields).toString(),
  }),
)
assert.equal(inbound.status, 200)

const driver = await openDriver(databaseUrl)
try {
  const endpoint = await driver.get('SELECT session_expires_at FROM notivora_endpoints WHERE channel = ?', ['whatsapp'])
  assert.ok(endpoint?.session_expires_at)
} finally {
  await driver.close()
}

const follow = await notifications.send({
  idempotencyKey: 'whatsapp-session:follow',
  to: { subjectId: 'user-1', phone: '+15555550199' },
  category: 'transactional',
  channels: ['whatsapp'],
  inline: { body: 'Thanks.' },
})
assert.equal(follow.status, 'sent')
assert.equal(twilio.requests[1].body, 'Thanks.')
assert.equal(twilio.requests[1].contentSid, null)

console.log('whatsapp-session: ok')
