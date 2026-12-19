import assert from 'node:assert/strict'
import { createNotivoraForTests } from '../../packages/notivora/dist/testing/index.js'
import { defineTemplates } from '../../packages/notivora/dist/server/index.js'

const templates = defineTemplates({
  'invoice-paid': {
    defaultLocale: 'en',
    data: {},
    channels: {
      email: { providerTemplateId: '12' },
    },
  },
})

const { notifications, brevo } = await createNotivoraForTests({
  features: ['in-app', 'brevo', 'templates'],
  templates,
})

const sent = await notifications.send({
  idempotencyKey: 'brevo-template-send:recipe',
  to: { subjectId: 'user-1', email: 'a@example.com' },
  category: 'transactional',
  channels: ['email'],
  template: 'invoice-paid',
  data: { invoiceId: 'inv_1' },
})
assert.equal(sent.status, 'sent')
assert.equal(brevo.requests.length, 1)
assert.equal(brevo.requests[0].body.templateId, 12)
assert.equal(brevo.requests[0].body.params.invoiceId, 'inv_1')
assert.equal('htmlContent' in brevo.requests[0].body, false)

const replay = await notifications.send({
  idempotencyKey: 'brevo-template-send:recipe',
  to: { subjectId: 'user-1', email: 'a@example.com' },
  category: 'transactional',
  channels: ['email'],
  template: 'invoice-paid',
  data: { invoiceId: 'inv_2' },
})
assert.equal(replay.notificationId, sent.notificationId)
assert.equal(brevo.requests.length, 1)

console.log('brevo-template-send: ok')
