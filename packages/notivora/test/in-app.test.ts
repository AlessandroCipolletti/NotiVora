import assert from 'node:assert/strict'
import test from 'node:test'
import { createNotivoraForTests } from '../dist/testing/index.js'

test('createNotivoraForTests defaults to inbox and returns notifications, handler, and capture', async () => {
  const helper = await createNotivoraForTests()
  assert.equal(typeof helper.notifications.send, 'function')
  assert.equal(typeof helper.handler, 'function')
  assert.equal(Array.isArray(helper.capture.messages), true)
  assert.deepEqual(helper.notifications.features, ['in-app'])
})

test('inbox send is listed and marked read through the test handler', async () => {
  const { notifications, handler, capture } = await createNotivoraForTests({ features: 'inbox' })
  const sent = await notifications.send({
    idempotencyKey: 'in-app:helper',
    to: { subjectId: 'user-1' },
    category: 'product',
    channels: ['in_app'],
    inline: { title: 'Ready', body: 'Open the inbox' },
  })
  assert.equal(sent.status, 'sent')
  assert.equal(capture.messages.length, 0)

  const listed = await handler(
    new Request('http://notivora.local/notivora/inbox', {
      headers: { 'x-subject-id': 'user-1' },
    }),
  )
  assert.equal(listed.status, 200)
  const body = (await listed.json()) as {
    items: Array<{ id: string; title: string | null; body: string | null; readAt: string | null }>
  }
  assert.equal(body.items.length, 1)
  assert.equal(body.items[0]?.title, 'Ready')
  assert.equal(body.items[0]?.body, 'Open the inbox')
  assert.equal(body.items[0]?.readAt, null)

  const read = await handler(
    new Request(`http://notivora.local/notivora/inbox/${body.items[0]?.id}/read`, {
      method: 'POST',
      headers: { 'x-subject-id': 'user-1' },
    }),
  )
  assert.equal(read.status, 200)
  const after = (await (
    await handler(
      new Request('http://notivora.local/notivora/inbox', {
        headers: { 'x-subject-id': 'user-1' },
      }),
    )
  ).json()) as { items: Array<{ readAt: string | null }> }
  assert.equal(typeof after.items[0]?.readAt, 'string')
})

test('the test handler returns 401 without x-subject-id', async () => {
  const { handler } = await createNotivoraForTests({ features: 'inbox' })
  const response = await handler(new Request('http://notivora.local/notivora/inbox'))
  assert.equal(response.status, 401)
})

test('createNotivoraForTests ignores NOTIVORA_FEATURES and needs no env secrets', async () => {
  const previousFeatures = process.env.NOTIVORA_FEATURES
  const previousSecret = process.env.NOTIVORA_CONFIG_SECRET
  const previousResend = process.env.NOTIVORA_RESEND_API_KEY
  process.env.NOTIVORA_FEATURES = 'resend'
  delete process.env.NOTIVORA_CONFIG_SECRET
  delete process.env.NOTIVORA_RESEND_API_KEY
  try {
    const { notifications, handler, capture } = await createNotivoraForTests()
    assert.deepEqual(notifications.features, ['in-app'])
    const sent = await notifications.send({
      idempotencyKey: 'in-app:no-env-secrets',
      to: { subjectId: 'user-1' },
      category: 'product',
      channels: ['in_app'],
      inline: { title: 'No secrets' },
    })
    assert.equal(sent.status, 'sent')
    assert.equal(capture.messages.length, 0)
    const listed = await handler(
      new Request('http://notivora.local/notivora/inbox', {
        headers: { 'x-subject-id': 'user-1' },
      }),
    )
    assert.equal(listed.status, 200)
  } finally {
    if (previousFeatures === undefined) delete process.env.NOTIVORA_FEATURES
    else process.env.NOTIVORA_FEATURES = previousFeatures
    if (previousSecret === undefined) delete process.env.NOTIVORA_CONFIG_SECRET
    else process.env.NOTIVORA_CONFIG_SECRET = previousSecret
    if (previousResend === undefined) delete process.env.NOTIVORA_RESEND_API_KEY
    else process.env.NOTIVORA_RESEND_API_KEY = previousResend
  }
})
