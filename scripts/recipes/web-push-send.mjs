import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { createNotivoraForTests } from '../../packages/notivora/dist/testing/index.js'

function browserSubscription() {
  const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const publicJwk = pair.publicKey.export({ format: 'jwk' })
  const publicKey = Buffer.concat([
    Buffer.from([0x04]),
    Buffer.from(publicJwk.x ?? '', 'base64url'),
    Buffer.from(publicJwk.y ?? '', 'base64url'),
  ])
  return {
    endpoint: 'https://push.example/recipe-subscription',
    keys: {
      p256dh: publicKey.toString('base64url'),
      auth: randomBytes(16).toString('base64url'),
    },
  }
}

const { notifications, handler, webPush } = await createNotivoraForTests({
  features: ['in-app', 'web-push'],
})

const subscription = browserSubscription()
const stored = await handler(
  new Request('http://notivora.local/notivora/push-subscriptions', {
    method: 'PUT',
    headers: {
      'content-type': 'application/json',
      'x-subject-id': 'user-1',
    },
    body: JSON.stringify(subscription),
  }),
)
assert.equal(stored.status, 200)

const sent = await notifications.send({
  idempotencyKey: 'web-push-send:recipe',
  to: { subjectId: 'user-1' },
  category: 'transactional',
  channels: ['web_push'],
  inline: { title: 'Invoice', body: 'Invoice inv_1 is paid.' },
})
assert.equal(sent.status, 'sent')
assert.equal(webPush.requests.length, 1)
assert.equal(webPush.requests[0].host, 'push.example')

const replay = await notifications.send({
  idempotencyKey: 'web-push-send:recipe',
  to: { subjectId: 'user-1' },
  category: 'transactional',
  channels: ['web_push'],
  inline: { title: 'Invoice', body: 'Invoice inv_2 is paid.' },
})
assert.equal(replay.notificationId, sent.notificationId)
assert.equal(webPush.requests.length, 1)

console.log('web-push-send: ok')
