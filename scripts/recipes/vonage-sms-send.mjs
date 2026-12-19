import assert from 'node:assert/strict'
import { createNotivoraForTests } from '../../packages/notivora/dist/testing/index.js'

const { notifications, vonage } = await createNotivoraForTests({
  features: ['in-app', 'vonage-sms'],
})

const sent = await notifications.send({
  idempotencyKey: 'vonage-sms-send:recipe',
  to: { subjectId: 'user-1', phone: '+15555550199' },
  category: 'transactional',
  channels: ['sms'],
  inline: { body: 'Invoice inv_1 is paid.' },
})
assert.equal(sent.status, 'sent')
assert.equal(vonage.requests.length, 1)
assert.equal(vonage.requests[0].to, '15555550199')
assert.equal(vonage.requests[0].text, 'Invoice inv_1 is paid.')

const replay = await notifications.send({
  idempotencyKey: 'vonage-sms-send:recipe',
  to: { subjectId: 'user-1', phone: '+15555550199' },
  category: 'transactional',
  channels: ['sms'],
  inline: { body: 'Invoice inv_2 is paid.' },
})
assert.equal(replay.notificationId, sent.notificationId)
assert.equal(vonage.requests.length, 1)

console.log('vonage-sms-send: ok')
