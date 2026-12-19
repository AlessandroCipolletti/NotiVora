import assert from 'node:assert/strict'
import { createNotivoraForTests } from '../../packages/notivora/dist/testing/index.js'

const { client, capture, databaseUrl } = await createNotivoraForTests({ features: 'inbox' })

const first = await client.send({
  idempotencyKey: 'core-send:recipe',
  to: { subjectId: 'user-1' },
  category: 'transactional',
  inline: { title: 'Hello', body: 'Recipe send' },
})
assert.equal(first.deliveries.length, 1)

const replay = await client.send({
  idempotencyKey: 'core-send:recipe',
  to: { subjectId: 'user-1' },
  category: 'transactional',
  inline: { title: 'Hello', body: 'Recipe send' },
})
assert.equal(replay.notificationId, first.notificationId)
assert.equal(first.status, 'sent')
assert.equal(capture.messages.length, 0)

const { openDriver } = await import('../../packages/notivora/dist/storage/driver.js')
const driver = await openDriver(databaseUrl)
try {
  const rows = await driver.all('SELECT id FROM notivora_notifications')
  assert.equal(rows.length, 1)
} finally {
  await driver.close()
}

console.log('core-send: ok')
