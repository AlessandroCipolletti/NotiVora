import assert from 'node:assert/strict'
import { createNotivoraForTests } from '../../packages/notivora/dist/testing/index.js'

const { notifications, twilio } = await createNotivoraForTests({
  features: ['in-app', 'twilio-sms'],
})

const sent = await notifications.send({
  idempotencyKey: 'twilio-sms-send:recipe',
  to: { subjectId: 'user-1', phone: '+15555550199' },
  category: 'transactional',
  channels: ['sms'],
  inline: { body: 'Invoice inv_1 is paid.' },
})
assert.equal(sent.status, 'sent')
assert.equal(twilio.requests.length, 1)
assert.equal(twilio.requests[0].to, '+15555550199')
assert.equal(twilio.requests[0].body, 'Invoice inv_1 is paid.')

const replay = await notifications.send({
  idempotencyKey: 'twilio-sms-send:recipe',
  to: { subjectId: 'user-1', phone: '+15555550199' },
  category: 'transactional',
  channels: ['sms'],
  inline: { body: 'Invoice inv_2 is paid.' },
})
assert.equal(replay.notificationId, sent.notificationId)
assert.equal(twilio.requests.length, 1)

console.log('twilio-sms-send: ok')
