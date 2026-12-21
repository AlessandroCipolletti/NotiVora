import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import type { Clock } from '../dist/clock.js'
import { main } from '../dist/cli/main.js'
import { createNotivora } from '../dist/server/index.js'
import { createNotivoraForTests } from '../dist/testing/index.js'
import { dispatchDue } from '../dist/send/dispatch.js'
import { withDriver } from '../dist/runtime/config-store.js'
import { openDriver, sqliteMemoryUrl } from '../dist/storage/driver.js'
import type { TransportAdapter, TransportMessage, TransportResult } from '../dist/send/types.js'

const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '../bin/notivora.js')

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

const EMAIL = ['in-app', 'resend'] as const

function emailSend(idempotencyKey: string, title: string) {
  return {
    idempotencyKey,
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'transactional' as const,
    channels: ['email'] as Array<'email'>,
    inline: { title },
  }
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = (): void => undefined
  const promise = new Promise<void>((next) => {
    resolve = next
  })
  return { promise, resolve }
}

test('two overlapping dispatch calls send a queued row once', async () => {
  const databaseUrl = `sqlite:${path.join(mkdtempSync(path.join(tmpdir(), 'notivora-overlap-')), 'app.sqlite')}`
  const queued = await createNotivoraForTests({ databaseUrl, features: [...EMAIL] })
  await queued.client.send({
    ...emailSend('overlap-1', 'Once'),
    sendAt: '2099-01-01T00:00:00.000Z',
  })
  const prep = await openDriver(databaseUrl)
  try {
    await prep.run(`UPDATE notivora_deliveries SET next_attempt_at = ?`, ['2026-01-01T00:00:00.000Z'])
  } finally {
    await prep.close()
  }

  const entered = deferred()
  const release = deferred()
  const messages: TransportMessage[] = []
  const transport: TransportAdapter = {
    async send(message) {
      messages.push(message)
      entered.resolve()
      await release.promise
    },
  }
  const first = await createNotivoraForTests({ databaseUrl, transport, features: [...EMAIL] })
  const second = await createNotivoraForTests({ databaseUrl, transport, features: [...EMAIL] })

  const firstDispatch = first.client.dispatch()
  const secondDispatch = second.client.dispatch()
  await entered.promise
  const during = await openDriver(databaseUrl)
  try {
    const row = await during.get<{ status: string; claimed_at: string | null }>(
      'SELECT status, claimed_at FROM notivora_deliveries',
    )
    assert.equal(row?.status, 'sending')
    assert.equal(typeof row?.claimed_at, 'string')
  } finally {
    await during.close()
  }
  release.resolve()
  await Promise.all([firstDispatch, secondDispatch])

  assert.equal(messages.length, 1)
  const after = await openDriver(databaseUrl)
  try {
    const row = await after.get<{ status: string; claimed_at: string | null }>(
      'SELECT status, claimed_at FROM notivora_deliveries',
    )
    assert.equal(row?.status, 'sent')
    assert.equal(row?.claimed_at, null)
  } finally {
    await after.close()
  }
})

test('a second SQL claim of the same queued row changes nothing', async () => {
  const databaseUrl = sqliteMemoryUrl(`claim-${Date.now()}`)
  const { client } = await createNotivoraForTests({ databaseUrl, features: [...EMAIL] })
  await client.send({
    ...emailSend('claim-1', 'Claim'),
    sendAt: '2099-01-01T00:00:00.000Z',
  })
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ id: string; next_attempt_at: string }>(
      'SELECT id, next_attempt_at FROM notivora_deliveries',
    )
    assert.ok(row)
    const first = await driver.run(
      `UPDATE notivora_deliveries SET status = 'sending', claimed_at = ? WHERE id = ? AND status = 'queued' AND next_attempt_at <= ?`,
      [row.next_attempt_at, row.id, row.next_attempt_at],
    )
    const second = await driver.run(
      `UPDATE notivora_deliveries SET status = 'sending', claimed_at = ? WHERE id = ? AND status = 'queued' AND next_attempt_at <= ?`,
      [row.next_attempt_at, row.id, row.next_attempt_at],
    )
    assert.equal(first.changes, 1)
    assert.equal(second.changes, 0)
  } finally {
    await driver.close()
  }
})

test('production email send stays unsent when the Resend key is empty', async () => {
  const previousKey = process.env.NOTIVORA_RESEND_API_KEY
  const previousFrom = process.env.NOTIVORA_EMAIL_FROM
  delete process.env.NOTIVORA_RESEND_API_KEY
  delete process.env.NOTIVORA_EMAIL_FROM
  const databaseUrl = sqliteMemoryUrl(`dispatch-queued-${Date.now()}`)
  const client = createNotivora({ databaseUrl, features: [...EMAIL] })
  await client.migrate()
  try {
    await assert.rejects(
      () => client.send(emailSend('stay-queued', 'Queued')),
      (error: unknown) => error instanceof Error && 'code' in error && error.code === 'PROVIDER_NOT_CONFIGURED',
    )
    const result = await client.dispatch()
    assert.deepEqual(result, { claimed: 0, sent: 0, retried: 0, failed: 0 })
  } finally {
    if (previousKey === undefined) delete process.env.NOTIVORA_RESEND_API_KEY
    else process.env.NOTIVORA_RESEND_API_KEY = previousKey
    if (previousFrom === undefined) delete process.env.NOTIVORA_EMAIL_FROM
    else process.env.NOTIVORA_EMAIL_FROM = previousFrom
  }
})

test('a retryable failure waits one minute before the next attempt', async () => {
  const clock = createClock()
  let calls = 0
  const transport: TransportAdapter = {
    async send() {
      calls += 1
      if (calls === 1) throw new Error('network')
    },
  }
  const { client, databaseUrl } = await createNotivoraForTests({ clock, transport, features: [...EMAIL] })
  const sent = await client.send(emailSend('retry-1', 'Retry'))
  assert.equal(calls, 1)
  assert.equal(sent.status, 'queued')
  const failed = await openDriver(databaseUrl)
  try {
    const row = await failed.get<{ last_error_code: string | null; next_attempt_at: string; claimed_at: string | null }>(
      'SELECT last_error_code, next_attempt_at, claimed_at FROM notivora_deliveries WHERE notification_id = ?',
      [sent.notificationId],
    )
    assert.equal(row?.last_error_code, 'TRANSPORT_ERROR')
    assert.equal(row?.next_attempt_at, '2026-01-01T00:01:00.000Z')
    assert.equal(row?.claimed_at, null)
  } finally {
    await failed.close()
  }

  clock.advance(30_000)
  await client.dispatch()
  assert.equal(calls, 1)

  clock.advance(30_000)
  await client.dispatch()
  assert.equal(calls, 2)

  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ status: string; attempts: number; last_error_code: string | null }>(
      'SELECT status, attempts, last_error_code FROM notivora_deliveries WHERE notification_id = ?',
      [sent.notificationId],
    )
    assert.equal(row?.status, 'sent')
    assert.equal(row?.attempts, 2)
    assert.equal(row?.last_error_code, null)
  } finally {
    await driver.close()
  }
})

test('the fifth retryable failure leaves the delivery failed', async () => {
  const clock = createClock()
  let calls = 0
  const transport: TransportAdapter = {
    async send(): Promise<TransportResult> {
      calls += 1
      return { retry: true, errorCode: 'TEMPORARY' }
    },
  }
  const { client, databaseUrl } = await createNotivoraForTests({ clock, transport, features: [...EMAIL] })
  const sent = await client.send(emailSend('fail-5', 'Fail'))
  assert.equal(calls, 1)

  for (const wait of [60_000, 5 * 60_000, 30 * 60_000, 2 * 60 * 60_000]) {
    clock.advance(wait)
    await client.dispatch()
  }
  assert.equal(calls, 5)

  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ status: string; attempts: number }>(
      'SELECT status, attempts FROM notivora_deliveries WHERE notification_id = ?',
      [sent.notificationId],
    )
    assert.equal(row?.status, 'failed')
    assert.equal(row?.attempts, 5)
  } finally {
    await driver.close()
  }

  clock.advance(2 * 60 * 60_000)
  await client.dispatch()
  assert.equal(calls, 5)
})

test('sendAt one hour ahead stays out of the capture until the clock passes it', async () => {
  const clock = createClock()
  const { client, capture } = await createNotivoraForTests({ clock })
  const sendAt = new Date(clock.now().getTime() + 60 * 60_000).toISOString()
  const sent = await client.send({
    idempotencyKey: 'later-1',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    inline: { title: 'Later' },
    sendAt,
  })
  assert.equal(sent.status, 'queued')
  assert.equal(capture.messages.length, 0)

  await client.dispatch()
  assert.equal(capture.messages.length, 0)

  clock.advance(60 * 60_000)
  await client.dispatch()
  assert.equal(capture.messages.length, 0)
  const after = await client.send({
    idempotencyKey: 'later-1',
    to: { subjectId: 'user-1' },
    category: 'transactional',
    inline: { title: 'Later' },
    sendAt,
  })
  assert.equal(after.status, 'sent')
})

test('a non-retryable failure is failed with attempts still 1', async () => {
  const transport: TransportAdapter = {
    async send(): Promise<TransportResult> {
      return { retry: false, errorCode: 'HTTP_400' }
    },
  }
  const { client, databaseUrl } = await createNotivoraForTests({ transport, features: [...EMAIL] })
  const sent = await client.send(emailSend('no-retry', 'Stop'))
  assert.equal(sent.deliveries[0]?.status, 'failed')

  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ status: string; attempts: number; claimed_at: string | null }>(
      'SELECT status, attempts, claimed_at FROM notivora_deliveries WHERE notification_id = ?',
      [sent.notificationId],
    )
    assert.equal(row?.status, 'failed')
    assert.equal(row?.attempts, 1)
    assert.equal(row?.claimed_at, null)
  } finally {
    await driver.close()
  }

  await client.dispatch()
  const after = await openDriver(databaseUrl)
  try {
    const row = await after.get<{ attempts: number }>(
      'SELECT attempts FROM notivora_deliveries WHERE notification_id = ?',
      [sent.notificationId],
    )
    assert.equal(row?.attempts, 1)
  } finally {
    await after.close()
  }
})

test('notivora dispatch against a memory URL exits 0', async () => {
  const databaseUrl = sqliteMemoryUrl(`cli-dispatch-${Date.now()}`)
  const previousUrl = process.env.NOTIVORA_DATABASE_URL
  const previousFeatures = process.env.NOTIVORA_FEATURES
  process.env.NOTIVORA_DATABASE_URL = databaseUrl
  process.env.NOTIVORA_FEATURES = 'inbox'
  try {
    assert.equal(await main(['node', 'notivora', 'migrate']), 0)
    assert.equal(await main(['node', 'notivora', 'dispatch']), 0)
  } finally {
    if (previousUrl === undefined) delete process.env.NOTIVORA_DATABASE_URL
    else process.env.NOTIVORA_DATABASE_URL = previousUrl
    if (previousFeatures === undefined) delete process.env.NOTIVORA_FEATURES
    else process.env.NOTIVORA_FEATURES = previousFeatures
  }
})

test('notivora dispatch binary against a file database exits 0', async () => {
  const databaseUrl = `sqlite:${path.join(mkdtempSync(path.join(tmpdir(), 'notivora-dispatch-')), 'app.sqlite')}`
  const client = createNotivora({ databaseUrl, features: 'inbox' })
  await client.migrate()
  const result = spawnSync(process.execPath, [cli, 'dispatch'], {
    encoding: 'utf8',
    env: { ...process.env, NOTIVORA_DATABASE_URL: databaseUrl, NOTIVORA_FEATURES: 'inbox' },
  })
  assert.equal(result.status, 0)
})

test('notivora dispatch exits 1 with DATABASE_URL_MISSING when the URL is unset', async () => {
  const previous = process.env.NOTIVORA_DATABASE_URL
  delete process.env.NOTIVORA_DATABASE_URL
  const chunks: string[] = []
  const write = process.stdout.write.bind(process.stdout)
  process.stdout.write = ((chunk: string | Uint8Array) => {
    chunks.push(String(chunk))
    return true
  }) as typeof process.stdout.write
  try {
    const status = await main(['node', 'notivora', 'dispatch', '--json'])
    assert.equal(status, 1)
    const report = JSON.parse(chunks.join('')) as { ok: boolean; code: string }
    assert.equal(report.ok, false)
    assert.equal(report.code, 'DATABASE_URL_MISSING')
  } finally {
    process.stdout.write = write
    if (previous !== undefined) process.env.NOTIVORA_DATABASE_URL = previous
  }
})

async function insertDueRows(databaseUrl: string, count: number, prefix: string): Promise<void> {
  const driver = await openDriver(databaseUrl)
  try {
    await driver.run(
      `INSERT INTO notivora_notifications (id, idempotency_key, category, data_json, created_at)
       VALUES (?, ?, 'transactional', ?, ?)`,
      [
        `${prefix}-notification`,
        `${prefix}-key`,
        JSON.stringify({ inline: { title: prefix }, to: { subjectId: 'user-1' } }),
        '2026-01-01T00:00:00.000Z',
      ],
    )
    for (let index = 0; index < count; index += 1) {
      await driver.run(
        `INSERT INTO notivora_deliveries
          (id, notification_id, subject_id, channel, status, next_attempt_at, created_at)
         VALUES (?, ?, ?, 'in_app', 'queued', ?, ?)`,
        [
          `${prefix}-delivery-${String(index).padStart(3, '0')}`,
          `${prefix}-notification`,
          `user-${index}`,
          '2026-01-01T00:00:00.000Z',
          '2026-01-01T00:00:00.000Z',
        ],
      )
    }
  } finally {
    await driver.close()
  }
}

test('one dispatch claims 100 due rows and the next call claims the rest', async () => {
  const databaseUrl = sqliteMemoryUrl(`page-${Date.now()}`)
  const { client } = await createNotivoraForTests({ databaseUrl })
  await insertDueRows(databaseUrl, 101, 'page')

  const first = await client.dispatch()
  assert.equal(first.claimed, 100)
  assert.equal(first.sent, 100)

  const mid = await openDriver(databaseUrl)
  try {
    const queued = await mid.get<{ count: number }>(
      "SELECT COUNT(*) AS count FROM notivora_deliveries WHERE status = 'queued'",
    )
    assert.equal(Number(queued?.count), 1)
  } finally {
    await mid.close()
  }

  const second = await client.dispatch()
  assert.equal(second.claimed, 1)
  assert.equal(second.sent, 1)

  const driver = await openDriver(databaseUrl)
  try {
    const queued = await driver.get<{ count: number }>(
      "SELECT COUNT(*) AS count FROM notivora_deliveries WHERE status = 'queued'",
    )
    assert.equal(Number(queued?.count), 0)
  } finally {
    await driver.close()
  }
})

test('send pages a notification that has more than 100 due rows', async () => {
  const subjectIds = Array.from({ length: 60 }, (_, index) => `user-${index}`)
  const transport: TransportAdapter = {
    async send() {},
  }
  const { client, databaseUrl } = await createNotivoraForTests({
    transport,
    features: ['in-app', 'resend', 'audiences'],
    audiences: { maxRecipients: 60 },
    resolveRecipient: async (subjectId) => ({ subjectId, email: `${subjectId}@example.com` }),
  })
  const sent = await client.send({
    idempotencyKey: 'page-send-1',
    audience: { subjectIds, exceptActor: false },
    category: 'transactional',
    channels: ['in_app', 'email'],
    inline: { title: 'Paged', body: 'Paged' },
  })
  assert.equal(sent.deliveries.length, 120)
  assert.equal(
    sent.deliveries.every((delivery) => delivery.status === 'sent'),
    true,
  )

  const driver = await openDriver(databaseUrl)
  try {
    const queued = await driver.get<{ count: number }>(
      "SELECT COUNT(*) AS count FROM notivora_deliveries WHERE notification_id = ? AND status = 'queued'",
      [sent.notificationId],
    )
    assert.equal(Number(queued?.count), 0)
  } finally {
    await driver.close()
  }
})

test('a sending row claimed just under 15 minutes ago is not reclaimed', async () => {
  const clock = createClock()
  const databaseUrl = sqliteMemoryUrl(`fresh-boundary-${Date.now()}`)
  const { client } = await createNotivoraForTests({ databaseUrl, clock })
  await insertDueRows(databaseUrl, 1, 'fresh-boundary')

  const driver = await openDriver(databaseUrl)
  try {
    await driver.run(`UPDATE notivora_deliveries SET status = 'sending', claimed_at = ? WHERE id = ?`, [
      '2025-12-31T23:45:00.001Z',
      'fresh-boundary-delivery-000',
    ])
  } finally {
    await driver.close()
  }

  const result = await client.dispatch()
  assert.equal(result.claimed, 0)
  const after = await openDriver(databaseUrl)
  try {
    const row = await after.get<{ status: string }>('SELECT status FROM notivora_deliveries')
    assert.equal(row?.status, 'sending')
  } finally {
    await after.close()
  }
})

test('a sending row claimed exactly 15 minutes ago is reclaimed', async () => {
  const clock = createClock()
  const databaseUrl = sqliteMemoryUrl(`stale-boundary-${Date.now()}`)
  const { client } = await createNotivoraForTests({ databaseUrl, clock })
  await insertDueRows(databaseUrl, 1, 'stale-boundary')

  const driver = await openDriver(databaseUrl)
  try {
    await driver.run(`UPDATE notivora_deliveries SET status = 'sending', claimed_at = ? WHERE id = ?`, [
      '2025-12-31T23:45:00.000Z',
      'stale-boundary-delivery-000',
    ])
  } finally {
    await driver.close()
  }

  const result = await client.dispatch()
  assert.equal(result.claimed, 1)
  assert.equal(result.sent, 1)
})

test('two overlapping dispatch calls reclaim a stale sending row once', async () => {
  const databaseUrl = `sqlite:${path.join(mkdtempSync(path.join(tmpdir(), 'notivora-reclaim-overlap-')), 'app.sqlite')}`
  const queued = await createNotivoraForTests({ databaseUrl, features: [...EMAIL] })
  await queued.client.send({
    ...emailSend('reclaim-overlap-1', 'Once'),
    sendAt: '2099-01-01T00:00:00.000Z',
  })
  const prep = await openDriver(databaseUrl)
  try {
    await prep.run(
      `UPDATE notivora_deliveries SET status = 'sending', claimed_at = ?, next_attempt_at = ?`,
      ['2020-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'],
    )
  } finally {
    await prep.close()
  }

  const entered = deferred()
  const release = deferred()
  const messages: TransportMessage[] = []
  const transport: TransportAdapter = {
    async send(message) {
      messages.push(message)
      entered.resolve()
      await release.promise
    },
  }
  const first = await createNotivoraForTests({ databaseUrl, transport, features: [...EMAIL] })
  const second = await createNotivoraForTests({ databaseUrl, transport, features: [...EMAIL] })
  const firstDispatch = first.client.dispatch()
  const secondDispatch = second.client.dispatch()
  await entered.promise
  release.resolve()
  await Promise.all([firstDispatch, secondDispatch])
  assert.equal(messages.length, 1)
})

test('a sending row with a recent claimed_at is not reclaimed', async () => {
  const clock = createClock()
  const databaseUrl = sqliteMemoryUrl(`fresh-claim-${Date.now()}`)
  const { client } = await createNotivoraForTests({ databaseUrl, clock })
  await insertDueRows(databaseUrl, 1, 'fresh')

  const driver = await openDriver(databaseUrl)
  try {
    await driver.run(`UPDATE notivora_deliveries SET status = 'sending', claimed_at = ? WHERE id = ?`, [
      '2026-01-01T00:00:00.000Z',
      'fresh-delivery-000',
    ])
  } finally {
    await driver.close()
  }

  const result = await client.dispatch()
  assert.equal(result.claimed, 0)
  assert.equal(result.sent, 0)

  const after = await openDriver(databaseUrl)
  try {
    const row = await after.get<{ status: string; claimed_at: string | null }>(
      'SELECT status, claimed_at FROM notivora_deliveries',
    )
    assert.equal(row?.status, 'sending')
    assert.equal(row?.claimed_at, '2026-01-01T00:00:00.000Z')
  } finally {
    await after.close()
  }
})

test('a sending row with an old or null claimed_at is reclaimed and sent', async () => {
  const clock = createClock()
  const databaseUrl = sqliteMemoryUrl(`reclaim-${Date.now()}`)
  const { client } = await createNotivoraForTests({ databaseUrl, clock })
  await insertDueRows(databaseUrl, 2, 'reclaim')

  const driver = await openDriver(databaseUrl)
  try {
    await driver.run(
      `UPDATE notivora_deliveries SET status = 'sending', claimed_at = ? WHERE id = ?`,
      ['2025-12-31T23:44:00.000Z', 'reclaim-delivery-000'],
    )
    await driver.run(`UPDATE notivora_deliveries SET status = 'sending', claimed_at = NULL WHERE id = ?`, [
      'reclaim-delivery-001',
    ])
  } finally {
    await driver.close()
  }

  const result = await client.dispatch()
  assert.equal(result.claimed, 2)
  assert.equal(result.sent, 2)

  const after = await openDriver(databaseUrl)
  try {
    const rows = await after.all<{ status: string; claimed_at: string | null }>(
      'SELECT status, claimed_at FROM notivora_deliveries ORDER BY id',
    )
    assert.deepEqual(
      rows.map((row) => row.status),
      ['sent', 'sent'],
    )
    assert.equal(
      rows.every((row) => row.claimed_at === null),
      true,
    )
  } finally {
    await after.close()
  }
})

test('a stale sending row that already has a provider id is marked sent and not resent', async () => {
  const clock = createClock()
  const messages: TransportMessage[] = []
  const transport: TransportAdapter = {
    async send(message) {
      messages.push(message)
      return { retry: false, providerMessageId: 'should-not-send' }
    },
  }
  const { client, databaseUrl } = await createNotivoraForTests({ clock, transport, features: [...EMAIL] })
  const queued = await client.send({
    ...emailSend('accepted-1', 'Accepted'),
    sendAt: '2099-01-01T00:00:00.000Z',
  })
  const prep = await openDriver(databaseUrl)
  try {
    await prep.run(
      `UPDATE notivora_deliveries
       SET status = 'sending', claimed_at = ?, next_attempt_at = ?, provider_message_id = ?
       WHERE notification_id = ?`,
      ['2025-12-31T23:44:00.000Z', '2026-01-01T00:00:00.000Z', 'provider-accepted-1', queued.notificationId],
    )
  } finally {
    await prep.close()
  }

  const result = await client.dispatch()
  assert.equal(result.claimed, 0)
  assert.equal(messages.length, 0)

  const after = await openDriver(databaseUrl)
  try {
    const row = await after.get<{ status: string; provider_message_id: string | null; claimed_at: string | null }>(
      'SELECT status, provider_message_id, claimed_at FROM notivora_deliveries WHERE notification_id = ?',
      [queued.notificationId],
    )
    assert.equal(row?.status, 'sent')
    assert.equal(row?.provider_message_id, 'provider-accepted-1')
    assert.equal(row?.claimed_at, null)
  } finally {
    await after.close()
  }
})

test('a stale sending row that already has accepted_at is marked sent and not resent', async () => {
  const clock = createClock()
  const messages: TransportMessage[] = []
  const transport: TransportAdapter = {
    async send(message) {
      messages.push(message)
      return { retry: false }
    },
  }
  const { client, databaseUrl } = await createNotivoraForTests({ clock, transport, features: [...EMAIL] })
  const queued = await client.send({
    ...emailSend('accepted-at-1', 'Accepted'),
    sendAt: '2099-01-01T00:00:00.000Z',
  })
  const prep = await openDriver(databaseUrl)
  try {
    await prep.run(
      `UPDATE notivora_deliveries
       SET status = 'sending', claimed_at = ?, next_attempt_at = ?, accepted_at = ?
       WHERE notification_id = ?`,
      ['2025-12-31T23:44:00.000Z', '2026-01-01T00:00:00.000Z', '2025-12-31T23:44:01.000Z', queued.notificationId],
    )
  } finally {
    await prep.close()
  }

  const result = await client.dispatch()
  assert.equal(result.claimed, 0)
  assert.equal(messages.length, 0)

  const after = await openDriver(databaseUrl)
  try {
    const row = await after.get<{ status: string; accepted_at: string | null; claimed_at: string | null }>(
      'SELECT status, accepted_at, claimed_at FROM notivora_deliveries WHERE notification_id = ?',
      [queued.notificationId],
    )
    assert.equal(row?.status, 'sent')
    assert.equal(row?.accepted_at, '2025-12-31T23:44:01.000Z')
    assert.equal(row?.claimed_at, null)
  } finally {
    await after.close()
  }
})

test('a sqlite write finishes while dispatch is waiting on the provider', async () => {
  const databaseUrl = `sqlite:${path.join(mkdtempSync(path.join(tmpdir(), 'notivora-dispatch-unlock-')), 'app.sqlite')}`
  const entered = deferred()
  const release = deferred()
  const transport: TransportAdapter = {
    async send() {
      entered.resolve()
      await release.promise
      return { retry: false }
    },
  }
  const { client } = await createNotivoraForTests({ databaseUrl, transport, features: [...EMAIL] })
  await client.send({
    ...emailSend('dispatch-unlock-1', 'Unlock'),
    sendAt: '2099-01-01T00:00:00.000Z',
  })
  const prep = await openDriver(databaseUrl)
  try {
    await prep.run(`UPDATE notivora_deliveries SET next_attempt_at = ?`, ['2026-01-01T00:00:00.000Z'])
  } finally {
    await prep.close()
  }

  const dispatching = client.dispatch()
  await entered.promise
  const write = withDriver(databaseUrl, (driver) =>
    driver.run(`UPDATE notivora_deliveries SET last_error_code = ? WHERE status = 'sending'`, ['UNLOCK_PROBE']),
  )
  const winner = await Promise.race([
    write.then(() => 'write'),
    new Promise<'timeout'>((resolve) => {
      setTimeout(() => resolve('timeout'), 500)
    }),
  ])
  release.resolve()
  await dispatching
  assert.equal(winner, 'write')
  await write
})

test('a transport that resolves after the timeout does not mark the row sent', async () => {
  const clock = createClock()
  const release = deferred()
  const transport: TransportAdapter = {
    async send() {
      await release.promise
    },
  }
  const { client, databaseUrl } = await createNotivoraForTests({ clock, transport, features: [...EMAIL] })
  const queued = await client.send({
    ...emailSend('late-1', 'Late'),
    sendAt: '2099-01-01T00:00:00.000Z',
  })
  const prep = await openDriver(databaseUrl)
  try {
    await prep.run(`UPDATE notivora_deliveries SET next_attempt_at = ? WHERE notification_id = ?`, [
      '2026-01-01T00:00:00.000Z',
      queued.notificationId,
    ])
  } finally {
    await prep.close()
  }

  const result = await dispatchDue({
    databaseUrl,
    transport,
    clock,
    sendTimeoutMs: 25,
  })
  assert.equal(result.retried, 1)
  release.resolve()
  await new Promise((resolve) => setTimeout(resolve, 20))

  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ status: string; claimed_at: string | null }>(
      'SELECT status, claimed_at FROM notivora_deliveries WHERE notification_id = ?',
      [queued.notificationId],
    )
    assert.equal(row?.status, 'queued')
    assert.equal(row?.claimed_at, null)
  } finally {
    await driver.close()
  }
})

test('a transport that never resolves is timed out and retried', async () => {
  const clock = createClock()
  const transport: TransportAdapter = {
    async send() {
      return new Promise(() => undefined)
    },
  }
  const { client, databaseUrl } = await createNotivoraForTests({ clock, transport, features: [...EMAIL] })
  const queued = await client.send({
    ...emailSend('hang-1', 'Hang'),
    sendAt: '2099-01-01T00:00:00.000Z',
  })
  const prep = await openDriver(databaseUrl)
  try {
    await prep.run(`UPDATE notivora_deliveries SET next_attempt_at = ? WHERE notification_id = ?`, [
      '2026-01-01T00:00:00.000Z',
      queued.notificationId,
    ])
  } finally {
    await prep.close()
  }

  const result = await dispatchDue({
    databaseUrl,
    transport,
    clock,
    sendTimeoutMs: 25,
  })
  assert.equal(result.claimed, 1)
  assert.equal(result.retried, 1)
  assert.equal(result.sent, 0)

  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ status: string; last_error_code: string | null; claimed_at: string | null }>(
      'SELECT status, last_error_code, claimed_at FROM notivora_deliveries WHERE notification_id = ?',
      [queued.notificationId],
    )
    assert.equal(row?.status, 'queued')
    assert.equal(row?.last_error_code, 'TRANSPORT_ERROR')
    assert.equal(row?.claimed_at, null)
  } finally {
    await driver.close()
  }
})

test('notivora dispatch without --json still exits 1 when the URL is unset', () => {
  const env = { ...process.env }
  delete env.NOTIVORA_DATABASE_URL
  const result = spawnSync(process.execPath, [cli, 'dispatch'], {
    encoding: 'utf8',
    env,
  })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /DATABASE_URL_MISSING/)
})
