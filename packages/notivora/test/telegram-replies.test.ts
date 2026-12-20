import assert from 'node:assert/strict'
import test from 'node:test'
import type { Clock } from '../dist/clock.js'
import { createNotivoraHandler } from '../dist/http/index.js'
import { createNotivoraWithOptions } from '../dist/server/create.js'
import { createNotivoraForTests, createTelegramFakeFetch } from '../dist/testing/index.js'
import { openDriver, sqliteMemoryUrl } from '../dist/storage/driver.js'

const FEATURES_ON = ['in-app', 'telegram', 'replies', 'actions'] as const
const WEBHOOK_SECRET = 'telegram_test_helper_webhook'
const CHAT_ID = '424242'
const PLANTED_BYTES = 'TELEGRAM_AUDIO_BYTES_BASE64_DO_NOT_STORE'
const PLANTED_TEXT = 'TELEGRAM_REPLY_TEXT_DO_NOT_LEAK'

function createClock(start = '2026-01-01T00:00:00.000Z'): Clock & { advance(ms: number): void } {
  let current = new Date(start)
  return {
    now() {
      return current
    },
    advance(ms: number) {
      current = new Date(current.getTime() + ms)
    },
  }
}

function startCodeFromUrl(url: string): string {
  const code = new URL(url).searchParams.get('start')
  assert.ok(code)
  return code
}

async function postTelegram(
  handler: (request: Request) => Promise<Response>,
  payload: unknown,
  secret = WEBHOOK_SECRET,
) {
  return handler(
    new Request('http://notivora.local/notivora/webhooks/telegram', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-telegram-bot-api-secret-token': secret,
      },
      body: JSON.stringify(payload),
    }),
  )
}

async function bindChat(
  handler: (request: Request) => Promise<Response>,
  subjectId = 'user-1',
  secret = WEBHOOK_SECRET,
) {
  const created = await handler(
    new Request('http://notivora.local/notivora/links/telegram', {
      method: 'POST',
      headers: { 'x-subject-id': subjectId },
    }),
  )
  assert.equal(created.status, 200)
  const link = (await created.json()) as { url: string }
  const started = await postTelegram(
    handler,
    {
      update_id: 1,
      message: { message_id: 1, chat: { id: Number(CHAT_ID) }, text: `/start ${startCodeFromUrl(link.url)}` },
    },
    secret,
  )
  assert.equal(started.status, 200)
}

async function sendAsk(
  notifications: {
    send(input: {
      idempotencyKey: string
      to: { subjectId: string }
      category: 'transactional'
      channels: ['telegram']
      inline: { body: string }
      expectsReply: true
      actions?: Array<{ id: string; label: string }>
    }): Promise<{ notificationId: string }>
  },
  key: string,
) {
  return notifications.send({
    idempotencyKey: key,
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['telegram'],
    inline: { body: 'Can you confirm?' },
    expectsReply: true,
  })
}

test('a secret mismatch writes nothing, including no consumed link token', async () => {
  const { handler, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_ON],
  })
  const created = await handler(
    new Request('http://notivora.local/notivora/links/telegram', {
      method: 'POST',
      headers: { 'x-subject-id': 'user-1' },
    }),
  )
  const link = (await created.json()) as { url: string }
  const code = startCodeFromUrl(link.url)
  const rejected = await postTelegram(
    handler,
    {
      update_id: 2,
      message: { message_id: 2, chat: { id: Number(CHAT_ID) }, text: `/start ${code}` },
    },
    'wrong-secret',
  )
  assert.equal(rejected.status, 401)
  const driver = await openDriver(databaseUrl)
  try {
    const token = await driver.get<{ consumed_at: string | null }>(
      'SELECT consumed_at FROM notivora_link_tokens',
    )
    const endpoints = await driver.get<{ count: number }>('SELECT COUNT(*) AS count FROM notivora_endpoints')
    const inbound = await driver.get<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'notivora_inbound_messages'",
    )
    assert.equal(token?.consumed_at, null)
    assert.equal(endpoints?.count, 0)
    assert.equal(inbound?.name, 'notivora_inbound_messages')
    const rows = await driver.get<{ count: number }>('SELECT COUNT(*) AS count FROM notivora_inbound_messages')
    assert.equal(rows?.count, 0)
  } finally {
    await driver.close()
  }
})

test('/start still binds and does not create an inbound message', async () => {
  const { handler, replies, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_ON],
  })
  await bindChat(handler)
  assert.equal(replies.calls.length, 0)
  const driver = await openDriver(databaseUrl)
  try {
    const endpoints = await driver.get<{ count: number }>('SELECT COUNT(*) AS count FROM notivora_endpoints')
    const inbound = await driver.get<{ count: number }>('SELECT COUNT(*) AS count FROM notivora_inbound_messages')
    assert.equal(endpoints?.count, 1)
    assert.equal(inbound?.count, 0)
  } finally {
    await driver.close()
  }
})

test('a reply_to of a known message id calls onReply with provider_thread', async () => {
  const { notifications, handler, replies, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_ON],
  })
  await bindChat(handler)
  const sent = await sendAsk(notifications, 'reply-telegram-thread')
  const driver = await openDriver(databaseUrl)
  let messageId = ''
  try {
    const delivery = await driver.get<{ provider_message_id: string | null }>(
      'SELECT provider_message_id FROM notivora_deliveries WHERE notification_id = ?',
      [sent.notificationId],
    )
    messageId = delivery?.provider_message_id ?? ''
  } finally {
    await driver.close()
  }
  const response = await postTelegram(handler, {
    update_id: 10,
    message: {
      message_id: 10,
      chat: { id: Number(CHAT_ID) },
      text: 'Yes, confirmed.',
      reply_to_message: { message_id: Number(messageId) },
    },
  })
  assert.equal(response.status, 200)
  assert.equal(replies.calls.length, 1)
  assert.equal(replies.calls[0]?.correlation, 'provider_thread')
  assert.equal(replies.calls[0]?.notificationId, sent.notificationId)
  assert.equal(replies.calls[0]?.text, 'Yes, confirmed.')
  const after = await openDriver(databaseUrl)
  try {
    const window = await after.get<{ status: string; channel: string; address: string | null }>(
      'SELECT status, channel, address FROM notivora_reply_windows',
    )
    assert.equal(window?.status, 'answered')
    assert.equal(window?.channel, 'telegram')
    assert.equal(window?.address, CHAT_ID)
  } finally {
    await after.close()
  }
})

test('reply_to_message_id of a known message id calls onReply with provider_thread', async () => {
  const { notifications, handler, replies, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_ON],
  })
  await bindChat(handler)
  const sent = await sendAsk(notifications, 'reply-telegram-thread-id')
  const driver = await openDriver(databaseUrl)
  let messageId = ''
  try {
    const delivery = await driver.get<{ provider_message_id: string | null }>(
      'SELECT provider_message_id FROM notivora_deliveries WHERE notification_id = ?',
      [sent.notificationId],
    )
    messageId = delivery?.provider_message_id ?? ''
  } finally {
    await driver.close()
  }
  const response = await postTelegram(handler, {
    update_id: 11,
    message: {
      message_id: 11,
      chat: { id: Number(CHAT_ID) },
      text: 'Yes, confirmed.',
      reply_to_message_id: Number(messageId),
    },
  })
  assert.equal(response.status, 200)
  assert.equal(replies.calls.length, 1)
  assert.equal(replies.calls[0]?.correlation, 'provider_thread')
  assert.equal(replies.calls[0]?.notificationId, sent.notificationId)
})

test('one open window and no reply_to stores latest_open_window', async () => {
  const { notifications, handler, replies } = await createNotivoraForTests({
    features: [...FEATURES_ON],
  })
  await bindChat(handler)
  const sent = await sendAsk(notifications, 'reply-telegram-one')
  const response = await postTelegram(handler, {
    update_id: 14,
    message: { message_id: 14, chat: { id: Number(CHAT_ID) }, text: 'Yes.' },
  })
  assert.equal(response.status, 200)
  assert.equal(replies.calls[0]?.correlation, 'latest_open_window')
  assert.equal(replies.calls[0]?.notificationId, sent.notificationId)
})

test('two open windows and no reply_to store ambiguous', async () => {
  const { notifications, handler, replies, actions, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_ON],
  })
  await bindChat(handler)
  await notifications.send({
    idempotencyKey: 'reply-telegram-amb-1',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['telegram'],
    inline: { body: 'First?' },
    expectsReply: true,
    actions: [{ id: 'approve', label: 'Approve' }],
  })
  await notifications.send({
    idempotencyKey: 'reply-telegram-amb-2',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['telegram'],
    inline: { body: 'Second?' },
    expectsReply: true,
    actions: [{ id: 'approve', label: 'Approve' }],
  })
  const response = await postTelegram(handler, {
    update_id: 11,
    message: { message_id: 11, chat: { id: Number(CHAT_ID) }, text: 'Which one?' },
  })
  assert.equal(response.status, 200)
  assert.equal(replies.calls[0]?.correlation, 'ambiguous')
  assert.equal(actions.calls.length, 0)
  const driver = await openDriver(databaseUrl)
  try {
    const inbound = await driver.all<{ correlation: string; window_id: string | null }>(
      'SELECT correlation, window_id FROM notivora_inbound_messages',
    )
    const windows = await driver.all<{ status: string }>('SELECT status FROM notivora_reply_windows')
    assert.equal(inbound.length, 1)
    assert.equal(inbound[0]?.correlation, 'ambiguous')
    assert.equal(inbound[0]?.window_id, null)
    assert.equal(windows.every((row) => row.status === 'open'), true)
  } finally {
    await driver.close()
  }
})

test('a voice message stores file_id and the row has no audio bytes', async () => {
  const { notifications, handler, replies, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_ON, 'twilio-whatsapp'],
  })
  await bindChat(handler)
  await notifications.send({
    idempotencyKey: 'reply-telegram-voice',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['telegram'],
    inline: { body: 'Send a voice note.' },
    expectsReply: { accept: ['text', 'audio'] },
  })
  const response = await postTelegram(handler, {
    update_id: 12,
    message: {
      message_id: 12,
      chat: { id: Number(CHAT_ID) },
      voice: {
        file_id: 'voice-file-1',
        mime_type: 'audio/ogg',
        file_size: 24,
        file_bytes: PLANTED_BYTES,
      },
    },
  })
  assert.equal(response.status, 200)
  assert.equal(replies.calls[0]?.media?.providerMediaId, 'voice-file-1')
  assert.equal(replies.calls[0]?.media?.kind, 'audio')
  const driver = await openDriver(databaseUrl)
  try {
    const inbound = await driver.get<{ id: string; text: string | null; media_json: string | null }>(
      'SELECT id, text, media_json FROM notivora_inbound_messages',
    )
    assert.equal(inbound?.text, null)
    assert.equal(JSON.stringify(inbound).includes(PLANTED_BYTES), false)
    assert.equal((inbound?.text ?? '').includes(PLANTED_BYTES), false)
    const media = JSON.parse(inbound?.media_json ?? 'null') as { providerMediaId?: string; kind?: string }
    assert.equal(media.providerMediaId, 'voice-file-1')
    assert.equal(media.kind, 'audio')
    await assert.rejects(
      () => notifications.media.fetch(inbound?.id ?? ''),
      (error: unknown) => error instanceof Error && 'code' in error && error.code === 'FEATURE_NOT_ENABLED',
    )
  } finally {
    await driver.close()
  }
})

test('a message from an unbound chat writes nothing', async () => {
  const { notifications, handler, replies, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_ON],
  })
  await sendAsk(notifications, 'reply-telegram-unbound')
  const response = await postTelegram(handler, {
    update_id: 13,
    message: { message_id: 13, chat: { id: 999001 }, text: 'Hello?' },
  })
  assert.equal(response.status, 200)
  assert.equal(replies.calls.length, 0)
  const driver = await openDriver(databaseUrl)
  try {
    const inbound = await driver.get<{ count: number }>('SELECT COUNT(*) AS count FROM notivora_inbound_messages')
    const events = await driver.get<{ count: number }>(
      "SELECT COUNT(*) AS count FROM notivora_provider_events WHERE provider = 'telegram'",
    )
    assert.equal(inbound?.count, 0)
    assert.equal(events?.count, 0)
  } finally {
    await driver.close()
  }
})

test('replay of the same update id does not double-insert', async () => {
  const { notifications, handler, replies, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_ON],
  })
  await bindChat(handler)
  await sendAsk(notifications, 'reply-telegram-dup')
  const payload = {
    update_id: 15,
    message: { message_id: 15, chat: { id: Number(CHAT_ID) }, text: 'Once.' },
  }
  assert.equal((await postTelegram(handler, payload)).status, 200)
  assert.equal((await postTelegram(handler, payload)).status, 200)
  assert.equal(replies.calls.length, 1)
  const driver = await openDriver(databaseUrl)
  try {
    const inbound = await driver.get<{ count: number }>('SELECT COUNT(*) AS count FROM notivora_inbound_messages')
    const events = await driver.get<{ count: number }>(
      "SELECT COUNT(*) AS count FROM notivora_provider_events WHERE provider = 'telegram'",
    )
    assert.equal(inbound?.count, 1)
    assert.equal(events?.count, 1)
  } finally {
    await driver.close()
  }
})

test('inbound text longer than 8192 is truncated', async () => {
  const { notifications, handler, replies, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_ON],
  })
  await bindChat(handler)
  await sendAsk(notifications, 'reply-telegram-trunc')
  const long = `Z${'a'.repeat(8192)}`
  const response = await postTelegram(handler, {
    update_id: 16,
    message: { message_id: 16, chat: { id: Number(CHAT_ID) }, text: long },
  })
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

test('a secret mismatch on a reply writes nothing', async () => {
  const { notifications, handler, replies, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_ON],
  })
  await bindChat(handler)
  await sendAsk(notifications, 'reply-telegram-bad-secret')
  const rejected = await postTelegram(
    handler,
    {
      update_id: 17,
      message: { message_id: 17, chat: { id: Number(CHAT_ID) }, text: PLANTED_TEXT },
    },
    'wrong-secret',
  )
  assert.equal(rejected.status, 401)
  assert.equal(replies.calls.length, 0)
  const driver = await openDriver(databaseUrl)
  try {
    const inbound = await driver.get<{ count: number }>('SELECT COUNT(*) AS count FROM notivora_inbound_messages')
    assert.equal(inbound?.count, 0)
  } finally {
    await driver.close()
  }
})

test('reply_to_message.chat does not override message.chat', async () => {
  const { notifications, handler, replies } = await createNotivoraForTests({
    features: [...FEATURES_ON],
  })
  await bindChat(handler)
  const sent = await sendAsk(notifications, 'reply-telegram-nested-chat')
  const response = await handler(
    new Request('http://notivora.local/notivora/webhooks/telegram', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-telegram-bot-api-secret-token': WEBHOOK_SECRET,
      },
      body: `{"update_id":18,"message":{"message_id":18,"reply_to_message":{"message_id":42,"chat":{"id":1}},"chat":{"id":${CHAT_ID}},"text":"Nested."}}`,
    }),
  )
  assert.equal(response.status, 200)
  assert.equal(replies.calls[0]?.correlation, 'provider_thread')
  assert.equal(replies.calls[0]?.notificationId, sent.notificationId)
})

test('a large chat id reply keeps every digit', async () => {
  const chatId = '9007199254740993'
  const { notifications, handler, replies, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_ON],
  })
  const created = await handler(
    new Request('http://notivora.local/notivora/links/telegram', {
      method: 'POST',
      headers: { 'x-subject-id': 'user-1' },
    }),
  )
  const link = (await created.json()) as { url: string }
  const started = await handler(
    new Request('http://notivora.local/notivora/webhooks/telegram', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-telegram-bot-api-secret-token': WEBHOOK_SECRET,
      },
      body: `{"update_id":1,"message":{"message_id":1,"chat":{"id":${chatId}},"text":"/start ${startCodeFromUrl(link.url)}"}}`,
    }),
  )
  assert.equal(started.status, 200)
  const sent = await sendAsk(notifications, 'reply-telegram-large-chat')
  const response = await handler(
    new Request('http://notivora.local/notivora/webhooks/telegram', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-telegram-bot-api-secret-token': WEBHOOK_SECRET,
      },
      body: `{"update_id":19,"message":{"message_id":19,"chat":{"id":${chatId}},"text":"Large."}}`,
    }),
  )
  assert.equal(response.status, 200)
  assert.equal(replies.calls[0]?.notificationId, sent.notificationId)
  const driver = await openDriver(databaseUrl)
  try {
    const endpoint = await driver.get<{ address: string }>('SELECT address FROM notivora_endpoints')
    assert.equal(endpoint?.address, chatId)
  } finally {
    await driver.close()
  }
})

test('a voice note on a text-only window stores the pointer and leaves the window open', async () => {
  const { notifications, handler, replies, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_ON],
  })
  await bindChat(handler)
  await sendAsk(notifications, 'reply-telegram-text-only-voice')
  const response = await postTelegram(handler, {
    update_id: 20,
    message: {
      message_id: 20,
      chat: { id: Number(CHAT_ID) },
      voice: { file_id: 'voice-file-2', mime_type: 'audio/ogg', file_size: 12 },
    },
  })
  assert.equal(response.status, 200)
  assert.equal(replies.calls[0]?.correlation, 'ambiguous')
  assert.equal(replies.calls[0]?.media?.providerMediaId, 'voice-file-2')
  const driver = await openDriver(databaseUrl)
  try {
    const window = await driver.get<{ status: string }>('SELECT status FROM notivora_reply_windows')
    assert.equal(window?.status, 'open')
  } finally {
    await driver.close()
  }
})

test('an expired window stores ambiguous and does not call onReply', async () => {
  const clock = createClock()
  const { notifications, handler, replies, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_ON],
    clock,
  })
  await bindChat(handler)
  await notifications.send({
    idempotencyKey: 'reply-telegram-expired',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['telegram'],
    inline: { body: 'Soon?' },
    expectsReply: { ttlSeconds: 1 },
  })
  clock.advance(2000)
  const response = await postTelegram(handler, {
    update_id: 21,
    message: { message_id: 21, chat: { id: Number(CHAT_ID) }, text: 'Late.' },
  })
  assert.equal(response.status, 200)
  assert.equal(replies.calls.length, 0)
  const driver = await openDriver(databaseUrl)
  try {
    const inbound = await driver.get<{ correlation: string }>('SELECT correlation FROM notivora_inbound_messages')
    const window = await driver.get<{ status: string }>('SELECT status FROM notivora_reply_windows')
    assert.equal(inbound?.correlation, 'ambiguous')
    assert.equal(window?.status, 'expired')
  } finally {
    await driver.close()
  }
})

test('policy until_expiry keeps the Telegram window open', async () => {
  const { notifications, handler, replies, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_ON],
  })
  await bindChat(handler)
  await notifications.send({
    idempotencyKey: 'reply-telegram-until',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['telegram'],
    inline: { body: 'Any update?' },
    expectsReply: { policy: 'until_expiry' },
  })
  for (const [updateId, text] of [
    [22, 'First.'],
    [23, 'Second.'],
  ] as const) {
    const response = await postTelegram(handler, {
      update_id: updateId,
      message: { message_id: updateId, chat: { id: Number(CHAT_ID) }, text },
    })
    assert.equal(response.status, 200)
  }
  assert.equal(replies.calls.length, 2)
  const driver = await openDriver(databaseUrl)
  try {
    const window = await driver.get<{ status: string }>('SELECT status FROM notivora_reply_windows')
    assert.equal(window?.status, 'open')
  } finally {
    await driver.close()
  }
})

test('a custom prefix mounts the Telegram reply webhook', async () => {
  const { notifications, handler, replies } = await createNotivoraForTests({
    features: [...FEATURES_ON],
    prefix: '/hooks',
  })
  const created = await handler(
    new Request('http://notivora.local/hooks/links/telegram', {
      method: 'POST',
      headers: { 'x-subject-id': 'user-1' },
    }),
  )
  assert.equal(created.status, 200)
  const link = (await created.json()) as { url: string }
  const started = await handler(
    new Request('http://notivora.local/hooks/webhooks/telegram', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-telegram-bot-api-secret-token': WEBHOOK_SECRET,
      },
      body: JSON.stringify({
        update_id: 1,
        message: { message_id: 1, chat: { id: Number(CHAT_ID) }, text: `/start ${startCodeFromUrl(link.url)}` },
      }),
    }),
  )
  assert.equal(started.status, 200)
  const sent = await sendAsk(notifications, 'reply-telegram-prefix')
  const response = await handler(
    new Request('http://notivora.local/hooks/webhooks/telegram', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-telegram-bot-api-secret-token': WEBHOOK_SECRET,
      },
      body: JSON.stringify({
        update_id: 24,
        message: { message_id: 24, chat: { id: Number(CHAT_ID) }, text: 'Prefixed.' },
      }),
    }),
  )
  assert.equal(response.status, 200)
  assert.equal(replies.calls[0]?.notificationId, sent.notificationId)
})

test('a workspace webhook secret does not validate a Telegram reply', async () => {
  const previous = process.env.NOTIVORA_CONFIG_SECRET
  process.env.NOTIVORA_CONFIG_SECRET = 'notivora-config-secret-for-tests'
  const installSecret = 'telegram-install-webhook-do-not-leak'
  const workspaceSecret = 'telegram-workspace-webhook-do-not-leak'
  try {
    const fake = createTelegramFakeFetch()
    const databaseUrl = sqliteMemoryUrl(`telegram-reply-workspace-${Date.now()}`)
    const client = createNotivoraWithOptions({
      databaseUrl,
      features: [...FEATURES_ON],
      fetch: fake.fetch,
      telegramFallback: {
        botToken: 'telegram_test_helper_token',
        webhookSecret: installSecret,
        botUsername: 'notivora_test_bot',
      },
      telegramIncludeEnv: false,
    })
    await client.migrate()
    await client.config.setSecret({
      tenantId: 'acme',
      provider: 'telegram',
      values: { NOTIVORA_TELEGRAM_WEBHOOK_SECRET: workspaceSecret },
      actorSubjectId: 'admin-1',
    })
    const handler = createNotivoraHandler({
      notifications: client,
      authenticate: async () => ({ subjectId: 'user-1' }),
    })
    const created = await handler(
      new Request('http://notivora.local/notivora/links/telegram', {
        method: 'POST',
        headers: { 'x-subject-id': 'user-1' },
      }),
    )
    const link = (await created.json()) as { url: string }
    const started = await postTelegram(
      handler,
      {
        update_id: 1,
        message: { message_id: 1, chat: { id: Number(CHAT_ID) }, text: `/start ${startCodeFromUrl(link.url)}` },
      },
      installSecret,
    )
    assert.equal(started.status, 200)
    await client.send({
      idempotencyKey: 'reply-telegram-workspace-secret',
      to: { subjectId: 'user-1' },
      category: 'transactional',
      channels: ['telegram'],
      inline: { body: 'Confirm?' },
      expectsReply: true,
    })
    const denied = await postTelegram(
      handler,
      {
        update_id: 25,
        message: { message_id: 25, chat: { id: Number(CHAT_ID) }, text: PLANTED_TEXT },
      },
      workspaceSecret,
    )
    assert.equal(denied.status, 401)
    const accepted = await postTelegram(
      handler,
      {
        update_id: 25,
        message: { message_id: 25, chat: { id: Number(CHAT_ID) }, text: PLANTED_TEXT },
      },
      installSecret,
    )
    assert.equal(accepted.status, 200)
    const report = await client.doctor()
    const config = await client.config.get()
    assert.equal(JSON.stringify(report).includes(installSecret), false)
    assert.equal(JSON.stringify(report).includes(workspaceSecret), false)
    assert.equal(JSON.stringify(report).includes(PLANTED_TEXT), false)
    assert.equal(JSON.stringify(config).includes(installSecret), false)
  } finally {
    if (previous === undefined) delete process.env.NOTIVORA_CONFIG_SECRET
    else process.env.NOTIVORA_CONFIG_SECRET = previous
  }
})

test('bare /start does not create an inbound reply', async () => {
  const { handler, replies, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_ON],
  })
  await bindChat(handler)
  const response = await postTelegram(handler, {
    update_id: 26,
    message: { message_id: 26, chat: { id: Number(CHAT_ID) }, text: '/start' },
  })
  assert.equal(response.status, 200)
  assert.equal(replies.calls.length, 0)
  const driver = await openDriver(databaseUrl)
  try {
    const inbound = await driver.get<{ count: number }>('SELECT COUNT(*) AS count FROM notivora_inbound_messages')
    assert.equal(inbound?.count, 0)
  } finally {
    await driver.close()
  }
})

test('a workspace Telegram path stores a reply with that workspace secret only', async () => {
  const previous = process.env.NOTIVORA_CONFIG_SECRET
  process.env.NOTIVORA_CONFIG_SECRET = 'notivora-config-secret-for-tests'
  const installSecret = 'telegram-install-webhook-path'
  const workspaceSecret = 'telegram-workspace-webhook-path'
  try {
    const fake = createTelegramFakeFetch()
    const databaseUrl = sqliteMemoryUrl(`telegram-reply-workspace-path-${Date.now()}`)
    const client = createNotivoraWithOptions({
      databaseUrl,
      features: [...FEATURES_ON],
      fetch: fake.fetch,
      telegramFallback: {
        botToken: 'telegram_test_helper_token',
        webhookSecret: installSecret,
        botUsername: 'notivora_test_bot',
      },
      telegramIncludeEnv: false,
    })
    await client.migrate()
    await client.config.setSecret({
      tenantId: 'acme',
      provider: 'telegram',
      values: {
        NOTIVORA_TELEGRAM_BOT_TOKEN: 'telegram_acme_token',
        NOTIVORA_TELEGRAM_WEBHOOK_SECRET: workspaceSecret,
        NOTIVORA_TELEGRAM_BOT_USERNAME: 'notivora_acme_bot',
      },
      actorSubjectId: 'admin-1',
    })
    const handler = createNotivoraHandler({
      notifications: client,
      authenticate: async () => ({ subjectId: 'user-1' }),
    })
    await bindChat(handler, 'user-1', installSecret)
    const sent = await client.send({
      idempotencyKey: 'reply-telegram-workspace-path',
      tenantId: 'acme',
      to: { subjectId: 'user-1' },
      category: 'transactional',
      channels: ['telegram'],
      inline: { body: 'Confirm?' },
      expectsReply: true,
    })
    const payload = {
      update_id: 30,
      message: { message_id: 30, chat: { id: Number(CHAT_ID) }, text: 'Yes.' },
    }
    const denied = await handler(
      new Request('http://notivora.local/notivora/webhooks/telegram/acme', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-telegram-bot-api-secret-token': installSecret,
        },
        body: JSON.stringify(payload),
      }),
    )
    assert.equal(denied.status, 401)
    const accepted = await handler(
      new Request('http://notivora.local/notivora/webhooks/telegram/acme', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-telegram-bot-api-secret-token': workspaceSecret,
        },
        body: JSON.stringify(payload),
      }),
    )
    assert.equal(accepted.status, 200)
    const driver = await openDriver(databaseUrl)
    try {
      const inbound = await driver.get<{ notification_id: string | null }>(
        'SELECT notification_id FROM notivora_inbound_messages',
      )
      assert.equal(inbound?.notification_id, sent.notificationId)
    } finally {
      await driver.close()
    }
  } finally {
    if (previous === undefined) delete process.env.NOTIVORA_CONFIG_SECRET
    else process.env.NOTIVORA_CONFIG_SECRET = previous
  }
})
