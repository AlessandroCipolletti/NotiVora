import { AsyncLocalStorage } from 'node:async_hooks'
import {
  isMemorySqliteUrl,
  isMysqlUrl,
  isPostgresUrl,
  isSqliteFileUrl,
  isSqliteUrl,
  openDriver,
  openSqliteFileReader,
  type SqlDriver,
} from './driver.js'

type Slot = {
  driver: Promise<SqlDriver>
  inflight: number
  holds: number
  readers: SqlDriver[]
}

const slots = new Map<string, Slot>()
const sqliteTails = new Map<string, Promise<void>>()
const sqliteHeld = new AsyncLocalStorage<Set<string>>()
const SQLITE_READER_LIMIT = 4
const sqliteReaders = new Map<string, SqlDriver[]>()
const sqliteReaderOpen = new Map<string, SqlDriver[]>()
const sqliteReaderOpening = new Map<string, number>()
const sqliteReaderWaiters = new Map<string, Array<() => void>>()

function isNamedMemorySqlite(databaseUrl: string): boolean {
  return databaseUrl.startsWith('sqlite:memory:') && databaseUrl !== 'sqlite:memory:'
}

function isAnonymousMemorySqlite(databaseUrl: string): boolean {
  return isMemorySqliteUrl(databaseUrl) && !isNamedMemorySqlite(databaseUrl)
}

export function usesSharedDriver(databaseUrl: string): boolean {
  if (isPostgresUrl(databaseUrl) || isMysqlUrl(databaseUrl)) return true
  return isSqliteUrl(databaseUrl) && !isAnonymousMemorySqlite(databaseUrl)
}

function slotFor(databaseUrl: string): Slot {
  const existing = slots.get(databaseUrl)
  if (existing) return existing
  const driver = openDriver(databaseUrl).catch((error: unknown) => {
    const current = slots.get(databaseUrl)
    if (current?.driver === driver) slots.delete(databaseUrl)
    throw error
  })
  const slot: Slot = { driver, inflight: 0, holds: 0, readers: [] }
  slots.set(databaseUrl, slot)
  return slot
}

function wakeSqliteReader(databaseUrl: string): void {
  const waiters = sqliteReaderWaiters.get(databaseUrl)
  const next = waiters?.shift()
  next?.()
}

async function closeReaders(databaseUrl: string): Promise<void> {
  const readers = sqliteReaderOpen.get(databaseUrl) ?? sqliteReaders.get(databaseUrl) ?? []
  sqliteReaders.delete(databaseUrl)
  sqliteReaderOpen.delete(databaseUrl)
  sqliteReaderOpening.delete(databaseUrl)
  const waiters = sqliteReaderWaiters.get(databaseUrl) ?? []
  sqliteReaderWaiters.delete(databaseUrl)
  for (const waiter of waiters) waiter()
  const slot = slots.get(databaseUrl)
  if (slot) slot.readers = []
  for (const reader of readers) await reader.close()
}

async function maybeClose(databaseUrl: string, slot: Slot): Promise<void> {
  if (slot.holds > 0 || slot.inflight > 0) return
  if (slots.get(databaseUrl) !== slot) return
  slots.delete(databaseUrl)
  await closeReaders(databaseUrl)
  const driver = await slot.driver.catch(() => undefined)
  if (driver) await driver.close()
}

async function syncBusy(slot: Slot): Promise<void> {
  const driver = await slot.driver.catch(() => undefined)
  driver?.setBusy?.(slot.inflight > 0)
}

export async function acquireSharedDriver(databaseUrl: string): Promise<SqlDriver> {
  const slot = slotFor(databaseUrl)
  slot.inflight += 1
  try {
    const driver = await slot.driver
    driver.setBusy?.(true)
    return driver
  } catch (error) {
    slot.inflight = Math.max(0, slot.inflight - 1)
    await syncBusy(slot)
    await maybeClose(databaseUrl, slot)
    throw error
  }
}

export async function releaseSharedDriver(databaseUrl: string): Promise<void> {
  const slot = slots.get(databaseUrl)
  if (!slot) return
  slot.inflight = Math.max(0, slot.inflight - 1)
  await syncBusy(slot)
  await maybeClose(databaseUrl, slot)
}

export async function holdSharedDriver(databaseUrl: string): Promise<void> {
  if (!usesSharedDriver(databaseUrl)) return
  const slot = slotFor(databaseUrl)
  slot.holds += 1
  try {
    await slot.driver
    await syncBusy(slot)
  } catch (error) {
    slot.holds = Math.max(0, slot.holds - 1)
    await maybeClose(databaseUrl, slot)
    throw error
  }
}

export async function unholdSharedDriver(databaseUrl: string): Promise<void> {
  if (!usesSharedDriver(databaseUrl)) return
  const slot = slots.get(databaseUrl)
  if (!slot) return
  slot.holds = Math.max(0, slot.holds - 1)
  await maybeClose(databaseUrl, slot)
}

export async function closeAllSharedDrivers(): Promise<void> {
  const pending = [...slots.entries()]
  const readerUrls = [
    ...new Set([...sqliteReaders.keys(), ...sqliteReaderOpen.keys(), ...pending.map(([databaseUrl]) => databaseUrl)]),
  ]
  slots.clear()
  sqliteTails.clear()
  for (const databaseUrl of readerUrls) await closeReaders(databaseUrl)
  for (const [, slot] of pending) {
    slot.readers = []
    const driver = await slot.driver.catch(() => undefined)
    if (driver) await driver.close()
  }
}

async function withSqliteLock<T>(databaseUrl: string, run: () => Promise<T>): Promise<T> {
  const held = sqliteHeld.getStore()
  if (held?.has(databaseUrl)) return run()
  const previous = sqliteTails.get(databaseUrl) ?? Promise.resolve()
  let unlock: () => void = () => undefined
  const current = new Promise<void>((resolve) => {
    unlock = resolve
  })
  sqliteTails.set(
    databaseUrl,
    previous.then(
      () => current,
      () => current,
    ),
  )
  await previous.catch(() => undefined)
  const nextHeld = new Set(held ?? [])
  nextHeld.add(databaseUrl)
  try {
    return await sqliteHeld.run(nextHeld, run)
  } finally {
    unlock()
  }
}

async function withSharedDriver<T>(databaseUrl: string, run: (driver: SqlDriver) => Promise<T>): Promise<T> {
  const driver = await acquireSharedDriver(databaseUrl)
  try {
    return await run(driver)
  } finally {
    await releaseSharedDriver(databaseUrl)
  }
}

async function checkoutSqliteReader(databaseUrl: string): Promise<SqlDriver> {
  for (;;) {
    const idle = sqliteReaders.get(databaseUrl) ?? []
    const existing = idle.pop()
    sqliteReaders.set(databaseUrl, idle)
    if (existing) return existing
    const open = sqliteReaderOpen.get(databaseUrl) ?? []
    const opening = sqliteReaderOpening.get(databaseUrl) ?? 0
    if (open.length + opening < SQLITE_READER_LIMIT) {
      sqliteReaderOpening.set(databaseUrl, opening + 1)
      const writer = await acquireSharedDriver(databaseUrl)
      try {
        const implementation = writer.sqliteImplementation ?? 'better-sqlite3'
        const reader = await openSqliteFileReader(databaseUrl, implementation)
        const nextOpen = sqliteReaderOpen.get(databaseUrl) ?? []
        nextOpen.push(reader)
        sqliteReaderOpen.set(databaseUrl, nextOpen)
        slots.get(databaseUrl)?.readers.push(reader)
        return reader
      } catch (error) {
        wakeSqliteReader(databaseUrl)
        throw error
      } finally {
        sqliteReaderOpening.set(databaseUrl, Math.max(0, (sqliteReaderOpening.get(databaseUrl) ?? 1) - 1))
        await releaseSharedDriver(databaseUrl)
      }
    }
    await new Promise<void>((resolve) => {
      const waiters = sqliteReaderWaiters.get(databaseUrl) ?? []
      waiters.push(resolve)
      sqliteReaderWaiters.set(databaseUrl, waiters)
    })
  }
}

function checkinSqliteReader(databaseUrl: string, reader: SqlDriver): void {
  const idle = sqliteReaders.get(databaseUrl) ?? []
  idle.push(reader)
  sqliteReaders.set(databaseUrl, idle)
  wakeSqliteReader(databaseUrl)
}

async function withSqliteFileRead<T>(databaseUrl: string, run: (driver: SqlDriver) => Promise<T>): Promise<T> {
  const slot = slotFor(databaseUrl)
  slot.inflight += 1
  await syncBusy(slot)
  const reader = await checkoutSqliteReader(databaseUrl)
  try {
    return await run(reader)
  } finally {
    checkinSqliteReader(databaseUrl, reader)
    slot.inflight = Math.max(0, slot.inflight - 1)
    await syncBusy(slot)
    await maybeClose(databaseUrl, slot)
  }
}

export async function withDatabaseDriver<T>(databaseUrl: string, run: (driver: SqlDriver) => Promise<T>): Promise<T> {
  if (!usesSharedDriver(databaseUrl)) {
    const driver = await openDriver(databaseUrl)
    try {
      return await run(driver)
    } finally {
      await driver.close()
    }
  }
  if (isSqliteUrl(databaseUrl)) {
    return withSqliteLock(databaseUrl, () => withSharedDriver(databaseUrl, run))
  }
  return withSharedDriver(databaseUrl, run)
}

export async function withDatabaseRead<T>(databaseUrl: string, run: (driver: SqlDriver) => Promise<T>): Promise<T> {
  if (isSqliteFileUrl(databaseUrl)) return withSqliteFileRead(databaseUrl, run)
  return withDatabaseDriver(databaseUrl, run)
}
