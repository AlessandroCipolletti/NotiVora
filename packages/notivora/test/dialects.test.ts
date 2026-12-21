import assert from 'node:assert/strict'
import test from 'node:test'
import type { Clock } from '../dist/clock.js'
import { createHmac } from 'node:crypto'
import { createNotivoraForTests, TEST_RESEND_WEBHOOK_SECRET } from '../dist/testing/index.js'
import { openDriver } from '../dist/storage/driver.js'
import { listNotivoraTables, migrate, migrateStatus, tableExists } from '../dist/storage/migrate.js'
import {
  inboundTextColumn,
  MYSQL_KEY_COLUMNS,
  mysqlVarcharLength,
  schemaSql,
  TABLE_SQL,
} from '../dist/storage/schema.js'
import { closeAllSharedDrivers } from '../dist/storage/shared.js'
import type { TransportAdapter } from '../dist/send/types.js'
import {
  createSiblingDatabase,
  dropSiblingDatabase,
  externalDatabaseUrls,
  withIsolatedDatabase,
} from './external-db.ts'

const ALL_TABLES = Object.keys(TABLE_SQL).sort()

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

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = (): void => undefined
  const promise = new Promise<void>((next) => {
    resolve = next
  })
  return { promise, resolve }
}

async function forEachExternal(
  t: { skip(message?: string): void },
  run: (databaseUrl: string, baseUrl: string) => Promise<void>,
): Promise<void> {
  const urls = externalDatabaseUrls()
  if (urls.length === 0) {
    t.skip('NOTIVORA_POSTGRES_URL and NOTIVORA_MYSQL_URL are unset')
    return
  }
  for (const baseUrl of urls) {
    await withIsolatedDatabase(baseUrl, (databaseUrl) => run(databaseUrl, baseUrl))
  }
}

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

test('external dialect migrate creates every table and doctor can reach the database', async (t) => {
  await forEachExternal(t, async (databaseUrl) => {
    const helper = await createNotivoraForTests({ databaseUrl, features: 'all' })
    try {
      const status = await migrateStatus({ databaseUrl, features: 'all' })
      assert.equal(status.migrated, true)
      const doctor = await helper.client.doctor()
      assert.equal(doctor.database, 'up')
      const driver = await openDriver(databaseUrl)
      try {
        assert.deepEqual((await listNotivoraTables(driver)).sort(), ALL_TABLES)
        if (driver.dialect === 'mysql') {
          for (const [table, columns] of Object.entries(MYSQL_KEY_COLUMNS)) {
            for (const column of columns) {
              const info = await driver.get<{ data_type: string; character_maximum_length: number | string }>(
                `SELECT data_type AS data_type, character_maximum_length AS character_maximum_length
                 FROM information_schema.columns
                 WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?`,
                [table, column],
              )
              assert.equal(info?.data_type.toLowerCase(), 'varchar', `${table}.${column}`)
              assert.equal(Number(info?.character_maximum_length), mysqlVarcharLength(column), `${table}.${column}`)
            }
          }
          const prefix = await driver.get<{ sub_part: number | null }>(
            `SELECT sub_part AS sub_part FROM information_schema.statistics
             WHERE table_schema = DATABASE() AND table_name = 'notivora_deliveries'
               AND index_name = 'notivora_deliveries_due' AND column_name = 'status'`,
          )
          assert.equal(prefix?.sub_part ?? null, null)
        }
      } finally {
        await driver.close()
      }
    } finally {
      await helper.close()
    }
  })
})

test('external dialect unique keys reject duplicates and send replays the same idempotency key', async (t) => {
  await forEachExternal(t, async (databaseUrl) => {
    const helper = await createNotivoraForTests({ databaseUrl, features: 'inbox' })
    try {
      const first = await helper.client.send({
        idempotencyKey: 'dialect-idem',
        to: { subjectId: 'user-1' },
        category: 'product',
        channels: ['in_app'],
        inline: { title: 'Once', body: 'Once' },
      })
      const replay = await helper.client.send({
        idempotencyKey: 'dialect-idem',
        to: { subjectId: 'user-1' },
        category: 'product',
        channels: ['in_app'],
        inline: { title: 'Once', body: 'Once' },
      })
      assert.equal(replay.notificationId, first.notificationId)

      const driver = await openDriver(databaseUrl)
      try {
        await assert.rejects(() =>
          driver.run(
            `INSERT INTO notivora_notifications (id, idempotency_key, category, data_json, created_at)
             VALUES (?, ?, 'product', '{}', ?)`,
            ['dup-notification', 'dialect-idem', '2026-01-01T00:00:00.000Z'],
          ),
        )
        await driver.run(
          `INSERT INTO notivora_notifications (id, idempotency_key, category, data_json, created_at)
           VALUES (?, ?, 'product', '{}', ?)`,
          ['unique-notification', 'unique-key', '2026-01-01T00:00:00.000Z'],
        )
        await driver.run(
          `INSERT INTO notivora_deliveries
            (id, notification_id, subject_id, channel, status, next_attempt_at, created_at)
           VALUES (?, ?, 'user-1', 'in_app', 'queued', ?, ?)`,
          ['unique-delivery', 'unique-notification', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'],
        )
        await assert.rejects(() =>
          driver.run(
            `INSERT INTO notivora_deliveries
              (id, notification_id, subject_id, channel, status, next_attempt_at, created_at)
             VALUES (?, ?, 'user-1', 'in_app', 'queued', ?, ?)`,
            ['unique-delivery-2', 'unique-notification', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'],
          ),
        )
      } finally {
        await driver.close()
      }
    } finally {
      await helper.close()
    }
  })
})

test('external dialect in-app send lists the inbox and marks the row read', async (t) => {
  await forEachExternal(t, async (databaseUrl) => {
    const helper = await createNotivoraForTests({ databaseUrl, features: 'inbox' })
    try {
      const sent = await helper.client.send({
        idempotencyKey: 'dialect-inbox',
        to: { subjectId: 'user-1' },
        category: 'product',
        channels: ['in_app'],
        inline: { title: 'Ready', body: 'Open the inbox' },
      })
      assert.equal(sent.status, 'sent')
      const listed = await helper.handler(
        new Request('http://notivora.local/notivora/inbox', {
          headers: { 'x-subject-id': 'user-1' },
        }),
      )
      assert.equal(listed.status, 200)
      const body = (await listed.json()) as { items: Array<{ id: string; readAt: string | null }> }
      assert.equal(body.items.length, 1)
      assert.equal(body.items[0]?.readAt, null)
      const read = await helper.handler(
        new Request(`http://notivora.local/notivora/inbox/${body.items[0]?.id}/read`, {
          method: 'POST',
          headers: { 'x-subject-id': 'user-1' },
        }),
      )
      assert.equal(read.status, 200)
    } finally {
      await helper.close()
    }
  })
})

test('external dialect preference and provider-event unique keys reject duplicates', async (t) => {
  await forEachExternal(t, async (databaseUrl) => {
    await migrate({ databaseUrl, features: ['in-app', 'resend', 'preferences'] })
    const driver = await openDriver(databaseUrl)
    try {
      await driver.run(
        `INSERT INTO notivora_preferences (subject_id, tenant_id, category, channel, state, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        ['user-1', '', 'product', 'in_app', 'opted_out', '2026-01-01T00:00:00.000Z'],
      )
      await assert.rejects(() =>
        driver.run(
          `INSERT INTO notivora_preferences (subject_id, tenant_id, category, channel, state, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          ['user-1', '', 'product', 'in_app', 'opted_in', '2026-01-01T00:00:00.000Z'],
        ),
      )
      await driver.run(
        `INSERT INTO notivora_provider_events (provider, event_id, received_at) VALUES (?, ?, ?)`,
        ['resend', 'evt-1', '2026-01-01T00:00:00.000Z'],
      )
      await assert.rejects(() =>
        driver.run(
          `INSERT INTO notivora_provider_events (provider, event_id, received_at) VALUES (?, ?, ?)`,
          ['resend', 'evt-1', '2026-01-01T00:00:00.000Z'],
        ),
      )
    } finally {
      await driver.close()
      await closeAllSharedDrivers()
    }
  })
})

test('external dialect stores an inbound reply in the quoted text column', async (t) => {
  await forEachExternal(t, async (databaseUrl) => {
    const helper = await createNotivoraForTests({
      databaseUrl,
      features: ['in-app', 'replies'],
    })
    try {
      const sent = await helper.client.send({
        idempotencyKey: 'dialect-reply',
        to: { subjectId: 'user-1' },
        category: 'transactional',
        channels: ['in_app'],
        inline: { title: 'Question', body: 'Any update?' },
        expectsReply: { policy: 'first' },
      })
      const listed = await helper.handler(
        new Request('http://notivora.local/notivora/inbox', {
          headers: { 'x-subject-id': 'user-1' },
        }),
      )
      const body = (await listed.json()) as { items: Array<{ id: string }> }
      const reply = await helper.handler(
        new Request(`http://notivora.local/notivora/inbox/${body.items[0]?.id}/reply`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-subject-id': 'user-1' },
          body: JSON.stringify({ text: 'Yes.' }),
        }),
      )
      assert.equal(reply.status, 200)
      assert.equal(helper.replies.calls[0]?.notificationId, sent.notificationId)
      const driver = await openDriver(databaseUrl)
      try {
        const inbound = await driver.get<{ text: string | null }>(
          `SELECT ${inboundTextColumn(driver.dialect)} AS text FROM notivora_inbound_messages`,
        )
        assert.equal(inbound?.text, 'Yes.')
      } finally {
        await driver.close()
      }
    } finally {
      await helper.close()
    }
  })
})

test('external dialect overlapping dispatch claims a due row once', async (t) => {
  await forEachExternal(t, async (databaseUrl) => {
    const queued = await createNotivoraForTests({ databaseUrl, features: ['in-app', 'resend'] })
    await queued.client.send({
      idempotencyKey: 'dialect-overlap',
      to: { subjectId: 'user-1', email: 'a@example.com' },
      category: 'transactional',
      channels: ['email'],
      inline: { title: 'Once', body: 'Once' },
      sendAt: '2099-01-01T00:00:00.000Z',
    })
    await queued.close()
    const prep = await openDriver(databaseUrl)
    try {
      await prep.run(`UPDATE notivora_deliveries SET next_attempt_at = ?`, ['2026-01-01T00:00:00.000Z'])
    } finally {
      await prep.close()
    }

    const entered = deferred()
    const release = deferred()
    const messages: number[] = []
    const transport: TransportAdapter = {
      async send() {
        messages.push(1)
        entered.resolve()
        await release.promise
      },
    }
    const first = await createNotivoraForTests({
      databaseUrl,
      transport,
      features: ['in-app', 'resend'],
    })
    const second = await createNotivoraForTests({
      databaseUrl,
      transport,
      features: ['in-app', 'resend'],
    })
    try {
      const firstDispatch = first.client.dispatch()
      const secondDispatch = second.client.dispatch()
      await entered.promise
      release.resolve()
      const results = await Promise.all([firstDispatch, secondDispatch])
      assert.equal(
        results.reduce((sum, result) => sum + result.sent, 0),
        1,
      )
      assert.equal(messages.length, 1)
    } finally {
      await first.close()
      await second.close()
    }
  })
})

test('external dialect dispatch claims at most 100 of 101 due rows', async (t) => {
  await forEachExternal(t, async (databaseUrl) => {
    const helper = await createNotivoraForTests({ databaseUrl, features: 'inbox' })
    try {
      await insertDueRows(databaseUrl, 101, 'page')
      const first = await helper.client.dispatch()
      assert.equal(first.claimed, 100)
      assert.equal(first.sent, 100)
      const second = await helper.client.dispatch()
      assert.equal(second.claimed, 1)
      assert.equal(second.sent, 1)
    } finally {
      await helper.close()
    }
  })
})

test('external dialect reclaims a stale sending row', async (t) => {
  await forEachExternal(t, async (databaseUrl) => {
    const clock = createClock()
    const helper = await createNotivoraForTests({ databaseUrl, clock, features: 'inbox' })
    try {
      await insertDueRows(databaseUrl, 1, 'stale')
      const driver = await openDriver(databaseUrl)
      try {
        await driver.run(`UPDATE notivora_deliveries SET status = 'sending', claimed_at = ? WHERE id = ?`, [
          '2025-12-31T23:45:00.000Z',
          'stale-delivery-000',
        ])
      } finally {
        await driver.close()
      }
      const result = await helper.client.dispatch()
      assert.equal(result.claimed, 1)
      assert.equal(result.sent, 1)
    } finally {
      await helper.close()
    }
  })
})

test('external dialect migrate adds claimed_at, accepted_at, and dispatch indexes to an existing deliveries table', async (t) => {
  await forEachExternal(t, async (databaseUrl) => {
    const driver = await openDriver(databaseUrl)
    try {
      await driver.exec(schemaSql('notivora_notifications', driver.dialect))
      const deliveries = schemaSql('notivora_deliveries', driver.dialect)
        .replace(/\n\s*claimed_at [^,\n]+,/, '')
        .replace(/\n\s*accepted_at [^,\n]+,/, '')
      await driver.exec(deliveries)
    } finally {
      await driver.close()
    }
    await migrate({ databaseUrl, features: 'inbox' })
    const after = await openDriver(databaseUrl)
    try {
      if (after.dialect === 'sqlite') throw new Error('dialect suite opened SQLite')
      if (after.dialect === 'postgres') {
        const column = await after.get<{ name: string }>(
          `SELECT column_name AS name FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = 'notivora_deliveries' AND column_name = 'claimed_at'`,
        )
        assert.equal(column?.name, 'claimed_at')
        const accepted = await after.get<{ name: string }>(
          `SELECT column_name AS name FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = 'notivora_deliveries' AND column_name = 'accepted_at'`,
        )
        assert.equal(accepted?.name, 'accepted_at')
        const due = await after.get<{ name: string }>(
          "SELECT indexname AS name FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'notivora_deliveries_due'",
        )
        const sending = await after.get<{ name: string }>(
          "SELECT indexname AS name FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'notivora_deliveries_sending'",
        )
        assert.equal(due?.name, 'notivora_deliveries_due')
        assert.equal(sending?.name, 'notivora_deliveries_sending')
      } else {
        const column = await after.get<{ name: string }>(
          `SELECT column_name AS name FROM information_schema.columns
           WHERE table_schema = DATABASE() AND table_name = 'notivora_deliveries' AND column_name = 'claimed_at'`,
        )
        assert.equal(column?.name, 'claimed_at')
        const accepted = await after.get<{ name: string }>(
          `SELECT column_name AS name FROM information_schema.columns
           WHERE table_schema = DATABASE() AND table_name = 'notivora_deliveries' AND column_name = 'accepted_at'`,
        )
        assert.equal(accepted?.name, 'accepted_at')
        const due = await after.get<{ name: string }>(
          `SELECT index_name AS name FROM information_schema.statistics
           WHERE table_schema = DATABASE() AND table_name = 'notivora_deliveries' AND index_name = 'notivora_deliveries_due'`,
        )
        const sending = await after.get<{ name: string }>(
          `SELECT index_name AS name FROM information_schema.statistics
           WHERE table_schema = DATABASE() AND table_name = 'notivora_deliveries' AND index_name = 'notivora_deliveries_sending'`,
        )
        assert.equal(due?.name, 'notivora_deliveries_due')
        assert.equal(sending?.name, 'notivora_deliveries_sending')
      }
    } finally {
      await after.close()
    }
  })
})

test('external dialect matches a Resend thread id that carries a domain suffix', async (t) => {
  await forEachExternal(t, async (databaseUrl) => {
    const helper = await createNotivoraForTests({
      databaseUrl,
      features: ['in-app', 'resend', 'replies'],
    })
    try {
      const first = await helper.client.send({
        idempotencyKey: 'dialect-thread-1',
        to: { subjectId: 'user-1', email: 'a@example.com' },
        category: 'transactional',
        channels: ['email'],
        inline: { title: 'Confirm', body: 'Can you confirm?' },
        expectsReply: true,
      })
      await helper.client.send({
        idempotencyKey: 'dialect-thread-2',
        to: { subjectId: 'user-1', email: 'a@example.com' },
        category: 'transactional',
        channels: ['email'],
        inline: { title: 'Second', body: 'Another question?' },
        expectsReply: true,
      })
      const driver = await openDriver(databaseUrl)
      const messageId = 'dialect-thread-first'
      try {
        await driver.run('UPDATE notivora_deliveries SET provider_message_id = ? WHERE notification_id = ?', [
          messageId,
          first.notificationId,
        ])
      } finally {
        await driver.close()
      }
      const payload = {
        type: 'email.received',
        data: {
          email_id: 'in_dialect_thread',
          from: 'a@example.com',
          to: ['inbox@reply.notivora.test'],
          text: 'Yes, confirmed.',
          headers: { 'In-Reply-To': `<${messageId}@email.example>` },
        },
      }
      const body = JSON.stringify(payload)
      const timestamp = String(Math.floor(Date.now() / 1000))
      const raw = TEST_RESEND_WEBHOOK_SECRET.slice('whsec_'.length)
      const signature = createHmac('sha256', Buffer.from(raw, 'base64'))
        .update(`msg_dialect_thread.${timestamp}.${body}`)
        .digest('base64')
      const response = await helper.handler(
        new Request('http://notivora.local/notivora/webhooks/resend', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'svix-id': 'msg_dialect_thread',
            'svix-timestamp': timestamp,
            'svix-signature': `v1,${signature}`,
          },
          body,
        }),
      )
      assert.equal(response.status, 200)
      assert.equal(helper.replies.calls[0]?.correlation, 'provider_thread')
      assert.equal(helper.replies.calls[0]?.notificationId, first.notificationId)
    } finally {
      await helper.close()
    }
  })
})

test('external dialect stores a 254-character email address and a 255-character idempotency key', async (t) => {
  await forEachExternal(t, async (databaseUrl) => {
    await migrate({ databaseUrl, features: ['in-app', 'resend'] })
    const driver = await openDriver(databaseUrl)
    try {
      const idempotencyKey = `k${'x'.repeat(254)}`
      const address = `${'a'.repeat(242)}@example.com`
      assert.equal(idempotencyKey.length, 255)
      assert.equal(address.length, 254)
      await driver.run(
        `INSERT INTO notivora_notifications (id, idempotency_key, category, data_json, created_at)
         VALUES (?, ?, 'product', '{}', ?)`,
        ['long-notification', idempotencyKey, '2026-01-01T00:00:00.000Z'],
      )
      await driver.run(
        `INSERT INTO notivora_suppressions (address, kind, reason, created_at) VALUES (?, 'email', 'bounce', ?)`,
        [address, '2026-01-01T00:00:00.000Z'],
      )
      const stored = await driver.get<{ idempotency_key: string }>(
        'SELECT idempotency_key FROM notivora_notifications WHERE id = ?',
        ['long-notification'],
      )
      const suppressed = await driver.get<{ address: string }>(
        'SELECT address FROM notivora_suppressions WHERE kind = ? AND address = ?',
        ['email', address],
      )
      assert.equal(stored?.idempotency_key, idempotencyKey)
      assert.equal(suppressed?.address, address)
    } finally {
      await driver.close()
      await closeAllSharedDrivers()
    }
  })
})

test('external dialect rewrites a leftover MySQL TEXT key column', async (t) => {
  await forEachExternal(t, async (databaseUrl) => {
    const driver = await openDriver(databaseUrl)
    try {
      if (driver.dialect !== 'mysql') return
      await driver.exec(`CREATE TABLE notivora_features (
        feature_id TEXT NOT NULL,
        baseline INTEGER NOT NULL,
        migrated_at TEXT NOT NULL
      )`)
    } finally {
      await driver.close()
    }
    await migrate({ databaseUrl, features: 'inbox' })
    const after = await openDriver(databaseUrl)
    try {
      if (after.dialect !== 'mysql') return
      const info = await after.get<{ data_type: string }>(
        `SELECT data_type AS data_type FROM information_schema.columns
         WHERE table_schema = DATABASE() AND table_name = 'notivora_features' AND column_name = 'feature_id'`,
      )
      assert.equal(info?.data_type.toLowerCase(), 'varchar')
    } finally {
      await after.close()
    }
  })
})

test('external dialect catalog lookups ignore notivora tables in another database', async (t) => {
  await forEachExternal(t, async (databaseUrl, baseUrl) => {
    const sibling = await createSiblingDatabase(baseUrl)
    const other = await openDriver(sibling.url)
    try {
      await other.exec(schemaSql('notivora_features', other.dialect))
    } finally {
      await other.close()
    }
    const driver = await openDriver(databaseUrl)
    try {
      assert.equal(await tableExists(driver, 'notivora_features'), false)
      assert.deepEqual(await listNotivoraTables(driver), [])
    } finally {
      await driver.close()
      await dropSiblingDatabase(baseUrl, sibling.name)
    }
  })
})
