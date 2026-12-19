import type { SqlDriver } from './storage/driver.js'
import { tableExists } from './storage/migrate.js'
import type { SendChannel } from './send/types.js'

export function normalizeEmailAddress(address: string): string {
  return address.trim().toLowerCase()
}

export async function dropSuppressedChannels(options: {
  driver: SqlDriver
  channels: readonly SendChannel[]
  email?: string
}): Promise<SendChannel[]> {
  if (!options.channels.includes('email')) return [...options.channels]
  const email = options.email ? normalizeEmailAddress(options.email) : ''
  if (!email) return [...options.channels]
  if (!(await tableExists(options.driver, 'notivora_suppressions'))) return [...options.channels]
  const row = await options.driver.get<{ address: string }>(
    'SELECT address FROM notivora_suppressions WHERE kind = ? AND lower(address) = ?',
    ['email', email],
  )
  if (!row) return [...options.channels]
  return options.channels.filter((channel) => channel !== 'email')
}
