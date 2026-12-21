import assert from 'node:assert/strict'
import test from 'node:test'
import { MYSQL_KEY_COLUMNS, mysqlVarcharLength, schemaSql, TABLE_SQL } from '../dist/storage/schema.js'

test('MySQL schema rewrite uses VARCHAR keys, quotes text, and drops TEXT primary keys', () => {
  for (const table of Object.keys(TABLE_SQL)) {
    const mysql = schemaSql(table, 'mysql')
    assert.equal(mysql.includes('TEXT PRIMARY KEY'), false, table)
    assert.equal(/\bTEXT NOT NULL UNIQUE\b/.test(mysql), false, table)
    for (const column of MYSQL_KEY_COLUMNS[table] ?? []) {
      assert.match(mysql, new RegExp(`\\b${column} VARCHAR\\(${mysqlVarcharLength(column)}\\)`), `${table}.${column}`)
    }
  }

  const notifications = schemaSql('notivora_notifications', 'mysql')
  assert.match(notifications, /id VARCHAR\(191\) PRIMARY KEY/)
  assert.match(notifications, /idempotency_key VARCHAR\(255\) NOT NULL UNIQUE/)
  assert.match(notifications, /data_json TEXT NOT NULL/)

  const deliveries = schemaSql('notivora_deliveries', 'mysql')
  assert.match(deliveries, /address VARCHAR\(320\)/)
  assert.match(deliveries, /status VARCHAR\(191\) NOT NULL/)
  assert.match(deliveries, /next_attempt_at VARCHAR\(191\) NOT NULL/)
  assert.match(deliveries, /claimed_at VARCHAR\(191\)/)
  assert.match(deliveries, /accepted_at VARCHAR\(191\)/)

  const inbound = schemaSql('notivora_inbound_messages', 'mysql')
  assert.match(inbound, /`text` TEXT/)
  assert.equal(inbound.includes('"text"'), false)

  const sqlite = schemaSql('notivora_inbound_messages', 'sqlite')
  const postgres = schemaSql('notivora_inbound_messages', 'postgres')
  assert.match(sqlite, /"text" TEXT/)
  assert.match(postgres, /"text" TEXT/)
  assert.match(schemaSql('notivora_notifications', 'sqlite'), /id TEXT PRIMARY KEY/)
  assert.match(schemaSql('notivora_suppressions', 'mysql'), /address VARCHAR\(320\) NOT NULL/)
})
