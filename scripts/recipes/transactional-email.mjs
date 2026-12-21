import assert from 'node:assert/strict'
import { createNotivoraForTests } from '../../packages/notivora/dist/testing/index.js'
import { defineTemplates } from '../../packages/notivora/dist/server/index.js'

const templates = defineTemplates({
  'invoice-paid': {
    defaultLocale: 'en',
    data: {},
    channels: {
      email: { subject: 'Invoice {{invoiceId}}', text: 'Paid {{invoiceId}}' },
      inApp: { title: 'Invoice {{invoiceId}}', body: 'Paid {{invoiceId}}' },
    },
  },
})

const { notifications, resend } = await createNotivoraForTests({
  features: 'transactional-email',
  templates,
})

const sent = await notifications.send({
  idempotencyKey: 'transactional-email:recipe',
  to: { subjectId: 'user-1', email: 'a@example.com' },
  category: 'transactional',
  channels: ['email', 'in_app'],
  template: 'invoice-paid',
  data: { invoiceId: 'inv_1' },
})
assert.equal(sent.status, 'sent')
assert.equal(resend.requests.length, 1)

console.log('transactional-email: ok')
