import { openDriver } from '../dist/storage/driver.js'
import { closeAllSharedDrivers } from '../dist/storage/shared.js'

export function externalDatabaseUrls(): string[] {
  const postgres = process.env.NOTIVORA_POSTGRES_URL
  const mysql = process.env.NOTIVORA_MYSQL_URL
  if (process.env.NOTIVORA_REQUIRE_EXTERNAL_DB === '1') {
    if (!postgres) throw new Error('NOTIVORA_POSTGRES_URL is required')
    if (!mysql) throw new Error('NOTIVORA_MYSQL_URL is required')
  }
  return [postgres, mysql].filter((url): url is string => Boolean(url))
}

export async function withIsolatedDatabase(baseUrl: string, run: (url: string) => Promise<void>): Promise<void> {
  const name = isolatedName()
  const admin = await openDriver(baseUrl)
  try {
    await admin.exec(`CREATE DATABASE ${name}`)
  } finally {
    await admin.close()
  }
  try {
    await run(replaceDatabaseName(baseUrl, name))
  } finally {
    await closeAllSharedDrivers()
    const cleanup = await openDriver(baseUrl)
    try {
      await dropDatabase(cleanup, baseUrl, name)
    } finally {
      await cleanup.close()
    }
  }
}

export async function createSiblingDatabase(baseUrl: string): Promise<{ name: string; url: string }> {
  const name = isolatedName()
  const admin = await openDriver(baseUrl)
  try {
    await admin.exec(`CREATE DATABASE ${name}`)
  } finally {
    await admin.close()
  }
  return { name, url: replaceDatabaseName(baseUrl, name) }
}

export async function dropSiblingDatabase(baseUrl: string, name: string): Promise<void> {
  await closeAllSharedDrivers()
  const admin = await openDriver(baseUrl)
  try {
    await dropDatabase(admin, baseUrl, name)
  } finally {
    await admin.close()
  }
}

function isolatedName(): string {
  return `notivora_${Date.now().toString(36)}_${Math.random().toString(16).slice(2, 10)}`
}

function replaceDatabaseName(baseUrl: string, name: string): string {
  const url = new URL(baseUrl)
  url.pathname = `/${name}`
  return url.toString()
}

async function dropDatabase(
  driver: Awaited<ReturnType<typeof openDriver>>,
  baseUrl: string,
  name: string,
): Promise<void> {
  if (baseUrl.startsWith('postgres:') || baseUrl.startsWith('postgresql:')) {
    await driver.exec(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${name}' AND pid <> pg_backend_pid()`,
    )
  }
  await driver.exec(`DROP DATABASE IF EXISTS ${name}`)
}
