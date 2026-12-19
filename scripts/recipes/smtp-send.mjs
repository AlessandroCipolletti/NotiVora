import assert from 'node:assert/strict'
import { createNotivoraForTests } from '../../packages/notivora/dist/testing/index.js'
import { defineTemplates } from '../../packages/notivora/dist/server/index.js'

const templates = defineTemplates({
  'invoice-paid': {
    defaultLocale: 'en',
    data: {},
    channels: {
      email: { subject: 'Invoice {{invoiceId}}', text: 'Paid {{invoiceId}}' },
    },
  },
})

const { notifications, smtp } = await createNotivoraForTests({
  features: ['in-app', 'smtp', 'templates'],
  templates,
})

const sent = await notifications.send({
  idempotencyKey: 'smtp-send:recipe',
  to: { subjectId: 'user-1', email: 'a@example.com' },
  category: 'transactional',
  channels: ['email'],
  template: 'invoice-paid',
  data: { invoiceId: 'inv_1' },
})
assert.equal(sent.status, 'sent')
assert.equal(smtp.messages.length, 1)
assert.equal(smtp.messages[0].to, 'a@example.com')

const replay = await notifications.send({
  idempotencyKey: 'smtp-send:recipe',
  to: { subjectId: 'user-1', email: 'a@example.com' },
  category: 'transactional',
  channels: ['email'],
  template: 'invoice-paid',
  data: { invoiceId: 'inv_2' },
})
assert.equal(replay.notificationId, sent.notificationId)
assert.equal(smtp.messages.length, 1)

console.log('smtp-send: ok')
