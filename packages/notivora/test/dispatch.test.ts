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
    const row = await during.get<{ status: string }>('SELECT status FROM notivora_deliveries')
    assert.equal(row?.status, 'sending')
  } finally {
    await during.close()
  }
  release.resolve()
  await Promise.all([firstDispatch, secondDispatch])

  assert.equal(messages.length, 1)
  const after = await openDriver(databaseUrl)
  try {
    const row = await after.get<{ status: string }>('SELECT status FROM notivora_deliveries')
    assert.equal(row?.status, 'sent')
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
      `UPDATE notivora_deliveries SET status = 'sending' WHERE id = ? AND status = 'queued' AND next_attempt_at <= ?`,
      [row.id, row.next_attempt_at],
    )
    const second = await driver.run(
      `UPDATE notivora_deliveries SET status = 'sending' WHERE id = ? AND status = 'queued' AND next_attempt_at <= ?`,
      [row.id, row.next_attempt_at],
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
    const row = await failed.get<{ last_error_code: string | null; next_attempt_at: string }>(
      'SELECT last_error_code, next_attempt_at FROM notivora_deliveries WHERE notification_id = ?',
      [sent.notificationId],
    )
    assert.equal(row?.last_error_code, 'TRANSPORT_ERROR')
    assert.equal(row?.next_attempt_at, '2026-01-01T00:01:00.000Z')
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
    const row = await driver.get<{ status: string; attempts: number }>(
      'SELECT status, attempts FROM notivora_deliveries WHERE notification_id = ?',
      [sent.notificationId],
    )
    assert.equal(row?.status, 'failed')
    assert.equal(row?.attempts, 1)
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
