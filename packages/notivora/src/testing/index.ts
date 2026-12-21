import { generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import type { Clock } from '../clock.js'
import { PACKAGE_VERSION } from '../version.js'
import { createNotivoraHandler } from '../http/index.js'
import { createNotivoraWithOptions, type NotivoraClient } from '../server/create.js'
import { sqliteMemoryUrl } from '../storage/driver.js'
import { createDeliveryTransport } from '../channels/transport.js'
import { type FetchLike } from '../channels/resend.js'
import type { SesSendClient, SesSendEmailInput } from '../channels/ses.js'
import { generateVapidKeys } from '../channels/web-push.js'
import { signSvixPayload } from '../channels/svix.js'
import { resolveFeatureSelection } from '../features/registry.js'
import type { TransportAdapter, TransportMessage } from '../send/types.js'
import type { TemplateRegistry } from '../templates.js'
import type { RoutingConfig } from '../routing.js'
import type { AudiencesConfig, ResolveRecipient, ResolveTenantRecipients } from '../audiences.js'
import type { ActionEvent, OnAction } from '../actions.js'
import type { OnReply, ReplyEvent } from '../replies.js'
import { createSmtpFakeSocket, type SmtpCapture } from './smtp-fake.js'

const discordKeys = generateKeyPairSync('ed25519')
const discordSpki = discordKeys.publicKey.export({ type: 'spki', format: 'der' })
export const DISCORD_TEST_PUBLIC_KEY = Buffer.from(discordSpki).subarray(-32).toString('hex')

export function signDiscordTestRequest(timestamp: string, rawBody: string): string {
  return sign(null, Buffer.from(`${timestamp}${rawBody}`), discordKeys.privateKey).toString('hex')
}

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
  receiving?: Record<string, Record<string, unknown>>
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
      if (url.startsWith('https://api.resend.com/emails/receiving/')) {
        const emailId = decodeURIComponent(url.slice('https://api.resend.com/emails/receiving/'.length))
        const received = options?.receiving?.[emailId] ?? { id: emailId, text: null, headers: {} }
        return new Response(JSON.stringify(received), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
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
    sandbox: string | null
    body: Record<string, unknown>
  }>
}

export interface TwilioCapture {
  requests: Array<{
    url: string
    authorization: string | null
    to: string | null
    from: string | null
    body: string | null
    contentSid: string | null
    method: string
  }>
}

export function createTwilioFakeFetch(options?: {
  status?: number
  body?: unknown
  mediaBody?: string
  requests?: TwilioCapture['requests']
}): { fetch: FetchLike; requests: TwilioCapture['requests'] } {
  const requests = options?.requests ?? []
  return {
    requests,
    async fetch(url, init) {
      const headers = new Headers(init?.headers)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (method === 'GET') {
        requests.push({
          url,
          authorization: headers.get('authorization'),
          to: null,
          from: null,
          body: null,
          contentSid: null,
          method,
        })
        return new Response(options?.mediaBody ?? 'whatsapp-media', {
          status: 200,
          headers: { 'content-type': 'audio/ogg' },
        })
      }
      const params = new URLSearchParams(typeof init?.body === 'string' ? init.body : '')
      requests.push({
        url,
        authorization: headers.get('authorization'),
        to: params.get('To'),
        from: params.get('From'),
        body: params.get('Body'),
        contentSid: params.get('ContentSid'),
        method,
      })
      const status = options?.status ?? 201
      const responseBody = options?.body ?? { sid: 'SM_1' }
      return new Response(JSON.stringify(responseBody), {
        status,
        headers: { 'content-type': 'application/json' },
      })
    },
  }
}

export interface VonageCapture {
  requests: Array<{
    url: string
    authorization: string | null
    to: string | null
    from: string | null
    text: string | null
    type: string | null
    secretInBody: boolean
  }>
}

export function createVonageFakeFetch(options?: {
  status?: number
  body?: unknown
  requests?: VonageCapture['requests']
}): { fetch: FetchLike; requests: VonageCapture['requests'] } {
  const requests = options?.requests ?? []
  return {
    requests,
    async fetch(url, init) {
      const headers = new Headers(init?.headers)
      const params = new URLSearchParams(typeof init?.body === 'string' ? init.body : '')
      requests.push({
        url,
        authorization: headers.get('authorization'),
        to: params.get('to'),
        from: params.get('from'),
        text: params.get('text'),
        type: params.get('type'),
        secretInBody: params.has('api_secret') || params.has('api_key'),
      })
      const status = options?.status ?? 200
      const responseBody =
        options?.body ??
        ({
          'message-count': '1',
          messages: [{ to: params.get('to'), 'message-id': 'vonage_1', status: '0' }],
        } as const)
      return new Response(JSON.stringify(responseBody), {
        status,
        headers: { 'content-type': 'application/json' },
      })
    },
  }
}

export interface TelegramCapture {
  requests: Array<{
    url: string
    chatId: string | null
    text: string | null
  }>
}

export interface SlackCapture {
  requests: Array<{
    url: string
    text: string | null
    keys: string[]
  }>
}

export interface DiscordCapture {
  requests: Array<{
    url: string
    content: string | null
    keys: string[]
  }>
}

export interface WebPushCapture {
  requests: Array<{
    host: string
  }>
}

export interface SesCapture {
  requests: SesSendEmailInput[]
}

export function createSesFakeClient(options?: {
  requests?: SesCapture['requests']
  error?: unknown
  errors?: unknown[]
  messageId?: string
}): { client: SesSendClient; requests: SesCapture['requests'] } {
  const requests = options?.requests ?? []
  const errors = options?.errors ? [...options.errors] : undefined
  return {
    requests,
    client: {
      async send(input) {
        requests.push(input)
        const next = errors?.shift()
        if (next) throw next
        if (options?.error) throw options.error
        return { MessageId: options?.messageId ?? 'ses-message-1' }
      },
    },
  }
}

export function createDiscordFakeFetch(options?: {
  status?: number
  body?: string
  requests?: DiscordCapture['requests']
}): { fetch: FetchLike; requests: DiscordCapture['requests'] } {
  const requests = options?.requests ?? []
  return {
    requests,
    async fetch(url, init) {
      const parsed = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
      requests.push({
        url,
        content: typeof parsed.content === 'string' ? parsed.content : null,
        keys: Object.keys(parsed),
      })
      const status = options?.status ?? 200
      const body = options?.body ?? JSON.stringify({ id: `discord-message-${requests.length}` })
      return new Response(body, { status, headers: { 'content-type': 'application/json' } })
    },
  }
}

export function createWebPushFakeFetch(options?: {
  status?: number
  body?: string
  requests?: WebPushCapture['requests']
}): { fetch: FetchLike; requests: WebPushCapture['requests'] } {
  const requests = options?.requests ?? []
  return {
    requests,
    async fetch(url) {
      let host = ''
      try {
        host = new URL(url).host
      } catch {
        host = ''
      }
      requests.push({ host })
      const status = options?.status ?? 201
      const body = options?.body ?? ''
      return new Response(body, { status })
    },
  }
}

export function createSlackFakeFetch(options?: {
  status?: number
  body?: string
  requests?: SlackCapture['requests']
}): { fetch: FetchLike; requests: SlackCapture['requests'] } {
  const requests = options?.requests ?? []
  return {
    requests,
    async fetch(url, init) {
      const parsed = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
      requests.push({
        url,
        text: typeof parsed.text === 'string' ? parsed.text : null,
        keys: Object.keys(parsed),
      })
      const status = options?.status ?? 200
      const body = options?.body ?? 'ok'
      return new Response(body, { status })
    },
  }
}

export function createTelegramFakeFetch(options?: {
  status?: number
  body?: unknown
  requests?: TelegramCapture['requests']
}): { fetch: FetchLike; requests: TelegramCapture['requests'] } {
  const requests = options?.requests ?? []
  return {
    requests,
    async fetch(url, init) {
      const parsed = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
      requests.push({
        url,
        chatId: typeof parsed.chat_id === 'string' || typeof parsed.chat_id === 'number' ? String(parsed.chat_id) : null,
        text: typeof parsed.text === 'string' ? parsed.text : null,
      })
      const status = options?.status ?? 200
      const body = options?.body ?? { ok: true, result: { message_id: 42 } }
      return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      })
    },
  }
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
        sandbox: headers.get('x-sib-sandbox'),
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
  twilio: TwilioCapture
  vonage: VonageCapture
  telegram: TelegramCapture
  slack: SlackCapture
  discord: DiscordCapture
  webPush: WebPushCapture
  ses: SesCapture
  actions: { calls: ActionEvent[] }
  replies: { calls: ReplyEvent[] }
  client: NotivoraClient
  databaseUrl: string
  close(): Promise<void>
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
  onAction?: OnAction
  publicBaseUrl?: string
  onReply?: OnReply
}): Promise<NotivoraTestHelper> {
  const capture = createLogCapture()
  const resend: ResendCapture = { requests: [] }
  const fake = createResendFakeFetch({ requests: resend.requests })
  const brevo: BrevoCapture = { requests: [] }
  const brevoFake = createBrevoFakeFetch({ requests: brevo.requests })
  const smtpFake = createSmtpFakeSocket()
  const twilio: TwilioCapture = { requests: [] }
  const twilioFake = createTwilioFakeFetch({ requests: twilio.requests })
  const vonage: VonageCapture = { requests: [] }
  const vonageFake = createVonageFakeFetch({ requests: vonage.requests })
  const telegram: TelegramCapture = { requests: [] }
  const telegramFake = createTelegramFakeFetch({ requests: telegram.requests })
  const slack: SlackCapture = { requests: [] }
  const slackFake = createSlackFakeFetch({ requests: slack.requests })
  const discord: DiscordCapture = { requests: [] }
  const discordFake = createDiscordFakeFetch({ requests: discord.requests })
  const webPush: WebPushCapture = { requests: [] }
  const webPushFake = createWebPushFakeFetch({ requests: webPush.requests })
  const ses: SesCapture = { requests: [] }
  const sesFake = createSesFakeClient({ requests: ses.requests })
  const vapidFallback = generateVapidKeys()
  const databaseUrl = options?.databaseUrl ?? sqliteMemoryUrl(`test-${randomUUID()}`)
  const features = options?.features ?? 'inbox'
  const selected = resolveFeatureSelection(features)
  const defaultFetch: FetchLike = async (url, init) => {
    if (url.startsWith('https://api.twilio.com/')) return twilioFake.fetch(url, init)
    if (url.startsWith('https://rest.nexmo.com/')) return vonageFake.fetch(url, init)
    if (url.startsWith('https://api.telegram.org/')) return telegramFake.fetch(url, init)
    if (url.startsWith('https://hooks.slack.com/')) return slackFake.fetch(url, init)
    if (/^https:\/\/(?:(?:canary|ptb)\.)?discord(?:app)?\.com\/api\/webhooks\//.test(url)) {
      return discordFake.fetch(url, init)
    }
    const encoding = new Headers(init?.headers).get('content-encoding')
    if (encoding === 'aes128gcm') return webPushFake.fetch(url, init)
    if (selected.includes('brevo')) return brevoFake.fetch(url, init)
    return fake.fetch(url, init)
  }
  const fetchImpl = options?.fetch ?? defaultFetch
  const resendFallback = {
    apiKey: 're_test_helper',
    from: 'noreply@notivora.test',
    webhookSecret: TEST_RESEND_WEBHOOK_SECRET,
    replyDomain: 'reply.notivora.test',
  }
  const smtpFallback = {
    url: 'smtp://helper:helper-secret@127.0.0.1:587',
    from: 'noreply@notivora.test',
  }
  const brevoFallback = {
    apiKey: 'brevo_test_helper',
    from: 'noreply@notivora.test',
  }
  const sesFallback = {
    region: 'eu-west-1',
    accessKeyId: 'ses_test_helper_key',
    secretAccessKey: 'ses_test_helper_secret',
    from: 'noreply@notivora.test',
    replyDomain: 'reply.notivora.test',
  }
  const twilioFallback = {
    accountSid: 'ACtesthelper',
    authToken: 'twilio_test_helper_token',
    from: '+15555550100',
  }
  const whatsappFallback = {
    accountSid: 'ACtesthelper',
    authToken: 'twilio_test_helper_token',
    from: 'whatsapp:+15555550100',
  }
  const vonageFallback = {
    apiKey: 'vonage_test_helper_key',
    apiSecret: 'vonage_test_helper_secret',
    from: 'NotiVora',
  }
  const telegramFallback = {
    botToken: 'telegram_test_helper_token',
    webhookSecret: 'telegram_test_helper_webhook',
    botUsername: 'notivora_test_bot',
  }
  const transport =
    options?.transport ??
    ({
      async send(message) {
        capture.messages.push(message)
        return createDeliveryTransport({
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
          sesClient: sesFake.client,
          sesFallback,
          sesIncludeEnv: false,
          twilioFallback,
          twilioIncludeEnv: false,
          whatsappFallback,
          whatsappIncludeEnv: false,
          now: options?.clock ? () => options.clock!.now().toISOString() : undefined,
          vonageFallback,
          vonageIncludeEnv: false,
          telegramFallback,
          telegramIncludeEnv: false,
          vapidFallback,
          vapidIncludeEnv: false,
        }).send(message)
      },
    } satisfies TransportAdapter)
  const actionCalls: ActionEvent[] = []
  const replyCalls: ReplyEvent[] = []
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
    sesClient: sesFake.client,
    sesFallback,
    sesIncludeEnv: false,
    snsVerifier: () => true,
    twilioFallback,
    twilioIncludeEnv: false,
    whatsappFallback,
    whatsappIncludeEnv: false,
    vonageFallback,
    vonageIncludeEnv: false,
    slackSigningSecret: 'slack_test_helper_signing_secret',
    slackIncludeEnv: false,
    discordPublicKey: DISCORD_TEST_PUBLIC_KEY,
    discordIncludeEnv: false,
    telegramFallback,
    telegramIncludeEnv: false,
    vapidFallback,
    vapidIncludeEnv: false,
    actionSecret: 'test-action-secret',
    actionIncludeEnv: false,
    publicBaseUrl: options?.publicBaseUrl ?? 'http://notivora.local',
    onAction: async (event) => {
      actionCalls.push(event)
      await options?.onAction?.(event)
    },
    clock: options?.clock,
    onReply: async (event) => {
      replyCalls.push(event)
      await options?.onReply?.(event)
    },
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
      const roleHeader = headerValue(request, 'x-role')
      const role = roleHeader === 'owner' || roleHeader === 'member' ? roleHeader : undefined
      if (tenantId && role) return { subjectId, tenantId, role }
      if (tenantId) return { subjectId, tenantId }
      if (role) return { subjectId, role }
      return { subjectId }
    },
  })
  return {
    notifications,
    handler,
    capture,
    resend,
    smtp: smtpFake.capture,
    brevo,
    twilio,
    vonage,
    telegram,
    slack,
    discord,
    webPush,
    ses,
    actions: { calls: actionCalls },
    client: notifications,
    replies: { calls: replyCalls },
    databaseUrl,
    close: () => notifications.close(),
  }
}
