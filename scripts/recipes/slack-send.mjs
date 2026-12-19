import assert from 'node:assert/strict'
import { createNotivoraForTests } from '../../packages/notivora/dist/testing/index.js'

const SLACK_URL = 'https://hooks.slack.com/services/T000/B000/recipe-webhook'

const { notifications, handler, slack } = await createNotivoraForTests({
  features: ['in-app', 'slack'],
})

const registered = await handler(
  new Request('http://notivora.local/notivora/endpoints', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-subject-id': 'owner-1',
      'x-tenant-id': 'acme',
      'x-role': 'owner',
    },
    body: JSON.stringify({ channel: 'slack', url: SLACK_URL }),
  }),
)
assert.equal(registered.status, 200)

const sent = await notifications.send({
  idempotencyKey: 'slack-send:recipe',
  tenantId: 'acme',
  to: { subjectId: 'user-1' },
  category: 'transactional',
  channels: ['slack'],
  inline: { body: 'Invoice inv_1 is paid.' },
})
assert.equal(sent.status, 'sent')
assert.equal(slack.requests.length, 1)
assert.equal(slack.requests[0].url, SLACK_URL)
assert.equal(slack.requests[0].text, 'Invoice inv_1 is paid.')
assert.deepEqual(slack.requests[0].keys, ['text'])

const replay = await notifications.send({
  idempotencyKey: 'slack-send:recipe',
  tenantId: 'acme',
  to: { subjectId: 'user-1' },
  category: 'transactional',
  channels: ['slack'],
  inline: { body: 'Invoice inv_2 is paid.' },
})
assert.equal(replay.notificationId, sent.notificationId)
assert.equal(slack.requests.length, 1)

console.log('slack-send: ok')
