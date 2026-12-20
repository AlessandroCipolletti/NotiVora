import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import type { Clock } from '../dist/clock.js'
import { createNotivoraWithOptions } from '../dist/server/create.js'
import { createNotivoraForTests, createSesFakeClient } from '../dist/testing/index.js'
import { openDriver, sqliteMemoryUrl } from '../dist/storage/driver.js'

const FEATURES = ['in-app', 'ses'] as const
const FEATURES_REPLIES = ['in-app', 'ses', 'replies', 'actions'] as const
const CLOCK_START = '2026-01-01T00:00:00.000Z'
const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/ses')

function createClock(start = CLOCK_START): Clock {
  return {
    now() {
      return new Date(start)
    },
  }
}

function loadFixture(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path.join(fixtures, name), 'utf8')) as Record<string, unknown>
}

function webhookRequest(payload: unknown): Request {
  return new Request('http://notivora.local/notivora/webhooks/ses', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

async function sendEmail(
  notifications: {
    send(input: {
      idempotencyKey: string
      to: { subjectId: string; email: string }
      category: 'transactional'
      channels: ['email']
      inline: { title: string; body: string }
      expectsReply?: true
      sendAt?: string
    }): Promise<{ notificationId: string; status: string }>
  },
  key: string,
  extra: { expectsReply?: true; sendAt?: string; email?: string; subjectId?: string } = {},
) {
  return notifications.send({
    idempotencyKey: key,
    to: { subjectId: extra.subjectId ?? 'user-1', email: extra.email ?? 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    inline: { title: 'Confirm', body: 'Can you confirm?' },
    ...(extra.expectsReply ? { expectsReply: true } : {}),
    ...(extra.sendAt ? { sendAt: extra.sendAt } : {}),
  })
}

test('a bad SNS signature writes zero rows', async () => {
  const { notifications, handler, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
    clock: createClock(),
  })
  await sendEmail(notifications, 'ses-bad-signature')
  const response = await handler(webhookRequest(loadFixture('bad-cert.json')))
  assert.equal(response.status, 401)
  assert.equal(((await response.json()) as { code: string }).code, 'INBOUND_SIGNATURE_INVALID')
  const driver = await openDriver(databaseUrl)
  try {
    const events = await driver.get<{ count: number }>('SELECT COUNT(*) AS count FROM notivora_provider_events')
    const suppressions = await driver.get<{ count: number }>('SELECT COUNT(*) AS count FROM notivora_suppressions')
    assert.equal(events?.count, 0)
    assert.equal(suppressions?.count, 0)
  } finally {
    await driver.close()
  }
})

test('an injected verifier can reject a well-formed SNS envelope', async () => {
  const client = createNotivoraWithOptions({
    databaseUrl: sqliteMemoryUrl(`ses-verifier-${Date.now()}`),
    features: [...FEATURES],
    sesClient: createSesFakeClient().client,
    sesFallback: {
      region: 'eu-west-1',
      accessKeyId: 'ses_test_helper_key',
      secretAccessKey: 'ses_test_helper_secret',
      from: 'noreply@notivora.test',
    },
    sesIncludeEnv: false,
    snsVerifier: () => false,
  })
  await client.migrate()
  await client.send({
    idempotencyKey: 'ses-verifier-reject',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    inline: { title: 'Confirm', body: 'Can you confirm?' },
  })
  const result = await client.handleSesWebhook({
    rawBody: JSON.stringify(loadFixture('bounce.json')),
    headers: new Headers(),
  })
  assert.equal(result.status, 401)
  assert.equal(result.body.code, 'INBOUND_SIGNATURE_INVALID')
})

test('a bounce cancels a queued sibling', async () => {
  const { notifications, handler, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
    clock: createClock(),
  })
  const first = await sendEmail(notifications, 'ses-bounce-1')
  const queued = await sendEmail(notifications, 'ses-bounce-2', {
    subjectId: 'user-2',
    sendAt: '2026-01-02T00:00:00.000Z',
  })
  const response = await handler(webhookRequest(loadFixture('bounce.json')))
  assert.equal(response.status, 200)
  const driver = await openDriver(databaseUrl)
  try {
    const bounced = await driver.get<{ status: string }>(
      'SELECT status FROM notivora_deliveries WHERE notification_id = ? AND channel = ?',
      [first.notificationId, 'email'],
    )
    const sibling = await driver.get<{ status: string }>(
      'SELECT status FROM notivora_deliveries WHERE notification_id = ? AND channel = ?',
      [queued.notificationId, 'email'],
    )
    const suppression = await driver.get<{ address: string; reason: string }>(
      'SELECT address, reason FROM notivora_suppressions',
    )
    assert.equal(bounced?.status, 'bounced')
    assert.equal(sibling?.status, 'cancelled')
    assert.equal(suppression?.address, 'a@example.com')
    assert.equal(suppression?.reason, 'bounce')
  } finally {
    await driver.close()
  }
})

test('In-Reply-To correlation calls onReply with provider_thread', async () => {
  const { notifications, handler, replies } = await createNotivoraForTests({
    features: [...FEATURES_REPLIES],
    clock: createClock(),
  })
  const sent = await sendEmail(notifications, 'ses-thread', { expectsReply: true })
  const response = await handler(webhookRequest(loadFixture('received-thread.json')))
  assert.equal(response.status, 200)
  assert.equal(replies.calls.length, 1)
  assert.equal(replies.calls[0]?.correlation, 'provider_thread')
  assert.equal(replies.calls[0]?.notificationId, sent.notificationId)
  assert.equal(replies.calls[0]?.text, 'Yes, confirmed.')
})

test('two windows and no headers store ambiguous and do not call onAction', async () => {
  const { notifications, handler, replies, actions, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_REPLIES],
    clock: createClock(),
  })
  await sendEmail(notifications, 'ses-window-1', { expectsReply: true })
  await sendEmail(notifications, 'ses-window-2', { expectsReply: true })
  const response = await handler(webhookRequest(loadFixture('received-ambiguous.json')))
  assert.equal(response.status, 200)
  assert.equal(actions.calls.length, 0)
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ correlation: string; window_id: string | null }>(
      'SELECT correlation, window_id FROM notivora_inbound_messages',
    )
    assert.equal(row?.correlation, 'ambiguous')
    assert.equal(row?.window_id, null)
  } finally {
    await driver.close()
  }
  assert.equal(replies.calls[0]?.correlation, 'ambiguous')
})

test('duplicate SNS id does not double-apply', async () => {
  const { notifications, handler, replies, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_REPLIES],
    clock: createClock(),
  })
  await sendEmail(notifications, 'ses-dup', { expectsReply: true })
  const payload = loadFixture('received-thread.json')
  assert.equal((await handler(webhookRequest(payload))).status, 200)
  assert.equal((await handler(webhookRequest(payload))).status, 200)
  assert.equal(replies.calls.length, 1)
  const driver = await openDriver(databaseUrl)
  try {
    const inbound = await driver.get<{ count: number }>('SELECT COUNT(*) AS count FROM notivora_inbound_messages')
    const events = await driver.get<{ count: number }>('SELECT COUNT(*) AS count FROM notivora_provider_events')
    assert.equal(inbound?.count, 1)
    assert.equal(events?.count, 1)
  } finally {
    await driver.close()
  }
})

test('an http certificate URL writes zero rows', async () => {
  const { notifications, handler, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
    clock: createClock(),
  })
  await sendEmail(notifications, 'ses-http-cert')
  const payload = { ...loadFixture('bounce.json'), SigningCertURL: 'http://sns.eu-west-1.amazonaws.com/cert.pem' }
  const response = await handler(webhookRequest(payload))
  assert.equal(response.status, 401)
  const driver = await openDriver(databaseUrl)
  try {
    const events = await driver.get<{ count: number }>('SELECT COUNT(*) AS count FROM notivora_provider_events')
    assert.equal(events?.count, 0)
  } finally {
    await driver.close()
  }
})

test('an injected verifier does not fetch the signing certificate', async () => {
  let fetches = 0
  const client = createNotivoraWithOptions({
    databaseUrl: sqliteMemoryUrl(`ses-no-fetch-${Date.now()}`),
    features: [...FEATURES],
    sesClient: createSesFakeClient().client,
    sesFallback: {
      region: 'eu-west-1',
      accessKeyId: 'ses_test_helper_key',
      secretAccessKey: 'ses_test_helper_secret',
      from: 'noreply@notivora.test',
    },
    sesIncludeEnv: false,
    snsVerifier: () => true,
    fetch: async () => {
      fetches += 1
      return new Response('no', { status: 500 })
    },
  })
  await client.migrate()
  await client.send({
    idempotencyKey: 'ses-no-fetch',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional',
    channels: ['email'],
    inline: { title: 'Confirm', body: 'Can you confirm?' },
  })
  const result = await client.handleSesWebhook({
    rawBody: JSON.stringify(loadFixture('delivery.json')),
    headers: new Headers(),
  })
  assert.equal(result.status, 200)
  assert.equal(fetches, 0)
})

test('a Delivery notification marks the email delivered', async () => {
  const { notifications, handler, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
    clock: createClock(),
  })
  const sent = await sendEmail(notifications, 'ses-delivered')
  const response = await handler(webhookRequest(loadFixture('delivery.json')))
  assert.equal(response.status, 200)
  const driver = await openDriver(databaseUrl)
  try {
    const delivery = await driver.get<{ status: string }>(
      'SELECT status FROM notivora_deliveries WHERE notification_id = ? AND channel = ?',
      [sent.notificationId, 'email'],
    )
    assert.equal(delivery?.status, 'delivered')
  } finally {
    await driver.close()
  }
})

test('outbound SES with expectsReply sets Reply-To and reply_address correlation works', async () => {
  const { notifications, handler, replies, ses } = await createNotivoraForTests({
    features: [...FEATURES_REPLIES],
    clock: createClock(),
  })
  const sent = await sendEmail(notifications, 'ses-reply-to', { expectsReply: true })
  const replyTo = ses.requests[0]?.Content.Simple.Headers?.find((header) => header.Name === 'Reply-To')?.Value ?? ''
  assert.equal(replyTo.startsWith('n-'), true)
  assert.equal(replyTo.endsWith('@reply.notivora.test'), true)
  const payload = loadFixture('received-ambiguous.json')
  const inner = JSON.parse(String(payload.Message)) as {
    mail: { destination: string[]; headers: unknown[]; commonHeaders: { to: string[] } }
  }
  inner.mail.destination = [replyTo]
  inner.mail.commonHeaders.to = [replyTo]
  inner.mail.headers = []
  payload.Message = JSON.stringify(inner)
  payload.MessageId = 'sns-received-reply-1'
  const response = await handler(webhookRequest(payload))
  assert.equal(response.status, 200)
  assert.equal(replies.calls[0]?.correlation, 'reply_address')
  assert.equal(replies.calls[0]?.notificationId, sent.notificationId)
})

test('replies off ignores inbound mail and still marks delivered', async () => {
  const { notifications, handler, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
    clock: createClock(),
  })
  const sent = await sendEmail(notifications, 'ses-replies-off')
  const inbound = await handler(webhookRequest(loadFixture('received-thread.json')))
  assert.equal(inbound.status, 200)
  const delivered = await handler(webhookRequest(loadFixture('delivery.json')))
  assert.equal(delivered.status, 200)
  const driver = await openDriver(databaseUrl)
  try {
    const tables = await driver.get<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'notivora_inbound_messages'",
    )
    const delivery = await driver.get<{ status: string }>(
      'SELECT status FROM notivora_deliveries WHERE notification_id = ? AND channel = ?',
      [sent.notificationId, 'email'],
    )
    assert.equal(tables, undefined)
    assert.equal(delivery?.status, 'delivered')
  } finally {
    await driver.close()
  }
})

test('inbound text longer than 8192 is truncated', async () => {
  const { notifications, handler, replies, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_REPLIES],
    clock: createClock(),
  })
  await sendEmail(notifications, 'ses-trunc', { expectsReply: true })
  const payload = loadFixture('received-thread.json')
  const inner = JSON.parse(String(payload.Message)) as { content: string }
  inner.content = `Z${'a'.repeat(8192)}`
  payload.Message = JSON.stringify(inner)
  payload.MessageId = 'sns-received-trunc-1'
  const response = await handler(webhookRequest(payload))
  assert.equal(response.status, 200)
  assert.equal(replies.calls[0]?.text?.length, 8192)
  const driver = await openDriver(databaseUrl)
  try {
    const inbound = await driver.get<{ text: string | null }>('SELECT text FROM notivora_inbound_messages')
    assert.equal(inbound?.text?.length, 8192)
  } finally {
    await driver.close()
  }
})

test('a verified subscription confirmation fetches only an SNS SubscribeURL', async () => {
  const fetched: string[] = []
  const client = createNotivoraWithOptions({
    databaseUrl: sqliteMemoryUrl(`ses-subscribe-${Date.now()}`),
    features: [...FEATURES],
    sesClient: createSesFakeClient().client,
    sesFallback: {
      region: 'eu-west-1',
      accessKeyId: 'ses_test_helper_key',
      secretAccessKey: 'ses_test_helper_secret',
      from: 'noreply@notivora.test',
    },
    sesIncludeEnv: false,
    snsVerifier: () => true,
    fetch: async (url) => {
      fetched.push(url)
      return new Response('ok', { status: 200 })
    },
  })
  await client.migrate()
  const allowed = await client.handleSesWebhook({
    rawBody: JSON.stringify(loadFixture('subscribe.json')),
    headers: new Headers(),
  })
  assert.equal(allowed.status, 200)
  assert.equal(fetched.length, 1)
  const denied = {
    ...loadFixture('subscribe.json'),
    MessageId: 'sns-subscribe-bad',
    SubscribeURL: 'https://evil.example/confirm',
  }
  const rejected = await client.handleSesWebhook({
    rawBody: JSON.stringify(denied),
    headers: new Headers(),
  })
  assert.equal(rejected.status, 200)
  assert.equal(fetched.length, 1)
})

test('a missing SES reply domain throws PROVIDER_NOT_CONFIGURED and does not send', async () => {
  const fake = createSesFakeClient()
  const client = createNotivoraWithOptions({
    databaseUrl: sqliteMemoryUrl(`ses-reply-domain-send-${Date.now()}`),
    features: ['in-app', 'ses', 'replies'],
    sesClient: fake.client,
    sesFallback: {
      region: 'eu-west-1',
      accessKeyId: 'ses_test_helper_key',
      secretAccessKey: 'ses_test_helper_secret',
      from: 'noreply@notivora.test',
    },
    sesIncludeEnv: false,
  })
  await client.migrate()
  await assert.rejects(
    () =>
      client.send({
        idempotencyKey: 'ses-reply-domain-missing',
        to: { subjectId: 'user-1', email: 'a@example.com' },
        category: 'transactional',
        channels: ['email'],
        inline: { title: 'Confirm', body: 'Can you confirm?' },
        expectsReply: true,
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'PROVIDER_NOT_CONFIGURED',
  )
  assert.equal(fake.requests.length, 0)
})

test('a workspace without a SES reply domain does not use another workspace domain', async () => {
  const previous = process.env.NOTIVORA_CONFIG_SECRET
  process.env.NOTIVORA_CONFIG_SECRET = 'notivora-config-secret-for-tests'
  const fake = createSesFakeClient()
  try {
    const client = createNotivoraWithOptions({
      databaseUrl: sqliteMemoryUrl(`ses-reply-domain-tenant-${Date.now()}`),
      features: ['in-app', 'ses', 'replies'],
      sesClient: fake.client,
      sesIncludeEnv: false,
    })
    await client.migrate()
    await client.config.setSecret({
      provider: 'ses',
      tenantId: 'ten_a',
      values: {
        NOTIVORA_SES_REGION: 'eu-west-1',
        NOTIVORA_SES_ACCESS_KEY_ID: 'ses_workspace_a_key',
        NOTIVORA_SES_SECRET_ACCESS_KEY: 'ses_workspace_a_secret',
        NOTIVORA_EMAIL_FROM: 'a@example.com',
      },
      actorSubjectId: 'admin-1',
    })
    await client.config.setSecret({
      provider: 'ses',
      tenantId: 'ten_b',
      values: {
        NOTIVORA_SES_REGION: 'eu-west-1',
        NOTIVORA_SES_ACCESS_KEY_ID: 'ses_workspace_b_key',
        NOTIVORA_SES_SECRET_ACCESS_KEY: 'ses_workspace_b_secret',
        NOTIVORA_EMAIL_FROM: 'b@example.com',
        NOTIVORA_REPLY_DOMAIN: 'b.reply.test',
      },
      actorSubjectId: 'admin-1',
    })
    await assert.rejects(
      () =>
        client.send({
          idempotencyKey: 'ses-reply-domain-tenant-a',
          tenantId: 'ten_a',
          to: { subjectId: 'user-1', email: 'a@example.com' },
          category: 'transactional',
          channels: ['email'],
          inline: { title: 'Confirm', body: 'Can you confirm?' },
          expectsReply: true,
        }),
      (error: unknown) => error instanceof Error && 'code' in error && error.code === 'PROVIDER_NOT_CONFIGURED',
    )
    assert.equal(fake.requests.length, 0)
    const sent = await client.send({
      idempotencyKey: 'ses-reply-domain-tenant-b',
      tenantId: 'ten_b',
      to: { subjectId: 'user-1', email: 'b@example.com' },
      category: 'transactional',
      channels: ['email'],
      inline: { title: 'Confirm', body: 'Can you confirm?' },
      expectsReply: true,
    })
    assert.equal(sent.status, 'sent')
    const replyTo = fake.requests[0]?.Content.Simple.Headers?.find((header) => header.Name === 'Reply-To')?.Value ?? ''
    assert.equal(replyTo.endsWith('@b.reply.test'), true)
  } finally {
    if (previous === undefined) delete process.env.NOTIVORA_CONFIG_SECRET
    else process.env.NOTIVORA_CONFIG_SECRET = previous
  }
})

test('doctor never prints the inbound SES body', async () => {
  const marker = 'SES_INBOUND_BODY_MARKER_DO_NOT_LEAK'
  const { notifications, handler } = await createNotivoraForTests({
    features: [...FEATURES_REPLIES],
    clock: createClock(),
  })
  await sendEmail(notifications, 'ses-doctor-body', { expectsReply: true })
  const payload = loadFixture('received-thread.json')
  const inner = JSON.parse(String(payload.Message)) as { content: string }
  inner.content = marker
  payload.Message = JSON.stringify(inner)
  payload.MessageId = 'sns-received-doctor-1'
  assert.equal((await handler(webhookRequest(payload))).status, 200)
  const report = await notifications.doctor()
  assert.equal(JSON.stringify(report).includes(marker), false)
})

test('certificate URLs outside the SNS host rule write zero rows', async () => {
  const { notifications, handler, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES],
    clock: createClock(),
  })
  await sendEmail(notifications, 'ses-cert-allowlist')
  const urls = [
    'https://sns.amazonaws.com/cert.pem',
    'https://sns.eu-west-1.amazonaws.com.evil.example/cert.pem',
    'https://user:pass@sns.eu-west-1.amazonaws.com/cert.pem',
    'https://sns.eu-west-1.amazonaws.com:8443/cert.pem',
  ]
  for (const SigningCertURL of urls) {
    const response = await handler(webhookRequest({ ...loadFixture('bounce.json'), SigningCertURL }))
    assert.equal(response.status, 401)
    assert.equal(((await response.json()) as { code: string }).code, 'INBOUND_SIGNATURE_INVALID')
  }
  const driver = await openDriver(databaseUrl)
  try {
    const events = await driver.get<{ count: number }>('SELECT COUNT(*) AS count FROM notivora_provider_events')
    const suppressions = await driver.get<{ count: number }>('SELECT COUNT(*) AS count FROM notivora_suppressions')
    assert.equal(events?.count, 0)
    assert.equal(suppressions?.count, 0)
  } finally {
    await driver.close()
  }
})

test('In-Reply-To with an amazonses suffix still matches provider_thread', async () => {
  const { notifications, handler, replies } = await createNotivoraForTests({
    features: [...FEATURES_REPLIES],
    clock: createClock(),
  })
  const sent = await sendEmail(notifications, 'ses-thread-suffix', { expectsReply: true })
  const payload = loadFixture('received-thread.json')
  const inner = JSON.parse(String(payload.Message)) as {
    mail: { headers: Array<{ name: string; value: string }> }
  }
  inner.mail.headers = [{ name: 'In-Reply-To', value: '<ses-message-1@email.amazonses.com>' }]
  payload.Message = JSON.stringify(inner)
  payload.MessageId = 'sns-received-suffix-1'
  const response = await handler(webhookRequest(payload))
  assert.equal(response.status, 200)
  assert.equal(replies.calls[0]?.correlation, 'provider_thread')
  assert.equal(replies.calls[0]?.notificationId, sent.notificationId)
})

test('raw MIME content supplies In-Reply-To when receipt headers are omitted', async () => {
  const { notifications, handler, replies } = await createNotivoraForTests({
    features: [...FEATURES_REPLIES],
    clock: createClock(),
  })
  const sent = await sendEmail(notifications, 'ses-raw-mime', { expectsReply: true })
  const payload = loadFixture('received-thread.json')
  const inner = JSON.parse(String(payload.Message)) as {
    mail: { headers: unknown[] }
    content: string
  }
  inner.mail.headers = []
  inner.content = [
    'From: a@example.com',
    'To: inbox@reply.notivora.test',
    'In-Reply-To: <ses-message-1@email.amazonses.com>',
    'Subject: Re: Confirm',
    '',
    'Yes, confirmed from raw MIME.',
  ].join('\r\n')
  payload.Message = JSON.stringify(inner)
  payload.MessageId = 'sns-received-raw-1'
  const response = await handler(webhookRequest(payload))
  assert.equal(response.status, 200)
  assert.equal(replies.calls[0]?.correlation, 'provider_thread')
  assert.equal(replies.calls[0]?.notificationId, sent.notificationId)
  assert.equal(replies.calls[0]?.text, 'Yes, confirmed from raw MIME.')
})

test('one open window and no headers correlate as latest_open_window', async () => {
  const { notifications, handler, replies } = await createNotivoraForTests({
    features: [...FEATURES_REPLIES],
    clock: createClock(),
  })
  const sent = await sendEmail(notifications, 'ses-one-window', { expectsReply: true })
  const payload = loadFixture('received-ambiguous.json')
  payload.MessageId = 'sns-received-one-window-1'
  const response = await handler(webhookRequest(payload))
  assert.equal(response.status, 200)
  assert.equal(replies.calls[0]?.correlation, 'latest_open_window')
  assert.equal(replies.calls[0]?.notificationId, sent.notificationId)
})

test('missing peer returns PEER_MISSING and leaves the notification count unchanged', async () => {
  const databaseUrl = sqliteMemoryUrl(`ses-peer-${Date.now()}`)
  const client = createNotivoraWithOptions({
    databaseUrl,
    features: [...FEATURES],
    sesFallback: {
      region: 'eu-west-1',
      accessKeyId: 'ses_test_helper_key',
      secretAccessKey: 'ses_test_helper_secret',
      from: 'noreply@notivora.test',
    },
    sesIncludeEnv: false,
    snsVerifier: () => true,
  })
  await client.migrate()
  const before = await openDriver(databaseUrl)
  let beforeCount = 0
  try {
    beforeCount = (await before.get<{ count: number }>('SELECT COUNT(*) AS count FROM notivora_notifications'))?.count ?? 0
  } finally {
    await before.close()
  }
  const result = await client.handleSesWebhook({
    rawBody: JSON.stringify(loadFixture('bounce.json')),
    headers: new Headers(),
  })
  assert.equal(result.status, 501)
  assert.equal(result.body.code, 'PEER_MISSING')
  const after = await openDriver(databaseUrl)
  try {
    const notifications = await after.get<{ count: number }>('SELECT COUNT(*) AS count FROM notivora_notifications')
    const events = await after.get<{ count: number }>('SELECT COUNT(*) AS count FROM notivora_provider_events')
    assert.equal(notifications?.count, beforeCount)
    assert.equal(events?.count, 0)
  } finally {
    await after.close()
  }
})

test('a workspace SES inbound path does not attach another workspace window', async () => {
  const previous = process.env.NOTIVORA_CONFIG_SECRET
  process.env.NOTIVORA_CONFIG_SECRET = 'notivora-config-secret-for-tests'
  const databaseUrl = sqliteMemoryUrl(`ses-workspace-inbound-${Date.now()}`)
  try {
    const ses = createSesFakeClient()
    const client = createNotivoraWithOptions({
      databaseUrl,
      features: [...FEATURES_REPLIES],
      sesClient: ses.client,
      snsVerifier: () => true,
      sesIncludeEnv: false,
      clock: createClock(),
    })
    await client.migrate()
    await client.config.setSecret({
      tenantId: 'ten_a',
      provider: 'ses',
      values: {
        NOTIVORA_SES_REGION: 'eu-west-1',
        NOTIVORA_SES_ACCESS_KEY_ID: 'ses_a_key',
        NOTIVORA_SES_SECRET_ACCESS_KEY: 'ses_a_secret',
        NOTIVORA_EMAIL_FROM: 'a@example.com',
        NOTIVORA_REPLY_DOMAIN: 'reply-a.example.com',
      },
      actorSubjectId: 'admin-1',
    })
    await client.config.setSecret({
      tenantId: 'ten_b',
      provider: 'ses',
      values: {
        NOTIVORA_SES_REGION: 'eu-west-1',
        NOTIVORA_SES_ACCESS_KEY_ID: 'ses_b_key',
        NOTIVORA_SES_SECRET_ACCESS_KEY: 'ses_b_secret',
        NOTIVORA_EMAIL_FROM: 'b@example.com',
        NOTIVORA_REPLY_DOMAIN: 'reply-b.example.com',
      },
      actorSubjectId: 'admin-1',
    })
    const sentA = await client.send({
      idempotencyKey: 'ses-workspace-inbound-a',
      tenantId: 'ten_a',
      to: { subjectId: 'user-a', email: 'a@example.com' },
      category: 'transactional',
      channels: ['email'],
      inline: { title: 'Confirm', body: 'Can you confirm?' },
      expectsReply: true,
    })
    const missing = await client.handleSesWebhook({
      rawBody: JSON.stringify(loadFixture('received-thread.json')),
      headers: new Headers(),
      tenantId: 'ten_b',
    })
    assert.equal(missing.status, 200)
    const driver = await openDriver(databaseUrl)
    try {
      const window = await driver.get<{ status: string }>(
        'SELECT status FROM notivora_reply_windows WHERE notification_id = ?',
        [sentA.notificationId],
      )
      const inbound = await driver.get<{ notification_id: string | null }>(
        'SELECT notification_id FROM notivora_inbound_messages',
      )
      assert.equal(window?.status, 'open')
      assert.equal(inbound?.notification_id === sentA.notificationId, false)
    } finally {
      await driver.close()
    }
  } finally {
    if (previous === undefined) delete process.env.NOTIVORA_CONFIG_SECRET
    else process.env.NOTIVORA_CONFIG_SECRET = previous
  }
})
