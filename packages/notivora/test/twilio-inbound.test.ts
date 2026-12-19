import assert from 'node:assert/strict'
import test from 'node:test'
import type { Clock } from '../dist/clock.js'
import { signTwilioRequest } from '../dist/channels/twilio-signature.js'
import { createNotivoraForTests } from '../dist/testing/index.js'
import { createNotivoraWithOptions } from '../dist/server/create.js'
import { createTwilioFakeFetch } from '../dist/testing/index.js'
import { openDriver, sqliteMemoryUrl } from '../dist/storage/driver.js'

const FEATURES_ON = ['in-app', 'twilio-sms', 'replies', 'actions'] as const
const CLOCK_START = '2026-01-01T00:00:00.000Z'
const AUTH_TOKEN = 'twilio_test_helper_token'
const PHONE = '+15555550199'
const PLANTED_BODY = 'TWILIO_BODY_MARKER_DO_NOT_LEAK'
const WEBHOOK_URL = 'http://notivora.local/notivora/webhooks/twilio'

function createClock(start = CLOCK_START): Clock {
  const current = new Date(start)
  return {
    now() {
      return current
    },
  }
}

function formBody(fields: Record<string, string>): string {
  return new URLSearchParams(fields).toString()
}

function webhookRequest(options: {
  fields: Record<string, string>
  token?: string
  signature?: string
  url?: string
}): Request {
  const url = options.url ?? WEBHOOK_URL
  const body = formBody(options.fields)
  const signature =
    options.signature ??
    signTwilioRequest({
      authToken: options.token ?? AUTH_TOKEN,
      url,
      params: options.fields,
    })
  return new Request(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'x-twilio-signature': signature,
    },
    body,
  })
}

async function sendAsk(
  notifications: {
    send(input: {
      idempotencyKey: string
      to: { subjectId: string; phone: string }
      category: 'transactional'
      channels: ['sms']
      inline: { body: string }
      expectsReply: true
      actions?: Array<{ id: string; label: string }>
    }): Promise<{ notificationId: string }>
  },
  key: string,
  phone = PHONE,
) {
  return notifications.send({
    idempotencyKey: key,
    to: { subjectId: 'user-1', phone },
    category: 'transactional',
    channels: ['sms'],
    inline: { body: 'Can you confirm?' },
    expectsReply: true,
  })
}

test('a bad signature writes zero rows', async () => {
  const { notifications, handler, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_ON],
    clock: createClock(),
  })
  await sendAsk(notifications, 'reply-twilio-bad-sig')
  const response = await handler(
    webhookRequest({
      fields: { MessageSid: 'SM_bad', From: PHONE, To: '+15555550100', Body: PLANTED_BODY },
      signature: 'not-a-valid-signature',
    }),
  )
  assert.equal(response.status, 401)
  assert.deepEqual(await response.json(), { code: 'INBOUND_SIGNATURE_INVALID' })
  const driver = await openDriver(databaseUrl)
  try {
    const events = await driver.get<{ count: number }>(
      "SELECT COUNT(*) AS count FROM notivora_provider_events WHERE provider = 'twilio'",
    )
    const inbound = await driver.get<{ count: number }>('SELECT COUNT(*) AS count FROM notivora_inbound_messages')
    assert.equal(events?.count, 0)
    assert.equal(inbound?.count, 0)
  } finally {
    await driver.close()
  }
})

test('one open window stores latest_open_window and a later MessageSid is ambiguous without onReply', async () => {
  const { notifications, handler, replies, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_ON],
    clock: createClock(),
  })
  const sent = await sendAsk(notifications, 'reply-twilio-one')
  const first = await handler(
    webhookRequest({
      fields: { MessageSid: 'SM_one', From: PHONE, To: '+15555550100', Body: 'Yes.' },
    }),
  )
  assert.equal(first.status, 200)
  assert.equal(replies.calls.length, 1)
  assert.equal(replies.calls[0]?.correlation, 'latest_open_window')
  assert.equal(replies.calls[0]?.notificationId, sent.notificationId)
  const second = await handler(
    webhookRequest({
      fields: { MessageSid: 'SM_two', From: PHONE, To: '+15555550100', Body: 'Again.' },
    }),
  )
  assert.equal(second.status, 200)
  assert.equal(replies.calls.length, 1)
  const driver = await openDriver(databaseUrl)
  try {
    const firstInbound = await driver.get<{ correlation: string; window_id: string | null }>(
      "SELECT correlation, window_id FROM notivora_inbound_messages WHERE provider_event_id = 'SM_one'",
    )
    const secondInbound = await driver.get<{ correlation: string; window_id: string | null }>(
      "SELECT correlation, window_id FROM notivora_inbound_messages WHERE provider_event_id = 'SM_two'",
    )
    const window = await driver.get<{ status: string; channel: string; address: string | null }>(
      'SELECT status, channel, address FROM notivora_reply_windows',
    )
    assert.equal(firstInbound?.correlation, 'latest_open_window')
    assert.equal(secondInbound?.correlation, 'ambiguous')
    assert.equal(secondInbound?.window_id, null)
    assert.equal(window?.status, 'answered')
    assert.equal(window?.channel, 'sms')
    assert.equal(window?.address, PHONE)
  } finally {
    await driver.close()
  }
})

test('two open windows store one ambiguous row and do not call onAction', async () => {
  const { notifications, handler, replies, actions, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_ON],
    clock: createClock(),
  })
  await notifications.send({
    idempotencyKey: 'reply-twilio-amb-1',
    to: { subjectId: 'user-1', phone: PHONE },
    category: 'transactional',
    channels: ['sms'],
    inline: { body: 'First?' },
    expectsReply: true,
    actions: [{ id: 'approve', label: 'Approve' }],
  })
  await notifications.send({
    idempotencyKey: 'reply-twilio-amb-2',
    to: { subjectId: 'user-1', phone: PHONE },
    category: 'transactional',
    channels: ['sms'],
    inline: { body: 'Second?' },
    expectsReply: true,
    actions: [{ id: 'approve', label: 'Approve' }],
  })
  const response = await handler(
    webhookRequest({
      fields: { MessageSid: 'SM_amb', From: PHONE, To: '+15555550100', Body: PLANTED_BODY },
    }),
  )
  assert.equal(response.status, 200)
  assert.equal(replies.calls.length, 1)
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

test('a whatsapp From does not create an SMS inbound row', async () => {
  const { notifications, handler, replies, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_ON],
    clock: createClock(),
  })
  await sendAsk(notifications, 'reply-twilio-whatsapp')
  const response = await handler(
    webhookRequest({
      fields: {
        MessageSid: 'SM_wa',
        From: 'whatsapp:+15555550199',
        To: 'whatsapp:+15555550100',
        Body: PLANTED_BODY,
      },
    }),
  )
  assert.equal(response.status, 200)
  assert.equal(replies.calls.length, 0)
  const driver = await openDriver(databaseUrl)
  try {
    const events = await driver.get<{ count: number }>(
      "SELECT COUNT(*) AS count FROM notivora_provider_events WHERE provider = 'twilio'",
    )
    const inbound = await driver.get<{ count: number }>('SELECT COUNT(*) AS count FROM notivora_inbound_messages')
    assert.equal(events?.count, 0)
    assert.equal(inbound?.count, 0)
  } finally {
    await driver.close()
  }
})

test('replay of the same MessageSid does not double-insert', async () => {
  const { notifications, handler, replies, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_ON],
    clock: createClock(),
  })
  await sendAsk(notifications, 'reply-twilio-dup')
  const request = () =>
    webhookRequest({
      fields: { MessageSid: 'SM_dup', From: PHONE, To: '+15555550100', Body: 'Once.' },
    })
  assert.equal((await handler(request())).status, 200)
  assert.equal((await handler(request())).status, 200)
  assert.equal(replies.calls.length, 1)
  const driver = await openDriver(databaseUrl)
  try {
    const inbound = await driver.get<{ count: number }>('SELECT COUNT(*) AS count FROM notivora_inbound_messages')
    const events = await driver.get<{ count: number }>(
      "SELECT COUNT(*) AS count FROM notivora_provider_events WHERE provider = 'twilio'",
    )
    assert.equal(inbound?.count, 1)
    assert.equal(events?.count, 1)
  } finally {
    await driver.close()
  }
})

test('a missing signature returns 401 and writes nothing', async () => {
  const { notifications, handler, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_ON],
    clock: createClock(),
  })
  await sendAsk(notifications, 'reply-twilio-missing-sig')
  const response = await handler(
    new Request(WEBHOOK_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: formBody({ MessageSid: 'SM_missing', From: PHONE, To: '+15555550100', Body: PLANTED_BODY }),
    }),
  )
  assert.equal(response.status, 401)
  assert.deepEqual(await response.json(), { code: 'INBOUND_SIGNATURE_INVALID' })
  const driver = await openDriver(databaseUrl)
  try {
    const events = await driver.get<{ count: number }>(
      "SELECT COUNT(*) AS count FROM notivora_provider_events WHERE provider = 'twilio'",
    )
    const inbound = await driver.get<{ count: number }>('SELECT COUNT(*) AS count FROM notivora_inbound_messages')
    assert.equal(events?.count, 0)
    assert.equal(inbound?.count, 0)
  } finally {
    await driver.close()
  }
})

test('inbound Body longer than 8192 is truncated', async () => {
  const { notifications, handler, replies, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_ON],
    clock: createClock(),
  })
  await sendAsk(notifications, 'reply-twilio-trunc')
  const long = `Z${'a'.repeat(8192)}`
  const response = await handler(
    webhookRequest({
      fields: { MessageSid: 'SM_trunc', From: PHONE, To: '+15555550100', Body: long },
    }),
  )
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

test('a formatted From still matches the stored SMS phone', async () => {
  const { notifications, handler, replies } = await createNotivoraForTests({
    features: [...FEATURES_ON],
    clock: createClock(),
  })
  const sent = await sendAsk(notifications, 'reply-twilio-format')
  const response = await handler(
    webhookRequest({
      fields: { MessageSid: 'SM_format', From: '+1 555-555-0199', To: '+15555550100', Body: 'Formatted.' },
    }),
  )
  assert.equal(response.status, 200)
  assert.equal(replies.calls[0]?.correlation, 'latest_open_window')
  assert.equal(replies.calls[0]?.notificationId, sent.notificationId)
})

test('a stored phone without a plus still matches Twilio From', async () => {
  const { notifications, handler, replies } = await createNotivoraForTests({
    features: [...FEATURES_ON],
    clock: createClock(),
  })
  const sent = await sendAsk(notifications, 'reply-twilio-digits', '15555550199')
  const response = await handler(
    webhookRequest({
      fields: { MessageSid: 'SM_digits', From: PHONE, To: '+15555550100', Body: 'Digits.' },
    }),
  )
  assert.equal(response.status, 200)
  assert.equal(replies.calls[0]?.correlation, 'latest_open_window')
  assert.equal(replies.calls[0]?.notificationId, sent.notificationId)
})

test('extra Twilio form fields are included in the signature', async () => {
  const { notifications, handler, replies } = await createNotivoraForTests({
    features: [...FEATURES_ON],
    clock: createClock(),
  })
  const sent = await sendAsk(notifications, 'reply-twilio-extra')
  const response = await handler(
    webhookRequest({
      fields: {
        MessageSid: 'SM_extra',
        From: PHONE,
        To: '+15555550100',
        Body: 'Extra.',
        AccountSid: 'ACtesthelper',
        SmsStatus: 'received',
        NumMedia: '0',
      },
    }),
  )
  assert.equal(response.status, 200)
  assert.equal(replies.calls[0]?.notificationId, sent.notificationId)
})

test('a query string on the webhook URL is part of the signature', async () => {
  const { notifications, handler, replies } = await createNotivoraForTests({
    features: [...FEATURES_ON],
    clock: createClock(),
  })
  const sent = await sendAsk(notifications, 'reply-twilio-query')
  const url = `${WEBHOOK_URL}?source=twilio`
  const response = await handler(
    webhookRequest({
      url,
      fields: { MessageSid: 'SM_query', From: PHONE, To: '+15555550100', Body: 'Query.' },
    }),
  )
  assert.equal(response.status, 200)
  assert.equal(replies.calls[0]?.notificationId, sent.notificationId)
})

test('an unknown From stores ambiguous and does not call onReply', async () => {
  const { notifications, handler, replies, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_ON],
    clock: createClock(),
  })
  await sendAsk(notifications, 'reply-twilio-unknown')
  const response = await handler(
    webhookRequest({
      fields: { MessageSid: 'SM_unknown', From: '+15555550999', To: '+15555550100', Body: 'Who?' },
    }),
  )
  assert.equal(response.status, 200)
  assert.equal(replies.calls.length, 0)
  const driver = await openDriver(databaseUrl)
  try {
    const inbound = await driver.get<{ correlation: string; window_id: string | null }>(
      'SELECT correlation, window_id FROM notivora_inbound_messages',
    )
    const window = await driver.get<{ status: string }>('SELECT status FROM notivora_reply_windows')
    assert.equal(inbound?.correlation, 'ambiguous')
    assert.equal(inbound?.window_id, null)
    assert.equal(window?.status, 'open')
  } finally {
    await driver.close()
  }
})

test('a signed webhook without MessageSid returns 400 and writes nothing', async () => {
  const { notifications, handler, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_ON],
    clock: createClock(),
  })
  await sendAsk(notifications, 'reply-twilio-no-sid')
  const response = await handler(
    webhookRequest({
      fields: { From: PHONE, To: '+15555550100', Body: PLANTED_BODY },
    }),
  )
  assert.equal(response.status, 400)
  const driver = await openDriver(databaseUrl)
  try {
    const events = await driver.get<{ count: number }>(
      "SELECT COUNT(*) AS count FROM notivora_provider_events WHERE provider = 'twilio'",
    )
    const inbound = await driver.get<{ count: number }>('SELECT COUNT(*) AS count FROM notivora_inbound_messages')
    assert.equal(events?.count, 0)
    assert.equal(inbound?.count, 0)
  } finally {
    await driver.close()
  }
})

test('a custom prefix mounts the Twilio webhook path', async () => {
  const { notifications, handler, replies } = await createNotivoraForTests({
    features: [...FEATURES_ON],
    clock: createClock(),
    prefix: '/hooks',
  })
  const sent = await sendAsk(notifications, 'reply-twilio-prefix')
  const url = 'http://notivora.local/hooks/webhooks/twilio'
  const response = await handler(
    webhookRequest({
      url,
      fields: { MessageSid: 'SM_prefix', From: PHONE, To: '+15555550100', Body: 'Prefixed.' },
    }),
  )
  assert.equal(response.status, 200)
  assert.equal(replies.calls[0]?.notificationId, sent.notificationId)
})

test('an expired window stores ambiguous and does not call onReply', async () => {
  const clock = createClock()
  const { notifications, handler, replies, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_ON],
    clock,
  })
  await notifications.send({
    idempotencyKey: 'reply-twilio-expired',
    to: { subjectId: 'user-1', phone: PHONE },
    category: 'transactional',
    channels: ['sms'],
    inline: { body: 'Soon?' },
    expectsReply: { ttlSeconds: 1 },
  })
  clock.now = () => new Date('2026-01-01T00:00:02.000Z')
  const response = await handler(
    webhookRequest({
      fields: { MessageSid: 'SM_expired', From: PHONE, To: '+15555550100', Body: 'Late.' },
    }),
  )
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

test('a workspace auth token does not validate the install webhook path', async () => {
  const previous = process.env.NOTIVORA_CONFIG_SECRET
  process.env.NOTIVORA_CONFIG_SECRET = 'notivora-config-secret-for-tests'
  const installToken = 'twilio_install_token_do_not_leak'
  const workspaceToken = 'twilio_workspace_token_do_not_leak'
  try {
    const fake = createTwilioFakeFetch()
    const client = createNotivoraWithOptions({
      databaseUrl: sqliteMemoryUrl(`twilio-install-${Date.now()}`),
      features: ['in-app', 'twilio-sms', 'replies'],
      fetch: fake.fetch,
      twilioFallback: {
        accountSid: 'ACtesthelper',
        authToken: installToken,
        from: '+15555550100',
      },
      twilioIncludeEnv: false,
    })
    await client.migrate()
    await client.config.setSecret({
      provider: 'twilio-sms',
      tenantId: 'ten_a',
      values: {
        NOTIVORA_TWILIO_ACCOUNT_SID: 'ACworkspace',
        NOTIVORA_TWILIO_AUTH_TOKEN: workspaceToken,
        NOTIVORA_TWILIO_SMS_FROM: '+15555550100',
      },
      actorSubjectId: 'admin-1',
    })
    await client.send({
      idempotencyKey: 'reply-twilio-install-token',
      to: { subjectId: 'user-1', phone: PHONE },
      category: 'transactional',
      channels: ['sms'],
      inline: { body: 'Confirm?' },
      expectsReply: true,
    })
    const fields = { MessageSid: 'SM_workspace', From: PHONE, To: '+15555550100', Body: 'Hi.' }
    const denied = await client.handleTwilioWebhook({
      url: WEBHOOK_URL,
      rawBody: formBody(fields),
      headers: new Headers({
        'x-twilio-signature': signTwilioRequest({ authToken: workspaceToken, url: WEBHOOK_URL, params: fields }),
      }),
    })
    assert.equal(denied.status, 401)
    const accepted = await client.handleTwilioWebhook({
      url: WEBHOOK_URL,
      rawBody: formBody(fields),
      headers: new Headers({
        'x-twilio-signature': signTwilioRequest({ authToken: installToken, url: WEBHOOK_URL, params: fields }),
      }),
    })
    assert.equal(accepted.status, 200)
    const report = await client.doctor()
    const config = await client.config.get()
    assert.equal(JSON.stringify(report).includes(installToken), false)
    assert.equal(JSON.stringify(report).includes(workspaceToken), false)
    assert.equal(JSON.stringify(report).includes('Hi.'), false)
    assert.equal(JSON.stringify(config).includes(installToken), false)
  } finally {
    if (previous === undefined) delete process.env.NOTIVORA_CONFIG_SECRET
    else process.env.NOTIVORA_CONFIG_SECRET = previous
  }
})

test('policy until_expiry keeps the SMS window open and calls onReply twice', async () => {
  const { notifications, handler, replies, databaseUrl } = await createNotivoraForTests({
    features: [...FEATURES_ON],
    clock: createClock(),
  })
  const sent = await notifications.send({
    idempotencyKey: 'reply-twilio-until',
    to: { subjectId: 'user-1', phone: PHONE },
    category: 'transactional',
    channels: ['sms'],
    inline: { body: 'Any update?' },
    expectsReply: { policy: 'until_expiry' },
  })
  for (const [sid, body] of [
    ['SM_until_1', 'First.'],
    ['SM_until_2', 'Second.'],
  ] as const) {
    const response = await handler(
      webhookRequest({
        fields: { MessageSid: sid, From: PHONE, To: '+15555550100', Body: body },
      }),
    )
    assert.equal(response.status, 200)
  }
  assert.equal(replies.calls.length, 2)
  assert.equal(replies.calls[0]?.notificationId, sent.notificationId)
  assert.equal(replies.calls[1]?.correlation, 'latest_open_window')
  const driver = await openDriver(databaseUrl)
  try {
    const window = await driver.get<{ status: string }>('SELECT status FROM notivora_reply_windows')
    assert.equal(window?.status, 'open')
  } finally {
    await driver.close()
  }
})

test('replies off accepts the webhook and writes only the provider event', async () => {
  const { notifications, handler, replies, databaseUrl } = await createNotivoraForTests({
    features: ['in-app', 'twilio-sms'],
    clock: createClock(),
  })
  await notifications.send({
    idempotencyKey: 'reply-twilio-off',
    to: { subjectId: 'user-1', phone: PHONE },
    category: 'transactional',
    channels: ['sms'],
    inline: { body: 'Hello' },
  })
  const response = await handler(
    webhookRequest({
      fields: { MessageSid: 'SM_off', From: PHONE, To: '+15555550100', Body: PLANTED_BODY },
    }),
  )
  assert.equal(response.status, 200)
  assert.equal(replies.calls.length, 0)
  const driver = await openDriver(databaseUrl)
  try {
    const events = await driver.get<{ count: number }>(
      "SELECT COUNT(*) AS count FROM notivora_provider_events WHERE provider = 'twilio'",
    )
    const tables = await driver.get<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'notivora_inbound_messages'",
    )
    assert.equal(events?.count, 1)
    assert.equal(tables, undefined)
  } finally {
    await driver.close()
  }
})
