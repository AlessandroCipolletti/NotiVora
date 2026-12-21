import { AsyncLocalStorage } from 'node:async_hooks'
import {
  isMemorySqliteUrl,
  isMysqlUrl,
  isPostgresUrl,
  isSqliteUrl,
  openDriver,
  type SqlDriver,
} from './driver.js'

type Slot = {
  driver: Promise<SqlDriver>
  inflight: number
  holds: number
}

const slots = new Map<string, Slot>()
const sqliteTails = new Map<string, Promise<void>>()
const sqliteHeld = new AsyncLocalStorage<Set<string>>()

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
  const slot: Slot = { driver, inflight: 0, holds: 0 }
  slots.set(databaseUrl, slot)
  return slot
}

async function maybeClose(databaseUrl: string, slot: Slot): Promise<void> {
  if (slot.holds > 0 || slot.inflight > 0) return
  if (slots.get(databaseUrl) !== slot) return
  slots.delete(databaseUrl)
  const driver = await slot.driver.catch(() => undefined)
  if (driver) await driver.close()
}

export async function acquireSharedDriver(databaseUrl: string): Promise<SqlDriver> {
  const slot = slotFor(databaseUrl)
  slot.inflight += 1
  try {
    return await slot.driver
  } catch (error) {
    slot.inflight = Math.max(0, slot.inflight - 1)
    await maybeClose(databaseUrl, slot)
    throw error
  }
}

export async function releaseSharedDriver(databaseUrl: string): Promise<void> {
  const slot = slots.get(databaseUrl)
  if (!slot) return
  slot.inflight = Math.max(0, slot.inflight - 1)
  await maybeClose(databaseUrl, slot)
}

export async function holdSharedDriver(databaseUrl: string): Promise<void> {
  if (!usesSharedDriver(databaseUrl)) return
  const slot = slotFor(databaseUrl)
  slot.holds += 1
  try {
    await slot.driver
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
  slots.clear()
  sqliteTails.clear()
  for (const [, slot] of pending) {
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
