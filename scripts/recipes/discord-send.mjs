import assert from 'node:assert/strict'
import { createNotivoraForTests } from '../../packages/notivora/dist/testing/index.js'

const DISCORD_URL = 'https://discord.com/api/webhooks/1/recipe-webhook'

const { notifications, handler, discord } = await createNotivoraForTests({
  features: ['in-app', 'discord'],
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
    body: JSON.stringify({ channel: 'discord', url: DISCORD_URL }),
  }),
)
assert.equal(registered.status, 200)

const sent = await notifications.send({
  idempotencyKey: 'discord-send:recipe',
  tenantId: 'acme',
  to: { subjectId: 'user-1' },
  category: 'transactional',
  channels: ['discord'],
  inline: { body: 'Invoice inv_1 is paid.' },
})
assert.equal(sent.status, 'sent')
assert.equal(discord.requests.length, 1)
assert.equal(discord.requests[0].url, `${DISCORD_URL}?wait=true`)
assert.equal(discord.requests[0].content, 'Invoice inv_1 is paid.')
assert.deepEqual(discord.requests[0].keys, ['content'])

const replay = await notifications.send({
  idempotencyKey: 'discord-send:recipe',
  tenantId: 'acme',
  to: { subjectId: 'user-1' },
  category: 'transactional',
  channels: ['discord'],
  inline: { body: 'Invoice inv_2 is paid.' },
})
assert.equal(replay.notificationId, sent.notificationId)
assert.equal(discord.requests.length, 1)

console.log('discord-send: ok')
