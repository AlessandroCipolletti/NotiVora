import assert from 'node:assert/strict'
import { createNotivoraForTests } from '../../packages/notivora/dist/testing/index.js'

const { notifications, ses } = await createNotivoraForTests({
  features: ['in-app', 'ses'],
})

const sent = await notifications.send({
  idempotencyKey: 'ses-send:recipe',
  to: { subjectId: 'user-1', email: 'a@example.com' },
  category: 'transactional',
  channels: ['email'],
  inline: { title: 'Invoice paid', body: 'Invoice inv_1 is paid.' },
})
assert.equal(sent.status, 'sent')
assert.equal(ses.requests.length, 1)
assert.deepEqual(ses.requests[0].Destination.ToAddresses, ['a@example.com'])

const replay = await notifications.send({
  idempotencyKey: 'ses-send:recipe',
  to: { subjectId: 'user-1', email: 'a@example.com' },
  category: 'transactional',
  channels: ['email'],
  inline: { title: 'Invoice paid', body: 'Invoice inv_2 is paid.' },
})
assert.equal(replay.notificationId, sent.notificationId)
assert.equal(ses.requests.length, 1)

console.log('ses-send: ok')
