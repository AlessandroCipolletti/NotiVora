import { randomUUID } from 'node:crypto'
import type { Clock } from '../clock.js'
import { PACKAGE_VERSION } from '../version.js'
import { createNotivoraHandler } from '../http/index.js'
import { createNotivoraWithOptions, type NotivoraClient } from '../server/create.js'
import { sqliteMemoryUrl } from '../storage/driver.js'
import { createResendTransport, type FetchLike } from '../channels/resend.js'
import { resolveFeatureSelection } from '../features/registry.js'
import type { TransportAdapter, TransportMessage } from '../send/types.js'
import type { TemplateRegistry } from '../templates.js'

export { PACKAGE_VERSION }
export type { TransportAdapter, TransportMessage }

export interface LogCapture {
  messages: TransportMessage[]
  adapter: TransportAdapter
}

export interface ResendCapture {
  requests: Array<{
    url: string
    authorization: string | null
    body: Record<string, unknown>
  }>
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
          ...(message.html ? { html: message.html } : {}),
          ...(message.headers ? { headers: message.headers } : {}),
        })
      },
    },
  }
}

export function createResendFakeFetch(options?: {
  status?: number
  body?: unknown
  capture?: LogCapture
  requests?: ResendCapture['requests']
}): { fetch: FetchLike; requests: ResendCapture['requests'] } {
  const requests = options?.requests ?? []
  return {
    requests,
    async fetch(url, init) {
      const headers = new Headers(init?.headers)
      const parsed = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
      requests.push({
        url,
        authorization: headers.get('authorization'),
        body: parsed,
      })
      options?.capture?.messages.push({
        channel: 'email',
        to: { subjectId: '', email: typeof parsed.to === 'string' ? parsed.to : undefined },
        title: typeof parsed.subject === 'string' ? parsed.subject : undefined,
        body: typeof parsed.text === 'string' ? parsed.text : undefined,
        ...(typeof parsed.html === 'string' ? { html: parsed.html } : {}),
        ...(parsed.headers && typeof parsed.headers === 'object' && !Array.isArray(parsed.headers)
          ? { headers: parsed.headers as Record<string, string> }
          : {}),
      })
      const status = options?.status ?? 200
      const body = options?.body ?? { id: 're_1' }
      return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      })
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
  resend: ResendCapture
  client: NotivoraClient
  databaseUrl: string
}

export async function createNotivoraForTests(options?: {
  features?: string | readonly string[]
  templates?: TemplateRegistry
  databaseUrl?: string
  clock?: Clock
  transport?: TransportAdapter
  fetch?: FetchLike
  prefix?: string
}): Promise<NotivoraTestHelper> {
  const capture = createLogCapture()
  const resend: ResendCapture = { requests: [] }
  const fake = createResendFakeFetch({ requests: resend.requests })
  const databaseUrl = options?.databaseUrl ?? sqliteMemoryUrl(`test-${randomUUID()}`)
  const features = options?.features ?? 'inbox'
  const fetchImpl = options?.fetch ?? fake.fetch
  const resendFallback = {
    apiKey: 're_test_helper',
    from: 'noreply@notivora.test',
  }
  const transport =
    options?.transport ??
    ({
      async send(message) {
        capture.messages.push(message)
        return createResendTransport({
          databaseUrl,
          installFeatures: resolveFeatureSelection(features),
          fetch: fetchImpl,
          fallback: resendFallback,
          includeEnv: false,
        }).send(message)
      },
    } satisfies TransportAdapter)
  const notifications = createNotivoraWithOptions({
    databaseUrl,
    features,
    templates: options?.templates,
    transport,
    fetch: fetchImpl,
    resendFallback,
    resendIncludeEnv: false,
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
  return { notifications, handler, capture, resend, client: notifications, databaseUrl }
}
