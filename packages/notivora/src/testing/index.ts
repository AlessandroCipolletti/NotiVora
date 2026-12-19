import { randomUUID } from 'node:crypto'
import type { Clock } from '../clock.js'
import { PACKAGE_VERSION } from '../version.js'
import { createNotivoraWithOptions, type NotivoraClient } from '../server/create.js'
import { sqliteMemoryUrl } from '../storage/driver.js'
import type { TransportAdapter, TransportMessage } from '../send/types.js'

export { PACKAGE_VERSION }
export type { TransportAdapter, TransportMessage }

export interface LogCapture {
  messages: TransportMessage[]
  adapter: TransportAdapter
}

export function createLogCapture(): LogCapture {
  const messages: TransportMessage[] = []
  return {
    messages,
    adapter: {
      async send(message) {
        messages.push({
          channel: message.channel,
          to: message.to,
          title: message.title,
          body: message.body,
        })
      },
    },
  }
}

export async function createNotivoraForTests(options?: {
  features?: string | readonly string[]
  databaseUrl?: string
  clock?: Clock
  transport?: TransportAdapter
}): Promise<{ client: NotivoraClient; capture: LogCapture; databaseUrl: string }> {
  const capture = createLogCapture()
  const databaseUrl = options?.databaseUrl ?? sqliteMemoryUrl(`test-${randomUUID()}`)
  const client = createNotivoraWithOptions({
    databaseUrl,
    features: options?.features ?? 'inbox',
    transport: options?.transport ?? capture.adapter,
    clock: options?.clock,
  })
  await client.migrate()
  return { client, capture, databaseUrl }
}
