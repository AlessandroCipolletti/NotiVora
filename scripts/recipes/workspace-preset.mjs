import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { createNotivoraForTests } from '../../packages/notivora/dist/testing/index.js'

function browserSubscription(endpoint) {
  const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const publicJwk = pair.publicKey.export({ format: 'jwk' })
  const publicKey = Buffer.concat([
    Buffer.from([0x04]),
    Buffer.from(publicJwk.x ?? '', 'base64url'),
    Buffer.from(publicJwk.y ?? '', 'base64url'),
  ])
  return {
    endpoint,
    keys: {
      p256dh: publicKey.toString('base64url'),
      auth: randomBytes(16).toString('base64url'),
    },
  }
}

const members = [
  { subjectId: 'user-owner', role: 'owner', email: 'owner@example.com' },
  { subjectId: 'user-member-1', role: 'member', email: 'member1@example.com' },
  { subjectId: 'user-member-2', role: 'member', email: 'member2@example.com' },
]

const { notifications, handler, resend, webPush } = await createNotivoraForTests({
  features: 'workspace',
  routing: {
    product: { mode: 'all', channels: ['in_app', 'email', 'web_push'] },
  },
  resolveTenantRecipients: async () => members,
})

for (const subjectId of ['user-member-1', 'user-member-2']) {
  const stored = await handler(
    new Request('http://notivora.local/notivora/push-subscriptions', {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        'x-subject-id': subjectId,
      },
      body: JSON.stringify(browserSubscription(`https://push.example/${subjectId}`)),
    }),
  )
  assert.equal(stored.status, 200)
}

const sent = await notifications.send({
  idempotencyKey: 'workspace-preset:recipe',
  actorSubjectId: 'user-owner',
  tenantId: 'acme',
  audience: { roles: ['owner', 'member'], exceptActor: true },
  category: 'product',
  channels: ['in_app', 'email', 'web_push'],
  inline: { title: 'File ready', body: 'file_1 is ready.' },
})
assert.equal(sent.deliveries.some((delivery) => delivery.subjectId === 'user-owner'), false)
assert.equal(sent.deliveries.length, 6)
assert.equal(resend.requests.length, 2)
assert.equal(webPush.requests.length, 2)

console.log('workspace-preset: ok')
