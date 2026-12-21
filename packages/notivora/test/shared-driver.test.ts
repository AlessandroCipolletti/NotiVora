import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createNotivora } from '../dist/server/index.js'
import { withDriver, withDriverRead } from '../dist/runtime/config-store.js'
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

test('a sqlite file read finishes while a write callback is still open', async () => {
  const databaseUrl = `sqlite:${path.join(mkdtempSync(path.join(tmpdir(), 'notivora-sqlite-read-')), 'app.sqlite')}`
  await closeAllSharedDrivers()
  await holdSharedDriver(databaseUrl)
  try {
    await withDriver(databaseUrl, (driver) => driver.exec('CREATE TABLE items (id TEXT PRIMARY KEY)'))
    let releaseWrite: () => void = () => undefined
    const writeGate = new Promise<void>((resolve) => {
      releaseWrite = resolve
    })
    let writeStarted: () => void = () => undefined
    const writeReady = new Promise<void>((resolve) => {
      writeStarted = resolve
    })
    const write = withDriver(databaseUrl, async (driver) => {
      await driver.run('INSERT INTO items (id) VALUES (?)', ['held'])
      writeStarted()
      await writeGate
    })
    await writeReady
    const read = withDriverRead(databaseUrl, (driver) => driver.get<{ id: string }>('SELECT id FROM items'))
    const winner = await Promise.race([
      read.then(() => 'read'),
      new Promise<'timeout'>((resolve) => {
        setTimeout(() => resolve('timeout'), 500)
      }),
    ])
    releaseWrite()
    await write
    assert.equal(winner, 'read')
    assert.equal((await read)?.id, 'held')
  } finally {
    await unholdSharedDriver(databaseUrl)
    await closeAllSharedDrivers()
  }
})

test('more sqlite file reads than the reader cap still finish', async () => {
  const databaseUrl = `sqlite:${path.join(mkdtempSync(path.join(tmpdir(), 'notivora-sqlite-reader-cap-')), 'app.sqlite')}`
  await closeAllSharedDrivers()
  await holdSharedDriver(databaseUrl)
  try {
    await withDriver(databaseUrl, (driver) => driver.exec('CREATE TABLE items (id TEXT PRIMARY KEY)'))
    await withDriver(databaseUrl, (driver) => driver.run('INSERT INTO items (id) VALUES (?)', ['cap']))
    const reads = await Promise.all(
      Array.from({ length: 8 }, () =>
        withDriverRead(databaseUrl, (driver) => driver.get<{ id: string }>('SELECT id FROM items')),
      ),
    )
    assert.equal(
      reads.every((row) => row?.id === 'cap'),
      true,
    )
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

test('an idle postgres or mysql client that skips close does not keep the process alive', async (t) => {
  const urls = [process.env.NOTIVORA_POSTGRES_URL, process.env.NOTIVORA_MYSQL_URL].filter(
    (url): url is string => Boolean(url),
  )
  if (urls.length === 0) {
    if (process.env.NOTIVORA_REQUIRE_EXTERNAL_DB === '1') {
      throw new Error('NOTIVORA_POSTGRES_URL or NOTIVORA_MYSQL_URL is required')
    }
    t.skip('external database URL is unset')
    return
  }
  const server = path.join(path.dirname(fileURLToPath(import.meta.url)), '../dist/server/index.js')
  const scriptPath = path.join(mkdtempSync(path.join(tmpdir(), 'notivora-idle-exit-')), 'idle-exit.mjs')
  writeFileSync(
    scriptPath,
    `import { createNotivora } from ${JSON.stringify(server)}
const client = createNotivora({ databaseUrl: process.env.TEST_DATABASE_URL, features: 'inbox' })
await client.migrate()
`,
  )
  for (const databaseUrl of urls) {
    const result = spawnSync(process.execPath, [scriptPath], {
      encoding: 'utf8',
      timeout: 8000,
      env: { ...process.env, TEST_DATABASE_URL: databaseUrl },
    })
    assert.equal(result.error, undefined, result.stderr)
    assert.equal(result.status, 0, result.stderr)
  }
})
