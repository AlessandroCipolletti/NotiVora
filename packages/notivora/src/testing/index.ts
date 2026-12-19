import { randomUUID } from 'node:crypto'
import type { Clock } from '../clock.js'
import { PACKAGE_VERSION } from '../version.js'
import { createNotivoraHandler } from '../http/index.js'
import { createNotivoraWithOptions, type NotivoraClient } from '../server/create.js'
import { sqliteMemoryUrl } from '../storage/driver.js'
import type { TransportAdapter, TransportMessage } from '../send/types.js'
import type { TemplateRegistry } from '../templates.js'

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
          ...(message.headers ? { headers: message.headers } : {}),
        })
      },
    },
  }
}

function headerValue(request: Request, name: string): string | undefined {
  const value = request.headers.get(name)?.trim()
  return value ? value : undefined
}

export interface NotivoraTestHelper {
  notifications: NotivoraClient
  handler: (request: Request) => Promise<Response>
  capture: LogCapture
  client: NotivoraClient
  databaseUrl: string
}

export async function createNotivoraForTests(options?: {
  features?: string | readonly string[]
  templates?: TemplateRegistry
  databaseUrl?: string
  clock?: Clock
  transport?: TransportAdapter
  prefix?: string
}): Promise<NotivoraTestHelper> {
  const capture = createLogCapture()
  const databaseUrl = options?.databaseUrl ?? sqliteMemoryUrl(`test-${randomUUID()}`)
  const notifications = createNotivoraWithOptions({
    databaseUrl,
    features: options?.features ?? 'inbox',
    templates: options?.templates,
    transport: options?.transport ?? capture.adapter,
    clock: options?.clock,
    unsubscribeSecret: 'test-unsubscribe-secret',
    unsubscribeBaseUrl: 'http://notivora.local',
    httpPrefix: options?.prefix,
  })
  await notifications.migrate()
  const handler = createNotivoraHandler({
    notifications,
    prefix: options?.prefix,
    authenticate: async (request) => {
      const subjectId = headerValue(request, 'x-subject-id')
      if (!subjectId) return null
      const tenantId = headerValue(request, 'x-tenant-id')
      return tenantId ? { subjectId, tenantId } : { subjectId }
    },
  })
  return { notifications, handler, capture, client: notifications, databaseUrl }
}
