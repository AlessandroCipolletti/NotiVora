import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createNotivora } from '../dist/server/index.js'
import { withDriver } from '../dist/runtime/config-store.js'
import { sqliteMemoryUrl } from '../dist/storage/driver.js'
import {
  acquireSharedDriver,
  closeAllSharedDrivers,
  holdSharedDriver,
  releaseSharedDriver,
  unholdSharedDriver,
} from '../dist/storage/shared.js'

const postgresUrl = 'postgres://127.0.0.1:1/notivora-shared-driver'

async function postgresAvailable(): Promise<boolean> {
  try {
    await acquireSharedDriver(postgresUrl)
    await releaseSharedDriver(postgresUrl)
    return true
  } catch (error) {
    return (error as { code?: string }).code !== 'PEER_MISSING'
  }
}

test('postgres operations reuse one driver until close', async (t) => {
  if (!(await postgresAvailable())) {
    t.skip('pg is not installed')
    return
  }
  await closeAllSharedDrivers()
  await holdSharedDriver(postgresUrl)
  try {
    const first = await withDriver(postgresUrl, async (driver) => driver)
    const second = await withDriver(postgresUrl, async (driver) => driver)
    assert.equal(first, second)
    const acquired = await acquireSharedDriver(postgresUrl)
    try {
      assert.equal(acquired, first)
    } finally {
      await releaseSharedDriver(postgresUrl)
    }
  } finally {
    await unholdSharedDriver(postgresUrl)
    await closeAllSharedDrivers()
  }
})

test('a postgres client holds the shared driver until close', async (t) => {
  if (!(await postgresAvailable())) {
    t.skip('pg is not installed')
    return
  }
  await closeAllSharedDrivers()
  const client = createNotivora({ databaseUrl: postgresUrl, features: 'inbox' })
  try {
    await client.migrateStatus().catch(() => undefined)
    const held = await acquireSharedDriver(postgresUrl)
    const again = await withDriver(postgresUrl, async (driver) => driver)
    try {
      assert.equal(again, held)
    } finally {
      await releaseSharedDriver(postgresUrl)
    }
    await client.close()
    const reopened = await acquireSharedDriver(postgresUrl)
    try {
      assert.notEqual(reopened, held)
    } finally {
      await releaseSharedDriver(postgresUrl)
    }
  } finally {
    await client.close()
    await closeAllSharedDrivers()
  }
})

test('a sqlite file reuses one connection and nested withDriver does not deadlock', async () => {
  const databaseUrl = `sqlite:${path.join(mkdtempSync(path.join(tmpdir(), 'notivora-shared-sqlite-')), 'app.sqlite')}`
  await closeAllSharedDrivers()
  await holdSharedDriver(databaseUrl)
  try {
    const first = await withDriver(databaseUrl, async (driver) => driver)
    const nested = await withDriver(databaseUrl, async (outer) => {
      const inner = await withDriver(databaseUrl, async (driver) => driver)
      assert.equal(inner, outer)
      return outer
    })
    const second = await withDriver(databaseUrl, async (driver) => driver)
    assert.equal(first, nested)
    assert.equal(second, first)
  } finally {
    await unholdSharedDriver(databaseUrl)
    await closeAllSharedDrivers()
  }
})

test('a named in-memory sqlite URL reuses one connection', async () => {
  const databaseUrl = sqliteMemoryUrl(`shared-${Date.now()}`)
  await closeAllSharedDrivers()
  await holdSharedDriver(databaseUrl)
  try {
    const first = await withDriver(databaseUrl, async (driver) => driver)
    const second = await withDriver(databaseUrl, async (driver) => driver)
    assert.equal(first, second)
  } finally {
    await unholdSharedDriver(databaseUrl)
    await closeAllSharedDrivers()
  }
})
