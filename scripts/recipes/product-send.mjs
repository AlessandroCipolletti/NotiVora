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
    endpoint: 'https://push.example/product-recipe',
    keys: {
      p256dh: publicKey.toString('base64url'),
      auth: randomBytes(16).toString('base64url'),
    },
  }
}

const { notifications, handler, resend, webPush } = await createNotivoraForTests({
  features: 'product',
  routing: {
    product: { mode: 'all', channels: ['in_app', 'email', 'web_push'] },
  },
})

const stored = await handler(
  new Request('http://notivora.local/notivora/push-subscriptions', {
    method: 'PUT',
    headers: {
      'content-type': 'application/json',
      'x-subject-id': 'user-1',
    },
    body: JSON.stringify(browserSubscription()),
  }),
)
assert.equal(stored.status, 200)

const sent = await notifications.send({
  idempotencyKey: 'product-send:recipe',
  to: { subjectId: 'user-1', email: 'a@example.com' },
  category: 'product',
  channels: ['in_app', 'email', 'web_push'],
  inline: { title: 'Invoice paid', body: 'Invoice inv_1 is paid.' },
})
assert.equal(sent.deliveries.length, 3)
assert.equal(sent.deliveries.every((delivery) => delivery.status === 'sent'), true)
assert.equal(resend.requests.length, 1)
assert.equal(webPush.requests.length, 1)

console.log('product-send: ok')
