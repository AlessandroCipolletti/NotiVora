import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import type { Clock } from '../dist/clock.js'
import { signTwilioRequest } from '../dist/channels/twilio-signature.js'
import { FeatureSelectionError, resolveFeatureSelection } from '../dist/features/registry.js'
import { createNotivora, defineTemplates, type NotivoraClient } from '../dist/server/index.js'
import { createNotivoraWithOptions } from '../dist/server/create.js'
import { createNotivoraForTests } from '../dist/testing/index.js'
import { openDriver, sqliteMemoryUrl } from '../dist/storage/driver.js'
import { listNotivoraTables, migrate } from '../dist/storage/migrate.js'

const CLOCK_START = '2026-01-01T00:00:00.000Z'
const AUTH_TOKEN = 'twilio_test_helper_token'
const PHONE = '+15555550199'
const FROM = 'whatsapp:+15555550100'
const WEBHOOK_URL = 'http://notivora.local/notivora/webhooks/twilio'
const MEDIA_URL = 'https://api.twilio.com/2010-04-01/Accounts/ACtesthelper/Messages/SM_in/Media/ME_1'
const MEDIA_MARKER = 'WHATSAPP_AUDIO_BYTES_DO_NOT_STORE'
const PLANTED = 'twilio_live_planted_auth_token_do_not_leak'

const TEMPLATES = defineTemplates({
  'invoice-paid': {
    defaultLocale: 'en',
    data: {},
    channels: {
      whatsapp: { providerTemplate: 'HX_invoice_paid', language: 'en' },
    },
  },
})

function createClock(start = CLOCK_START): Clock & { advance(ms: number): void } {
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

async function withEnv(values: Record<string, string | undefined>, run: () => Promise<void>): Promise<void> {
  const previous: Record<string, string | undefined> = {}
  for (const [key, value] of Object.entries(values)) {
    previous[key] = process.env[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  try {
    await run()
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

function webhookRequest(fields: Record<string, string>): Request {
  const body = new URLSearchParams(fields).toString()
  return new Request(WEBHOOK_URL, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'x-twilio-signature': signTwilioRequest({
        authToken: AUTH_TOKEN,
        url: WEBHOOK_URL,
        params: fields,
      }),
    },
    body,
  })
}

async function sendTemplate(notifications: NotivoraClient, key: string, extra: Partial<Parameters<NotivoraClient['send']>[0]> = {}) {
  return notifications.send({
    idempotencyKey: key,
    to: { subjectId: 'user-1', phone: PHONE },
    category: 'transactional',
    channels: ['whatsapp'],
    template: 'invoice-paid',
    data: {},
    ...extra,
  })
}

test('twilio-whatsapp alone migrates endpoints and does not require SMS From', async () => {
  assert.deepEqual(resolveFeatureSelection('twilio-whatsapp'), ['twilio-whatsapp'])
  const databaseUrl = sqliteMemoryUrl('whatsapp-alone')
  await migrate({ databaseUrl, features: 'twilio-whatsapp' })
  const driver = await openDriver(databaseUrl)
  try {
    const tables = await listNotivoraTables(driver)
    assert.equal(tables.includes('notivora_endpoints'), true)
    assert.equal(tables.includes('notivora_provider_events'), true)
  } finally {
    await driver.close()
  }
})

test('selecting vonage-whatsapp or meta-whatsapp throws UNSUPPORTED_FEATURE', () => {
  for (const id of ['vonage-whatsapp', 'meta-whatsapp']) {
    assert.throws(
      () => resolveFeatureSelection(id),
      (error: unknown) => error instanceof FeatureSelectionError && error.code === 'UNSUPPORTED_FEATURE',
    )
  }
})

test('a template send records one Twilio POST and does not require NOTIVORA_TWILIO_SMS_FROM', async () => {
  await withEnv(
    {
      NOTIVORA_TWILIO_SMS_FROM: undefined,
      NOTIVORA_TWILIO_WHATSAPP_FROM: undefined,
    },
    async () => {
      const { notifications, twilio, databaseUrl } = await createNotivoraForTests({
        features: ['twilio-whatsapp', 'templates'],
        templates: TEMPLATES,
        clock: createClock(),
      })
      const sent = await sendTemplate(notifications, 'whatsapp-template')
      assert.equal(sent.status, 'sent')
      assert.equal(twilio.requests.filter((row) => row.method === 'POST').length, 1)
      assert.equal(twilio.requests[0]?.to, `whatsapp:${PHONE}`)
      assert.equal(twilio.requests[0]?.from, FROM)
      assert.equal(twilio.requests[0]?.contentSid, 'HX_invoice_paid')
      assert.equal(twilio.requests[0]?.body, null)
      const driver = await openDriver(databaseUrl)
      try {
        const delivery = await driver.get<{ provider_message_id: string | null; status: string }>(
          'SELECT provider_message_id, status FROM notivora_deliveries WHERE notification_id = ?',
          [sent.notificationId],
        )
        assert.equal(delivery?.status, 'sent')
        assert.equal(delivery?.provider_message_id, 'SM_1')
        const endpoint = await driver.get<{ channel: string; address: string; scope: string }>(
          `SELECT channel, address, scope FROM notivora_endpoints WHERE channel = 'whatsapp'`,
        )
        assert.equal(endpoint?.scope, 'subject')
        assert.equal(endpoint?.address, PHONE)
      } finally {
        await driver.close()
      }
    },
  )
})

test('no session and no providerTemplate throws WHATSAPP_TEMPLATE_REQUIRED and inserts nothing', async () => {
  const { notifications, databaseUrl } = await createNotivoraForTests({
    features: ['twilio-whatsapp'],
    clock: createClock(),
  })
  await assert.rejects(
    () =>
      notifications.send({
        idempotencyKey: 'whatsapp-no-template',
        to: { subjectId: 'user-1', phone: PHONE },
        category: 'transactional',
        channels: ['whatsapp'],
        inline: { body: 'Hello' },
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'WHATSAPP_TEMPLATE_REQUIRED',
  )
  const driver = await openDriver(databaseUrl)
  try {
    const notificationsCount = await driver.get<{ count: number }>('SELECT COUNT(*) AS count FROM notivora_notifications')
    const deliveries = await driver.get<{ count: number }>('SELECT COUNT(*) AS count FROM notivora_deliveries')
    assert.equal(notificationsCount?.count, 0)
    assert.equal(deliveries?.count, 0)
  } finally {
    await driver.close()
  }
})

test('inbound sets session_expires_at about 24 hours ahead and a following outbound uses free text', async () => {
  const clock = createClock()
  const { notifications, handler, twilio, databaseUrl } = await createNotivoraForTests({
    features: ['twilio-whatsapp', 'templates', 'replies'],
    templates: TEMPLATES,
    clock,
  })
  await sendTemplate(notifications, 'whatsapp-session-open', { expectsReply: true })
  const inbound = await handler(
    webhookRequest({
      MessageSid: 'SM_session',
      From: `whatsapp:${PHONE}`,
      To: FROM,
      Body: 'Yes, paid.',
    }),
  )
  assert.equal(inbound.status, 200)
  const driver = await openDriver(databaseUrl)
  try {
    const endpoint = await driver.get<{ session_expires_at: string | null }>(
      `SELECT session_expires_at FROM notivora_endpoints WHERE channel = 'whatsapp'`,
    )
    assert.ok(endpoint?.session_expires_at)
    const delta = Date.parse(endpoint.session_expires_at) - Date.parse(CLOCK_START)
    assert.equal(delta, 24 * 60 * 60 * 1000)
  } finally {
    await driver.close()
  }
  const follow = await notifications.send({
    idempotencyKey: 'whatsapp-session-free',
    to: { subjectId: 'user-1', phone: PHONE },
    category: 'transactional',
    channels: ['whatsapp'],
    inline: { body: 'Thanks, noted.' },
  })
  assert.equal(follow.status, 'sent')
  const posts = twilio.requests.filter((row) => row.method === 'POST')
  assert.equal(posts.length, 2)
  assert.equal(posts[1]?.body, 'Thanks, noted.')
  assert.equal(posts[1]?.contentSid, null)
})

test('two open windows store ambiguous and do not call onAction', async () => {
  const { notifications, handler, replies, actions, databaseUrl } = await createNotivoraForTests({
    features: ['twilio-whatsapp', 'templates', 'replies', 'actions'],
    templates: TEMPLATES,
    clock: createClock(),
  })
  await sendTemplate(notifications, 'whatsapp-window-1', { expectsReply: { policy: 'until_expiry' } })
  await sendTemplate(notifications, 'whatsapp-window-2', { expectsReply: { policy: 'until_expiry' } })
  const inbound = await handler(
    webhookRequest({
      MessageSid: 'SM_ambiguous',
      From: `whatsapp:${PHONE}`,
      To: FROM,
      Body: 'Which one?',
    }),
  )
  assert.equal(inbound.status, 200)
  assert.equal(actions.calls.length, 0)
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ correlation: string; window_id: string | null }>(
      'SELECT correlation, window_id FROM notivora_inbound_messages',
    )
    assert.equal(row?.correlation, 'ambiguous')
    assert.equal(row?.window_id, null)
    const windows = await driver.all<{ status: string }>('SELECT status FROM notivora_reply_windows')
    assert.equal(windows.every((window) => window.status === 'open'), true)
  } finally {
    await driver.close()
  }
  assert.equal(replies.calls[0]?.correlation, 'ambiguous')
})

test('media.fetch returns the fake bytes and the inbound row does not store them', async () => {
  const { notifications, handler, databaseUrl } = await createNotivoraForTests({
    features: ['twilio-whatsapp', 'templates', 'replies'],
    templates: TEMPLATES,
    clock: createClock(),
    fetch: async (_url, init) => {
      if ((init?.method ?? 'GET').toUpperCase() === 'GET') {
        return new Response(MEDIA_MARKER, { status: 200, headers: { 'content-type': 'audio/ogg' } })
      }
      return new Response(JSON.stringify({ sid: 'SM_1' }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      })
    },
  })
  await sendTemplate(notifications, 'whatsapp-audio', {
    expectsReply: { accept: ['text', 'audio'] },
  })
  const inbound = await handler(
    webhookRequest({
      MessageSid: 'SM_audio',
      From: `whatsapp:${PHONE}`,
      To: FROM,
      Body: '',
      NumMedia: '1',
      MediaContentType0: 'audio/ogg',
      MediaUrl0: MEDIA_URL,
    }),
  )
  assert.equal(inbound.status, 200)
  const driver = await openDriver(databaseUrl)
  let inboundId = ''
  try {
    const row = await driver.get<{ id: string; media_json: string | null }>(
      'SELECT id, media_json FROM notivora_inbound_messages',
    )
    inboundId = row?.id ?? ''
    assert.ok(inboundId)
    assert.equal(row?.media_json?.includes(MEDIA_MARKER), false)
    assert.match(row?.media_json ?? '', /audio\/ogg/)
    assert.match(row?.media_json ?? '', /ME_1/)
  } finally {
    await driver.close()
  }
  const fetched = await notifications.media.fetch(inboundId)
  assert.equal(new TextDecoder().decode(fetched.bytes), MEDIA_MARKER)
  const report = await notifications.doctor()
  assert.equal(JSON.stringify(report).includes(MEDIA_MARKER), false)
  assert.equal(report.whatsappConfigured, true)
  const again = await openDriver(databaseUrl)
  try {
    const stored = await again.get<{ media_json: string | null; text: string | null }>(
      'SELECT media_json, text FROM notivora_inbound_messages WHERE id = ?',
      [inboundId],
    )
    assert.equal(JSON.stringify(stored).includes(MEDIA_MARKER), false)
  } finally {
    await again.close()
  }
})

test('doctor JSON reports whatsappConfigured and never prints the auth token', async () => {
  await withEnv(
    {
      NOTIVORA_DATABASE_URL: sqliteMemoryUrl('whatsapp-doctor'),
      NOTIVORA_FEATURES: 'twilio-whatsapp',
      NOTIVORA_TWILIO_ACCOUNT_SID: 'ACplantedaccountsid',
      NOTIVORA_TWILIO_AUTH_TOKEN: PLANTED,
      NOTIVORA_TWILIO_WHATSAPP_FROM: FROM,
      NOTIVORA_TWILIO_SMS_FROM: undefined,
    },
    async () => {
      const client = createNotivora({
        databaseUrl: process.env.NOTIVORA_DATABASE_URL ?? '',
        features: 'twilio-whatsapp',
      })
      await client.migrate()
      const report = await client.doctor()
      assert.equal(report.whatsappConfigured, true)
      assert.equal(JSON.stringify(report).includes(PLANTED), false)
    },
  )
})

test('a WhatsApp-only client can be constructed without twilio-sms', async () => {
  const client = createNotivoraWithOptions({
    databaseUrl: sqliteMemoryUrl('whatsapp-construct'),
    features: ['twilio-whatsapp'],
    whatsappFallback: {
      accountSid: 'ACtesthelper',
      authToken: AUTH_TOKEN,
      from: FROM,
    },
    whatsappIncludeEnv: false,
  })
  assert.deepEqual(client.features, ['twilio-whatsapp'])
})

test('no phone and no endpoint skips WhatsApp with ADDRESS_MISSING', async () => {
  const { notifications } = await createNotivoraForTests({
    features: ['in-app', 'twilio-whatsapp'],
    clock: createClock(),
  })
  const sent = await notifications.send({
    idempotencyKey: 'whatsapp-missing-phone',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['in_app', 'whatsapp'],
    inline: { title: 'Invoice', body: 'Paid' },
  })
  assert.equal(
    sent.deliveries.some(
      (delivery) => delivery.channel === 'whatsapp' && delivery.status === 'skipped' && delivery.code === 'ADDRESS_MISSING',
    ),
    true,
  )
  assert.equal(sent.deliveries.some((delivery) => delivery.channel === 'in_app' && delivery.status === 'sent'), true)
})

test('WhatsApp plus in-app skips WhatsApp when the template is missing', async () => {
  const { notifications, twilio } = await createNotivoraForTests({
    features: ['in-app', 'twilio-whatsapp'],
    clock: createClock(),
  })
  const sent = await notifications.send({
    idempotencyKey: 'whatsapp-skip-template',
    to: { subjectId: 'user-1', phone: PHONE },
    category: 'transactional',
    channels: ['in_app', 'whatsapp'],
    inline: { title: 'Invoice', body: 'Paid' },
  })
  assert.equal(
    sent.deliveries.some(
      (delivery) =>
        delivery.channel === 'whatsapp' && delivery.status === 'skipped' && delivery.code === 'WHATSAPP_TEMPLATE_REQUIRED',
    ),
    true,
  )
  assert.equal(twilio.requests.filter((row) => row.method === 'POST').length, 0)
})

test('after the 24 hour session a free-text send requires a template again', async () => {
  const clock = createClock()
  const { notifications, handler } = await createNotivoraForTests({
    features: ['twilio-whatsapp', 'templates', 'replies'],
    templates: TEMPLATES,
    clock,
  })
  await sendTemplate(notifications, 'whatsapp-session-expire', { expectsReply: true })
  assert.equal(
    (
      await handler(
        webhookRequest({
          MessageSid: 'SM_expire',
          From: `whatsapp:${PHONE}`,
          To: FROM,
          Body: 'Yes.',
        }),
      )
    ).status,
    200,
  )
  clock.advance(24 * 60 * 60 * 1000 + 1)
  await assert.rejects(
    () =>
      notifications.send({
        idempotencyKey: 'whatsapp-after-session',
        to: { subjectId: 'user-1', phone: PHONE },
        category: 'transactional',
        channels: ['whatsapp'],
        inline: { body: 'Still there?' },
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'WHATSAPP_TEMPLATE_REQUIRED',
  )
})

test('a missing workspace WhatsApp token does not use another workspace token', async () => {
  const workspaceToken = 'twilio_workspace_b_whatsapp_token'
  await withEnv(
    {
      NOTIVORA_CONFIG_SECRET: 'notivora-config-secret-for-tests',
      NOTIVORA_TWILIO_ACCOUNT_SID: undefined,
      NOTIVORA_TWILIO_AUTH_TOKEN: undefined,
      NOTIVORA_TWILIO_WHATSAPP_FROM: undefined,
    },
    async () => {
      const client = createNotivoraWithOptions({
        databaseUrl: sqliteMemoryUrl(`whatsapp-tenant-${Date.now()}`),
        features: ['twilio-whatsapp', 'templates'],
        templates: TEMPLATES,
        fetch: async () =>
          new Response(JSON.stringify({ sid: 'SM_1' }), {
            status: 201,
            headers: { 'content-type': 'application/json' },
          }),
        whatsappIncludeEnv: false,
      })
      await client.migrate()
      await client.config.setSecret({
        provider: 'twilio-whatsapp',
        tenantId: 'ten_b',
        values: {
          NOTIVORA_TWILIO_ACCOUNT_SID: 'ACworkspaceb',
          NOTIVORA_TWILIO_AUTH_TOKEN: workspaceToken,
          NOTIVORA_TWILIO_WHATSAPP_FROM: FROM,
        },
        actorSubjectId: 'admin-1',
      })
      await assert.rejects(
        () =>
          client.send({
            idempotencyKey: 'whatsapp-tenant-a',
            tenantId: 'ten_a',
            to: { subjectId: 'user-1', phone: PHONE },
            category: 'transactional',
            channels: ['whatsapp'],
            template: 'invoice-paid',
            data: {},
          }),
        (error: unknown) => error instanceof Error && 'code' in error && error.code === 'PROVIDER_NOT_CONFIGURED',
      )
      const sent = await client.send({
        idempotencyKey: 'whatsapp-tenant-b',
        tenantId: 'ten_b',
        to: { subjectId: 'user-1', phone: PHONE },
        category: 'transactional',
        channels: ['whatsapp'],
        template: 'invoice-paid',
        data: {},
      })
      assert.equal(sent.status, 'sent')
    },
  )
})

test('a workspace auth token does not validate the install WhatsApp webhook', async () => {
  const installToken = 'twilio_install_whatsapp_token'
  const workspaceToken = 'twilio_workspace_whatsapp_token'
  const previous = process.env.NOTIVORA_CONFIG_SECRET
  process.env.NOTIVORA_CONFIG_SECRET = 'notivora-config-secret-for-tests'
  try {
    const client = createNotivoraWithOptions({
      databaseUrl: sqliteMemoryUrl(`whatsapp-install-token-${Date.now()}`),
      features: ['twilio-whatsapp', 'templates', 'replies'],
      templates: TEMPLATES,
      fetch: async () =>
        new Response(JSON.stringify({ sid: 'SM_1' }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        }),
      whatsappFallback: {
        accountSid: 'ACinstall',
        authToken: installToken,
        from: FROM,
      },
      whatsappIncludeEnv: false,
    })
    await client.migrate()
    await client.config.setSecret({
      provider: 'twilio-whatsapp',
      tenantId: 'ten_a',
      values: {
        NOTIVORA_TWILIO_ACCOUNT_SID: 'ACworkspace',
        NOTIVORA_TWILIO_AUTH_TOKEN: workspaceToken,
        NOTIVORA_TWILIO_WHATSAPP_FROM: FROM,
      },
      actorSubjectId: 'admin-1',
    })
    await client.send({
      idempotencyKey: 'whatsapp-install-token',
      to: { subjectId: 'user-1', phone: PHONE },
      category: 'transactional',
      channels: ['whatsapp'],
      template: 'invoice-paid',
      data: {},
      expectsReply: true,
    })
    const fields = {
      MessageSid: 'SM_workspace_hook',
      From: `whatsapp:${PHONE}`,
      To: FROM,
      Body: 'Hi.',
    }
    const denied = await client.handleTwilioWebhook({
      url: WEBHOOK_URL,
      rawBody: new URLSearchParams(fields).toString(),
      headers: new Headers({
        'x-twilio-signature': signTwilioRequest({ authToken: workspaceToken, url: WEBHOOK_URL, params: fields }),
      }),
    })
    assert.equal(denied.status, 401)
    const accepted = await client.handleTwilioWebhook({
      url: WEBHOOK_URL,
      rawBody: new URLSearchParams(fields).toString(),
      headers: new Headers({
        'x-twilio-signature': signTwilioRequest({ authToken: installToken, url: WEBHOOK_URL, params: fields }),
      }),
    })
    assert.equal(accepted.status, 200)
  } finally {
    if (previous === undefined) delete process.env.NOTIVORA_CONFIG_SECRET
    else process.env.NOTIVORA_CONFIG_SECRET = previous
  }
})

test('replay of the same WhatsApp MessageSid does not double-insert', async () => {
  const { notifications, handler, replies, databaseUrl } = await createNotivoraForTests({
    features: ['twilio-whatsapp', 'templates', 'replies'],
    templates: TEMPLATES,
    clock: createClock(),
  })
  await sendTemplate(notifications, 'whatsapp-dup', { expectsReply: true })
  const request = () =>
    webhookRequest({
      MessageSid: 'SM_dup_wa',
      From: `whatsapp:${PHONE}`,
      To: FROM,
      Body: 'Once.',
    })
  assert.equal((await handler(request())).status, 200)
  assert.equal((await handler(request())).status, 200)
  assert.equal(replies.calls.length, 1)
  const driver = await openDriver(databaseUrl)
  try {
    const inbound = await driver.get<{ count: number }>('SELECT COUNT(*) AS count FROM notivora_inbound_messages')
    assert.equal(inbound?.count, 1)
  } finally {
    await driver.close()
  }
})

test('inbound Body longer than 8192 is truncated', async () => {
  const { notifications, handler, databaseUrl } = await createNotivoraForTests({
    features: ['twilio-whatsapp', 'templates', 'replies'],
    templates: TEMPLATES,
    clock: createClock(),
  })
  await sendTemplate(notifications, 'whatsapp-trunc', { expectsReply: true })
  const body = 'x'.repeat(8193)
  assert.equal(
    (
      await handler(
        webhookRequest({
          MessageSid: 'SM_trunc',
          From: `whatsapp:${PHONE}`,
          To: FROM,
          Body: body,
        }),
      )
    ).status,
    200,
  )
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ text: string | null }>('SELECT text FROM notivora_inbound_messages')
    assert.equal(row?.text?.length, 8192)
  } finally {
    await driver.close()
  }
})

test('replies off still opens the WhatsApp session', async () => {
  const { notifications, handler, databaseUrl } = await createNotivoraForTests({
    features: ['twilio-whatsapp', 'templates'],
    templates: TEMPLATES,
    clock: createClock(),
  })
  await sendTemplate(notifications, 'whatsapp-session-no-replies')
  assert.equal(
    (
      await handler(
        webhookRequest({
          MessageSid: 'SM_noreply',
          From: `whatsapp:${PHONE}`,
          To: FROM,
          Body: 'Hi.',
        }),
      )
    ).status,
    200,
  )
  const driver = await openDriver(databaseUrl)
  try {
    const endpoint = await driver.get<{ session_expires_at: string | null }>(
      `SELECT session_expires_at FROM notivora_endpoints WHERE channel = 'whatsapp'`,
    )
    assert.ok(endpoint?.session_expires_at)
    const inbound = await driver.get<{ count: number }>(
      "SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'notivora_inbound_messages'",
    )
    assert.equal(inbound?.count, 0)
  } finally {
    await driver.close()
  }
})

test('a later send can use the stored WhatsApp endpoint phone', async () => {
  const { notifications, handler, twilio } = await createNotivoraForTests({
    features: ['twilio-whatsapp', 'templates', 'replies'],
    templates: TEMPLATES,
    clock: createClock(),
  })
  await sendTemplate(notifications, 'whatsapp-endpoint-phone', { expectsReply: true })
  assert.equal(
    (
      await handler(
        webhookRequest({
          MessageSid: 'SM_endpoint',
          From: `whatsapp:${PHONE}`,
          To: FROM,
          Body: 'Yes.',
        }),
      )
    ).status,
    200,
  )
  const follow = await notifications.send({
    idempotencyKey: 'whatsapp-endpoint-follow',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    channels: ['whatsapp'],
    inline: { body: 'Thanks.' },
  })
  assert.equal(follow.status, 'sent')
  const posts = twilio.requests.filter((row) => row.method === 'POST')
  assert.equal(posts[1]?.to, `whatsapp:${PHONE}`)
  assert.equal(posts[1]?.body, 'Thanks.')
})

test('audio is stored only when the window accepts audio', async () => {
  const { notifications, handler, databaseUrl } = await createNotivoraForTests({
    features: ['twilio-whatsapp', 'templates', 'replies'],
    templates: TEMPLATES,
    clock: createClock(),
  })
  await sendTemplate(notifications, 'whatsapp-audio-text-only', { expectsReply: true })
  assert.equal(
    (
      await handler(
        webhookRequest({
          MessageSid: 'SM_audio_text',
          From: `whatsapp:${PHONE}`,
          To: FROM,
          Body: '',
          NumMedia: '1',
          MediaContentType0: 'audio/ogg',
          MediaUrl0: MEDIA_URL,
        }),
      )
    ).status,
    200,
  )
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
})

test('config.get reports twilio-whatsapp configured and never returns the token', async () => {
  await withEnv(
    {
      NOTIVORA_CONFIG_SECRET: 'notivora-config-secret-for-tests',
      NOTIVORA_TWILIO_ACCOUNT_SID: undefined,
      NOTIVORA_TWILIO_AUTH_TOKEN: undefined,
      NOTIVORA_TWILIO_WHATSAPP_FROM: undefined,
    },
    async () => {
      const client = createNotivora({
        databaseUrl: sqliteMemoryUrl(`whatsapp-config-${Date.now()}`),
        features: ['twilio-whatsapp'],
      })
      await client.migrate()
      await client.config.setSecret({
        provider: 'twilio-whatsapp',
        values: {
          NOTIVORA_TWILIO_ACCOUNT_SID: 'ACplantedaccountsid',
          NOTIVORA_TWILIO_AUTH_TOKEN: PLANTED,
          NOTIVORA_TWILIO_WHATSAPP_FROM: FROM,
        },
        actorSubjectId: 'admin-1',
      })
      const result = await client.config.get()
      const json = JSON.stringify(result)
      assert.equal(result.providers.some((provider) => provider.id === 'twilio-whatsapp' && provider.configured), true)
      assert.equal(json.includes(PLANTED), false)
    },
  )
})

test('CLI doctor JSON reports whatsappConfigured and never prints the env token', async () => {
  const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '../bin/notivora.js')
  const result = spawnSync(process.execPath, [cli, 'doctor', '--json'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      NOTIVORA_DATABASE_URL: 'sqlite::memory:',
      NOTIVORA_FEATURES: 'twilio-whatsapp',
      NOTIVORA_TWILIO_ACCOUNT_SID: 'ACplantedaccountsid',
      NOTIVORA_TWILIO_AUTH_TOKEN: PLANTED,
      NOTIVORA_TWILIO_WHATSAPP_FROM: FROM,
    },
  })
  assert.equal(result.stdout.includes(PLANTED), false)
  const report = JSON.parse(result.stdout) as { whatsappConfigured: boolean }
  assert.equal(report.whatsappConfigured, true)
})

test('an open session with no free text still requires a template', async () => {
  const { notifications, handler, databaseUrl } = await createNotivoraForTests({
    features: ['twilio-whatsapp', 'templates', 'replies'],
    templates: TEMPLATES,
    clock: createClock(),
  })
  await sendTemplate(notifications, 'whatsapp-session-empty', { expectsReply: true })
  assert.equal(
    (
      await handler(
        webhookRequest({
          MessageSid: 'SM_empty',
          From: `whatsapp:${PHONE}`,
          To: FROM,
          Body: 'Yes.',
        }),
      )
    ).status,
    200,
  )
  await assert.rejects(
    () =>
      notifications.send({
        idempotencyKey: 'whatsapp-session-empty-follow',
        to: { subjectId: 'user-1', phone: PHONE },
        category: 'transactional',
        channels: ['whatsapp'],
        inline: { body: '   ' },
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'WHATSAPP_TEMPLATE_REQUIRED',
  )
  const driver = await openDriver(databaseUrl)
  try {
    const count = await driver.get<{ count: number }>('SELECT COUNT(*) AS count FROM notivora_notifications')
    assert.equal(count?.count, 1)
  } finally {
    await driver.close()
  }
})

test('media.fetch uses the workspace WhatsApp token', async () => {
  const installToken = 'twilio_install_media_token'
  const workspaceToken = 'twilio_workspace_media_token'
  const previous = process.env.NOTIVORA_CONFIG_SECRET
  process.env.NOTIVORA_CONFIG_SECRET = 'notivora-config-secret-for-tests'
  const authorizations: string[] = []
  const databaseUrl = sqliteMemoryUrl(`whatsapp-media-tenant-${Date.now()}`)
  try {
    const client = createNotivoraWithOptions({
      databaseUrl,
      features: ['twilio-whatsapp', 'templates', 'replies'],
      templates: TEMPLATES,
      fetch: async (_url, init) => {
        const method = (init?.method ?? 'GET').toUpperCase()
        if (method === 'GET') {
          authorizations.push(new Headers(init?.headers).get('authorization') ?? '')
          return new Response(MEDIA_MARKER, { status: 200, headers: { 'content-type': 'audio/ogg' } })
        }
        return new Response(JSON.stringify({ sid: 'SM_1' }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        })
      },
      whatsappFallback: {
        accountSid: 'ACinstall',
        authToken: installToken,
        from: FROM,
      },
      whatsappIncludeEnv: false,
    })
    await client.migrate()
    await client.config.setSecret({
      provider: 'twilio-whatsapp',
      tenantId: 'ten_b',
      values: {
        NOTIVORA_TWILIO_ACCOUNT_SID: 'ACworkspaceb',
        NOTIVORA_TWILIO_AUTH_TOKEN: workspaceToken,
        NOTIVORA_TWILIO_WHATSAPP_FROM: FROM,
      },
      actorSubjectId: 'admin-1',
    })
    await client.send({
      idempotencyKey: 'whatsapp-media-tenant',
      tenantId: 'ten_b',
      to: { subjectId: 'user-1', phone: PHONE },
      category: 'transactional',
      channels: ['whatsapp'],
      template: 'invoice-paid',
      data: {},
      expectsReply: { accept: ['text', 'audio'] },
    })
    const fields = {
      MessageSid: 'SM_media_tenant',
      From: `whatsapp:${PHONE}`,
      To: FROM,
      Body: '',
      NumMedia: '1',
      MediaContentType0: 'audio/ogg',
      MediaUrl0: MEDIA_URL,
    }
    const inbound = await client.handleTwilioWebhook({
      url: WEBHOOK_URL,
      rawBody: new URLSearchParams(fields).toString(),
      headers: new Headers({
        'x-twilio-signature': signTwilioRequest({ authToken: installToken, url: WEBHOOK_URL, params: fields }),
      }),
    })
    assert.equal(inbound.status, 200)
    const driver = await openDriver(databaseUrl)
    let inboundId = ''
    try {
      const row = await driver.get<{ id: string }>('SELECT id FROM notivora_inbound_messages')
      inboundId = row?.id ?? ''
    } finally {
      await driver.close()
    }
    assert.ok(inboundId)
    const fetched = await client.media.fetch(inboundId)
    assert.equal(new TextDecoder().decode(fetched.bytes), MEDIA_MARKER)
    assert.equal(authorizations.length, 1)
    assert.equal(
      authorizations[0],
      `Basic ${Buffer.from(`ACworkspaceb:${workspaceToken}`).toString('base64')}`,
    )
    assert.equal(authorizations[0]?.includes(installToken), false)
  } finally {
    if (previous === undefined) delete process.env.NOTIVORA_CONFIG_SECRET
    else process.env.NOTIVORA_CONFIG_SECRET = previous
  }
})

test('media.fetch rejects a media URL that is not a Twilio host', async () => {
  let gets = 0
  const { notifications, handler, databaseUrl } = await createNotivoraForTests({
    features: ['twilio-whatsapp', 'templates', 'replies'],
    templates: TEMPLATES,
    clock: createClock(),
    fetch: async (_url, init) => {
      if ((init?.method ?? 'GET').toUpperCase() === 'GET') {
        gets += 1
        return new Response(MEDIA_MARKER, { status: 200, headers: { 'content-type': 'audio/ogg' } })
      }
      return new Response(JSON.stringify({ sid: 'SM_1' }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      })
    },
  })
  await sendTemplate(notifications, 'whatsapp-media-host', {
    expectsReply: { accept: ['text', 'audio'] },
  })
  assert.equal(
    (
      await handler(
        webhookRequest({
          MessageSid: 'SM_media_host',
          From: `whatsapp:${PHONE}`,
          To: FROM,
          Body: '',
          NumMedia: '1',
          MediaContentType0: 'audio/ogg',
          MediaUrl0: 'https://evil.example/audio.ogg',
        }),
      )
    ).status,
    200,
  )
  const driver = await openDriver(databaseUrl)
  let inboundId = ''
  try {
    const row = await driver.get<{ id: string }>('SELECT id FROM notivora_inbound_messages')
    inboundId = row?.id ?? ''
  } finally {
    await driver.close()
  }
  await assert.rejects(
    () => notifications.media.fetch(inboundId),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'PROVIDER_REJECTED',
  )
  assert.equal(gets, 0)
})

test('a workspace WhatsApp path accepts only that workspace token and opens the session', async () => {
  const installToken = 'twilio_install_whatsapp_path'
  const workspaceToken = 'twilio_workspace_whatsapp_path'
  const previous = process.env.NOTIVORA_CONFIG_SECRET
  process.env.NOTIVORA_CONFIG_SECRET = 'notivora-config-secret-for-tests'
  const databaseUrl = sqliteMemoryUrl(`whatsapp-workspace-path-${Date.now()}`)
  try {
    const client = createNotivoraWithOptions({
      databaseUrl,
      features: ['twilio-whatsapp', 'templates', 'replies'],
      templates: TEMPLATES,
      fetch: async () =>
        new Response(JSON.stringify({ sid: 'SM_1' }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        }),
      whatsappFallback: {
        accountSid: 'ACinstall',
        authToken: installToken,
        from: FROM,
      },
      whatsappIncludeEnv: false,
    })
    await client.migrate()
    await client.config.setSecret({
      provider: 'twilio-whatsapp',
      tenantId: 'acme',
      values: {
        NOTIVORA_TWILIO_ACCOUNT_SID: 'ACacme',
        NOTIVORA_TWILIO_AUTH_TOKEN: workspaceToken,
        NOTIVORA_TWILIO_WHATSAPP_FROM: FROM,
      },
      actorSubjectId: 'admin-1',
    })
    await client.send({
      idempotencyKey: 'whatsapp-workspace-path',
      tenantId: 'acme',
      to: { subjectId: 'user-1', phone: PHONE },
      category: 'transactional',
      channels: ['whatsapp'],
      template: 'invoice-paid',
      data: {},
      expectsReply: true,
    })
    const url = 'http://notivora.local/notivora/webhooks/twilio/acme'
    const fields = {
      MessageSid: 'SM_whatsapp_workspace_path',
      From: `whatsapp:${PHONE}`,
      To: FROM,
      Body: 'Paid.',
    }
    const denied = await client.handleTwilioWebhook({
      url,
      rawBody: new URLSearchParams(fields).toString(),
      headers: new Headers({
        'x-twilio-signature': signTwilioRequest({ authToken: installToken, url, params: fields }),
      }),
      tenantId: 'acme',
    })
    assert.equal(denied.status, 401)
    const accepted = await client.handleTwilioWebhook({
      url,
      rawBody: new URLSearchParams(fields).toString(),
      headers: new Headers({
        'x-twilio-signature': signTwilioRequest({ authToken: workspaceToken, url, params: fields }),
      }),
      tenantId: 'acme',
    })
    assert.equal(accepted.status, 200)
    const driver = await openDriver(databaseUrl)
    try {
      const endpoint = await driver.get<{ session_expires_at: string | null }>(
        'SELECT session_expires_at FROM notivora_endpoints WHERE channel = ?',
        ['whatsapp'],
      )
      assert.ok(endpoint?.session_expires_at)
    } finally {
      await driver.close()
    }
  } finally {
    if (previous === undefined) delete process.env.NOTIVORA_CONFIG_SECRET
    else process.env.NOTIVORA_CONFIG_SECRET = previous
  }
})

test('media.fetch does not use another workspace token when the inbound tenant is ambiguous', async () => {
  const installToken = 'twilio_install_media_ambiguous'
  const tokenA = 'twilio_workspace_media_a'
  const tokenB = 'twilio_workspace_media_b'
  const previous = process.env.NOTIVORA_CONFIG_SECRET
  process.env.NOTIVORA_CONFIG_SECRET = 'notivora-config-secret-for-tests'
  const authorizations: string[] = []
  const databaseUrl = sqliteMemoryUrl(`whatsapp-media-ambiguous-${Date.now()}`)
  try {
    const client = createNotivoraWithOptions({
      databaseUrl,
      features: ['twilio-whatsapp', 'templates', 'replies'],
      templates: TEMPLATES,
      fetch: async (_url, init) => {
        const method = (init?.method ?? 'GET').toUpperCase()
        if (method === 'GET') {
          authorizations.push(new Headers(init?.headers).get('authorization') ?? '')
          return new Response(MEDIA_MARKER, { status: 200, headers: { 'content-type': 'audio/ogg' } })
        }
        return new Response(JSON.stringify({ sid: 'SM_1' }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        })
      },
      whatsappFallback: {
        accountSid: 'ACinstall',
        authToken: installToken,
        from: FROM,
      },
      whatsappIncludeEnv: false,
    })
    await client.migrate()
    await client.config.setSecret({
      provider: 'twilio-whatsapp',
      tenantId: 'ten_a',
      values: {
        NOTIVORA_TWILIO_ACCOUNT_SID: 'ACworkspacea',
        NOTIVORA_TWILIO_AUTH_TOKEN: tokenA,
        NOTIVORA_TWILIO_WHATSAPP_FROM: FROM,
      },
      actorSubjectId: 'admin-1',
    })
    await client.config.setSecret({
      provider: 'twilio-whatsapp',
      tenantId: 'ten_b',
      values: {
        NOTIVORA_TWILIO_ACCOUNT_SID: 'ACworkspaceb',
        NOTIVORA_TWILIO_AUTH_TOKEN: tokenB,
        NOTIVORA_TWILIO_WHATSAPP_FROM: FROM,
      },
      actorSubjectId: 'admin-1',
    })
    await client.send({
      idempotencyKey: 'whatsapp-media-ambiguous-a',
      tenantId: 'ten_a',
      to: { subjectId: 'user-1', phone: PHONE },
      category: 'transactional',
      channels: ['whatsapp'],
      template: 'invoice-paid',
      data: {},
      expectsReply: { accept: ['text', 'audio'] },
    })
    await client.send({
      idempotencyKey: 'whatsapp-media-ambiguous-b',
      tenantId: 'ten_b',
      to: { subjectId: 'user-1', phone: PHONE },
      category: 'transactional',
      channels: ['whatsapp'],
      template: 'invoice-paid',
      data: {},
      expectsReply: { accept: ['text', 'audio'] },
    })
    const fields = {
      MessageSid: 'SM_media_ambiguous',
      From: `whatsapp:${PHONE}`,
      To: FROM,
      Body: '',
      NumMedia: '1',
      MediaContentType0: 'audio/ogg',
      MediaUrl0: MEDIA_URL,
    }
    const inbound = await client.handleTwilioWebhook({
      url: WEBHOOK_URL,
      rawBody: new URLSearchParams(fields).toString(),
      headers: new Headers({
        'x-twilio-signature': signTwilioRequest({ authToken: installToken, url: WEBHOOK_URL, params: fields }),
      }),
    })
    assert.equal(inbound.status, 200)
    const driver = await openDriver(databaseUrl)
    let inboundId = ''
    try {
      const row = await driver.get<{ id: string; correlation: string; notification_id: string | null }>(
        'SELECT id, correlation, notification_id FROM notivora_inbound_messages',
      )
      inboundId = row?.id ?? ''
      assert.equal(row?.correlation, 'ambiguous')
      assert.equal(row?.notification_id, null)
    } finally {
      await driver.close()
    }
    assert.ok(inboundId)
    const fetched = await client.media.fetch(inboundId)
    assert.equal(new TextDecoder().decode(fetched.bytes), MEDIA_MARKER)
    assert.equal(authorizations.length, 1)
    assert.equal(
      authorizations[0],
      `Basic ${Buffer.from(`ACinstall:${installToken}`).toString('base64')}`,
    )
    assert.equal(authorizations[0]?.includes(tokenA), false)
    assert.equal(authorizations[0]?.includes(tokenB), false)
  } finally {
    if (previous === undefined) delete process.env.NOTIVORA_CONFIG_SECRET
    else process.env.NOTIVORA_CONFIG_SECRET = previous
  }
})

test('media.fetch works when only a workspace enabled WhatsApp replies', async () => {
  const workspaceToken = 'twilio_workspace_media_runtime'
  const previous = process.env.NOTIVORA_CONFIG_SECRET
  process.env.NOTIVORA_CONFIG_SECRET = 'notivora-config-secret-for-tests'
  const authorizations: string[] = []
  const databaseUrl = sqliteMemoryUrl(`whatsapp-media-runtime-${Date.now()}`)
  try {
    const client = createNotivoraWithOptions({
      databaseUrl,
      features: ['in-app', 'templates'],
      templates: TEMPLATES,
      fetch: async (_url, init) => {
        const method = (init?.method ?? 'GET').toUpperCase()
        if (method === 'GET') {
          authorizations.push(new Headers(init?.headers).get('authorization') ?? '')
          return new Response(MEDIA_MARKER, { status: 200, headers: { 'content-type': 'audio/ogg' } })
        }
        return new Response(JSON.stringify({ sid: 'SM_1' }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        })
      },
      whatsappIncludeEnv: false,
    })
    await client.migrate()
    await client.config.setFeatures({
      tenantId: 'acme',
      features: ['in-app', 'templates', 'twilio-whatsapp', 'replies'],
      actorSubjectId: 'admin-1',
    })
    await client.config.setSecret({
      provider: 'twilio-whatsapp',
      tenantId: 'acme',
      values: {
        NOTIVORA_TWILIO_ACCOUNT_SID: 'ACacme',
        NOTIVORA_TWILIO_AUTH_TOKEN: workspaceToken,
        NOTIVORA_TWILIO_WHATSAPP_FROM: FROM,
      },
      actorSubjectId: 'admin-1',
    })
    await client.send({
      idempotencyKey: 'whatsapp-media-runtime',
      tenantId: 'acme',
      to: { subjectId: 'user-1', phone: PHONE },
      category: 'transactional',
      channels: ['whatsapp'],
      template: 'invoice-paid',
      data: {},
      expectsReply: { accept: ['text', 'audio'] },
    })
    const url = 'http://notivora.local/notivora/webhooks/twilio/acme'
    const fields = {
      MessageSid: 'SM_media_runtime',
      From: `whatsapp:${PHONE}`,
      To: FROM,
      Body: '',
      NumMedia: '1',
      MediaContentType0: 'audio/ogg',
      MediaUrl0: MEDIA_URL,
    }
    const inbound = await client.handleTwilioWebhook({
      url,
      rawBody: new URLSearchParams(fields).toString(),
      headers: new Headers({
        'x-twilio-signature': signTwilioRequest({ authToken: workspaceToken, url, params: fields }),
      }),
      tenantId: 'acme',
    })
    assert.equal(inbound.status, 200)
    const driver = await openDriver(databaseUrl)
    let inboundId = ''
    try {
      const row = await driver.get<{ id: string }>('SELECT id FROM notivora_inbound_messages')
      inboundId = row?.id ?? ''
    } finally {
      await driver.close()
    }
    assert.ok(inboundId)
    const fetched = await client.media.fetch(inboundId)
    assert.equal(new TextDecoder().decode(fetched.bytes), MEDIA_MARKER)
    assert.equal(
      authorizations[0],
      `Basic ${Buffer.from(`ACacme:${workspaceToken}`).toString('base64')}`,
    )
  } finally {
    if (previous === undefined) delete process.env.NOTIVORA_CONFIG_SECRET
    else process.env.NOTIVORA_CONFIG_SECRET = previous
  }
})

test('onReply media.fetch returns WhatsApp bytes', async () => {
  const { notifications, handler, replies } = await createNotivoraForTests({
    features: ['twilio-whatsapp', 'templates', 'replies'],
    templates: TEMPLATES,
    clock: createClock(),
    fetch: async (_url, init) => {
      if ((init?.method ?? 'GET').toUpperCase() === 'GET') {
        return new Response(MEDIA_MARKER, { status: 200, headers: { 'content-type': 'audio/ogg' } })
      }
      return new Response(JSON.stringify({ sid: 'SM_1' }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      })
    },
  })
  await sendTemplate(notifications, 'whatsapp-onreply-fetch', {
    expectsReply: { accept: ['text', 'audio'] },
  })
  const inbound = await handler(
    webhookRequest({
      MessageSid: 'SM_audio_fetch',
      From: `whatsapp:${PHONE}`,
      To: FROM,
      Body: '',
      NumMedia: '1',
      MediaContentType0: 'audio/ogg',
      MediaUrl0: MEDIA_URL,
    }),
  )
  assert.equal(inbound.status, 200)
  assert.equal(typeof replies.calls[0]?.media?.fetch, 'function')
  const fetched = await replies.calls[0]?.media?.fetch?.()
  assert.equal(new TextDecoder().decode(fetched?.bytes), MEDIA_MARKER)
})

test('WhatsApp OriginalRepliedMessageSid correlates as provider_thread', async () => {
  let sid = 0
  const { notifications, handler, replies } = await createNotivoraForTests({
    features: ['twilio-whatsapp', 'templates', 'replies'],
    templates: TEMPLATES,
    clock: createClock(),
    fetch: async () => {
      sid += 1
      return new Response(JSON.stringify({ sid: `SM_out_${sid}` }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      })
    },
  })
  const first = await sendTemplate(notifications, 'whatsapp-thread-1', { expectsReply: { policy: 'until_expiry' } })
  await sendTemplate(notifications, 'whatsapp-thread-2', {
    expectsReply: { policy: 'until_expiry' },
    to: { subjectId: 'user-2', phone: '+15555550200' },
  })
  const inbound = await handler(
    webhookRequest({
      MessageSid: 'SM_thread_reply',
      From: `whatsapp:${PHONE}`,
      To: FROM,
      Body: 'Yes.',
      OriginalRepliedMessageSid: 'SM_out_1',
    }),
  )
  assert.equal(inbound.status, 200)
  assert.equal(replies.calls[0]?.correlation, 'provider_thread')
  assert.equal(replies.calls[0]?.notificationId, first.notificationId)
})
