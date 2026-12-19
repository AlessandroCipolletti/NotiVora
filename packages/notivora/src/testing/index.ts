import { randomUUID } from 'node:crypto'
import type { Clock } from '../clock.js'
import { PACKAGE_VERSION } from '../version.js'
import { createNotivoraHandler } from '../http/index.js'
import { createNotivoraWithOptions, type NotivoraClient } from '../server/create.js'
import { sqliteMemoryUrl } from '../storage/driver.js'
import { createEmailTransport } from '../channels/email.js'
import { type FetchLike } from '../channels/resend.js'
import { signSvixPayload } from '../channels/svix.js'
import { resolveFeatureSelection } from '../features/registry.js'
import type { TransportAdapter, TransportMessage } from '../send/types.js'
import type { TemplateRegistry } from '../templates.js'
import type { RoutingConfig } from '../routing.js'
import type { AudiencesConfig, ResolveRecipient, ResolveTenantRecipients } from '../audiences.js'
import { createSmtpFakeSocket, type SmtpCapture } from './smtp-fake.js'

export { createSmtpFakeSocket }
export type { SmtpCapture }
export { signSvixPayload }

export const TEST_RESEND_WEBHOOK_SECRET = `whsec_${Buffer.from('notivora-test-webhook-secret').toString('base64')}`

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
          ...(message.providerTemplateId ? { providerTemplateId: message.providerTemplateId } : {}),
          ...(message.data ? { data: message.data } : {}),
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

export interface BrevoCapture {
  requests: Array<{
    url: string
    apiKey: string | null
    body: Record<string, unknown>
  }>
}

export function createBrevoFakeFetch(options?: {
  status?: number
  body?: unknown
  requests?: BrevoCapture['requests']
}): { fetch: FetchLike; requests: BrevoCapture['requests'] } {
  const requests = options?.requests ?? []
  return {
    requests,
    async fetch(url, init) {
      const headers = new Headers(init?.headers)
      const parsed = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
      requests.push({
        url,
        apiKey: headers.get('api-key'),
        body: parsed,
      })
      const status = options?.status ?? 200
      const body = options?.body ?? { messageId: '<brevo_1@smtp-relay.mailin.fr>' }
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
  smtp: SmtpCapture
  brevo: BrevoCapture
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
  routing?: RoutingConfig
  resolveRecipient?: ResolveRecipient
  resolveTenantRecipients?: ResolveTenantRecipients
  audiences?: AudiencesConfig
}): Promise<NotivoraTestHelper> {
  const capture = createLogCapture()
  const resend: ResendCapture = { requests: [] }
  const fake = createResendFakeFetch({ requests: resend.requests })
  const brevo: BrevoCapture = { requests: [] }
  const brevoFake = createBrevoFakeFetch({ requests: brevo.requests })
  const smtpFake = createSmtpFakeSocket()
  const databaseUrl = options?.databaseUrl ?? sqliteMemoryUrl(`test-${randomUUID()}`)
  const features = options?.features ?? 'inbox'
  const selected = resolveFeatureSelection(features)
  const fetchImpl = options?.fetch ?? (selected.includes('brevo') ? brevoFake.fetch : fake.fetch)
  const resendFallback = {
    apiKey: 're_test_helper',
    from: 'noreply@notivora.test',
    webhookSecret: TEST_RESEND_WEBHOOK_SECRET,
  }
  const smtpFallback = {
    url: 'smtp://helper:helper-secret@127.0.0.1:587',
    from: 'noreply@notivora.test',
  }
  const brevoFallback = {
    apiKey: 'brevo_test_helper',
    from: 'noreply@notivora.test',
  }
  const transport =
    options?.transport ??
    ({
      async send(message) {
        capture.messages.push(message)
        return createEmailTransport({
          databaseUrl,
          installFeatures: selected,
          fetch: fetchImpl,
          resendFallback,
          resendIncludeEnv: false,
          smtpConnect: smtpFake.factory,
          smtpFallback,
          smtpIncludeEnv: false,
          brevoFallback,
          brevoIncludeEnv: false,
        }).send(message)
      },
    } satisfies TransportAdapter)
  const notifications = createNotivoraWithOptions({
    databaseUrl,
    features,
    templates: options?.templates,
    transport,
    fetch: fetchImpl,
    smtpSocketFactory: smtpFake.factory,
    resendFallback,
    resendIncludeEnv: false,
    smtpFallback,
    smtpIncludeEnv: false,
    brevoFallback,
    brevoIncludeEnv: false,
    clock: options?.clock,
    unsubscribeSecret: 'test-unsubscribe-secret',
    unsubscribeBaseUrl: 'http://notivora.local',
    httpPrefix: options?.prefix,
    routing: options?.routing,
    resolveRecipient: options?.resolveRecipient,
    resolveTenantRecipients: options?.resolveTenantRecipients,
    audiences: options?.audiences,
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
  return {
    notifications,
    handler,
    capture,
    resend,
    smtp: smtpFake.capture,
    brevo,
    client: notifications,
    databaseUrl,
  }
}
