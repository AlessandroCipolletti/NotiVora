import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createNotivoraHandler } from '../../dist/http/index.js'
import { createNotivora } from '../../dist/server/index.js'
import { openDriver, sqliteMemoryUrl } from '../../dist/storage/driver.js'
import { createNotivoraForTests } from '../../dist/testing/index.js'
import type { ScenarioRunResult } from '../catalog.js'
import { ScenarioError } from '../errors.js'
import {
  assertResendInboundDestination,
  assertResendLivePublicBaseUrl,
  envValue,
  resendInboundRecipient,
} from '../safety.js'

const RESEND_EMAILS_URL = 'https://api.resend.com/emails'
const RESEND_RECEIVING_URL = 'https://api.resend.com/emails/receiving'
const WEBHOOK_PATH = '/notivora/webhooks/resend'
const PROBE_PATH = '/notivora/live-suite-probe'
const LISTEN_PORT = 8787
const POLL_INTERVAL_MS = 1_000
const POLL_TIMEOUT_MS = 90_000
const LIVE_BODY_PREFIX = 'NotiVora live suite Resend inbound check.'
const FAKE_REPLY_DOMAIN = 'reply.example.com'

export function resendInboundLiveBody(runId: string): string {
  return `${LIVE_BODY_PREFIX} ${runId}`
}

export function assertResendInboundEmailPost(
  url: string,
  init: RequestInit | undefined,
  destination: string,
  replyDomain: string,
): void {
  assertResendInboundDestination(destination, replyDomain)
  if (url !== RESEND_EMAILS_URL) {
    throw new Error('refusing a Resend request that is not the emails API')
  }
  if ((init?.method ?? 'GET').toUpperCase() !== 'POST') {
    throw new Error('refusing a Resend request that is not an emails POST')
  }
  const contentType = new Headers(init?.headers).get('content-type') ?? ''
  if (!contentType.toLowerCase().includes('application/json')) {
    throw new Error('Resend send did not post application/json')
  }
  if (typeof init?.body !== 'string' || init.body.trim() === '') {
    throw new Error('Resend send did not post JSON')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(init.body) as unknown
  } catch {
    throw new Error('Resend send did not post JSON')
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Resend send did not post JSON')
  }
  const to = typeof (parsed as { to?: unknown }).to === 'string' ? (parsed as { to: string }).to : ''
  if (to !== destination) {
    throw new Error('refusing a destination that is not on the scenario allowlist')
  }
}

export function assertResendInboundReceivingGet(url: string, init: RequestInit | undefined): void {
  if (!url.startsWith(`${RESEND_RECEIVING_URL}/`)) {
    throw new Error('refusing a Resend request that is not a receiving retrieve')
  }
  if ((init?.method ?? 'GET').toUpperCase() !== 'GET') {
    throw new Error('refusing a Resend receiving request that is not a GET')
  }
}

export async function runResendInboundFakeSend(runId = 'offline'): Promise<{ providerMessageId: string }> {
  const destination = resendInboundRecipient(FAKE_REPLY_DOMAIN, runId)
  assertResendInboundDestination(destination, FAKE_REPLY_DOMAIN)
  const databaseUrl = sqliteMemoryUrl(`fake-resend-inbound-${runId}`)
  const helper = await createNotivoraForTests({ features: 'resend', databaseUrl })
  await helper.notifications.migrate()
  const sent = await helper.notifications.send({
    idempotencyKey: `provider-live-resend-inbound-fake-${runId}`,
    to: { subjectId: 'provider-live', email: destination },
    category: 'transactional',
    channels: ['email'],
    inline: { title: 'NotiVora live suite', body: resendInboundLiveBody(runId) },
  })
  if (sent.deliveries[0]?.status !== 'sent') {
    throw new Error('fake Resend inbound trigger send was not accepted')
  }
  const posted = helper.resend.requests.find((request) => request.url === RESEND_EMAILS_URL)
  if (posted?.body.to !== destination) {
    throw new Error('fake Resend send did not post the allowlisted destination')
  }
  return assertStoredTrigger(databaseUrl, sent.notificationId, destination)
}

export async function runResendInboundSigned(env: NodeJS.ProcessEnv = process.env): Promise<ScenarioRunResult> {
  const runId = randomUUID().replace(/-/g, '')
  const replyDomain = envValue(env, 'NOTIVORA_REPLY_DOMAIN')
  const publicBase = envValue(env, 'NOTIVORA_PROVIDER_LIVE_PUBLIC_BASE_URL').replace(/\/$/, '')
  const destination = resendInboundRecipient(replyDomain, runId)
  assertResendLivePublicBaseUrl(publicBase)
  assertResendInboundDestination(destination, replyDomain)

  try {
    await runResendInboundFakeSend(runId)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'fake send failed'
    throw new ScenarioError(`fake/live parity: fake failed — ${message}`, {
      parity: { fake: 'failed', live: 'failed' },
    })
  }

  const databaseUrl = sqliteMemoryUrl(`live-resend-inbound-${runId}`)
  const secrets = [
    envValue(env, 'NOTIVORA_RESEND_API_KEY'),
    envValue(env, 'NOTIVORA_RESEND_WEBHOOK_SECRET'),
  ]
  let requestIds: string[] = []
  const webhook = { accepted: false, rejected: false }
  try {
    const notifications = await createNotivora({
      databaseUrl,
      features: ['resend', 'replies'],
      publicBaseUrl: publicBase,
      fetch: observingFetch(destination, replyDomain, publicBase),
    })
    await notifications.migrate()
    const doctor = await notifications.doctor()
    assertOmitsResendSecret(JSON.stringify(doctor), secrets, 'doctor JSON')
    const doctorReport = doctor as { ok?: unknown; resendConfigured?: unknown; replyDomain?: unknown }
    if (doctorReport.ok !== true || doctorReport.resendConfigured !== true || doctorReport.replyDomain !== replyDomain) {
      throw new Error('Resend doctor is not ready for the inbound live check')
    }

    const handler = createNotivoraHandler({
      notifications,
      authenticate: async () => null,
    })
    const server = await listenForWebhook(handler, webhook, runId)
    try {
      await assertPublicUrlReachesSuite(publicBase, runId)
      const sent = await notifications.send({
        idempotencyKey: `provider-live-resend-inbound-${runId}`,
        to: { subjectId: 'provider-live', email: destination },
        category: 'transactional',
        channels: ['email'],
        inline: { title: 'NotiVora live suite', body: resendInboundLiveBody(runId) },
      })
      assertOmitsResendSecret(JSON.stringify(sent), secrets, 'send JSON')
      if (sent.deliveries[0]?.status !== 'sent') {
        throw new Error('Resend did not accept the inbound trigger send')
      }
      const stored = await assertStoredTrigger(databaseUrl, sent.notificationId, destination)
      requestIds = [stored.providerMessageId]
      const inbound = await waitForInbound(databaseUrl, webhook)
      requestIds = inbound.eventId ? [inbound.eventId] : requestIds
      return {
        requestIds,
        parity: { fake: 'passed', live: 'passed' },
      }
    } finally {
      await server.close()
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'inbound live check failed'
    throw new ScenarioError(`fake/live parity: fake passed, live failed — ${message}`, {
      requestIds,
      parity: { fake: 'passed', live: 'failed' },
    })
  }
}

function observingFetch(
  destination: string,
  replyDomain: string,
  publicBase: string,
): (url: string, init?: RequestInit) => Promise<Response> {
  const publicHost = new URL(publicBase).host
  return async (url, init) => {
    const parsed = new URL(url)
    if (parsed.host === 'api.resend.com') {
      if (url === RESEND_EMAILS_URL) assertResendInboundEmailPost(url, init, destination, replyDomain)
      else assertResendInboundReceivingGet(url, init)
      return fetch(url, { ...init, redirect: 'error' })
    }
    if (parsed.host === publicHost) {
      return fetch(url, { ...init, redirect: 'error' })
    }
    throw new Error('refusing a Resend inbound request that is not on the scenario allowlist')
  }
}

async function listenForWebhook(
  handler: (request: Request) => Promise<Response>,
  webhook: { accepted: boolean; rejected: boolean },
  runId: string,
): Promise<{ close: () => Promise<void> }> {
  const server = createServer((request, response) => {
    void writeHandlerResponse(handler, request, response, webhook, runId)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', (error: NodeJS.ErrnoException) => {
      reject(
        new Error(
          error.code === 'EADDRINUSE'
            ? 'port 8787 is already in use'
            : 'the inbound live suite could not listen for the webhook',
        ),
      )
    })
    server.listen(LISTEN_PORT, '127.0.0.1', () => resolve())
  })
  return {
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
      }),
  }
}

async function writeHandlerResponse(
  handler: (request: Request) => Promise<Response>,
  request: IncomingMessage,
  response: ServerResponse,
  webhook: { accepted: boolean; rejected: boolean },
  runId: string,
): Promise<void> {
  try {
    const host = request.headers.host ?? `127.0.0.1:${LISTEN_PORT}`
    const url = `http://${host}${request.url ?? '/'}`
    const chunks: Buffer[] = []
    for await (const chunk of request) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    }
    const rawBody = Buffer.concat(chunks)
    const headers = new Headers()
    for (const [key, value] of Object.entries(request.headers)) {
      if (typeof value === 'string') headers.set(key, value)
      else if (Array.isArray(value)) headers.set(key, value.join(', '))
    }
    const method = request.method ?? 'GET'
    const pathname = new URL(url).pathname
    const handled =
      method === 'GET' && pathname === PROBE_PATH
        ? new Response(JSON.stringify({ ok: true, runId }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        : await handler(
            new Request(url, {
              method,
              headers,
              body: method === 'GET' || method === 'HEAD' ? undefined : rawBody,
            }),
          )
    if (method === 'POST' && pathname === WEBHOOK_PATH) {
      if (handled.status === 401) webhook.rejected = true
      if (handled.status === 200 && isSignedReceivedWebhook(headers, rawBody.toString('utf8'))) {
        webhook.accepted = true
      }
    }
    response.statusCode = handled.status
    handled.headers.forEach((value, key) => {
      response.setHeader(key, value)
    })
    response.end(Buffer.from(await handled.arrayBuffer()))
  } catch {
    response.statusCode = 500
    response.end()
  }
}

function isSignedReceivedWebhook(headers: Headers, rawBody: string): boolean {
  if (!headers.get('svix-id')?.trim() || !headers.get('svix-timestamp')?.trim() || !headers.get('svix-signature')?.trim()) {
    return false
  }
  try {
    const payload = JSON.parse(rawBody) as { type?: unknown }
    return payload.type === 'email.received'
  } catch {
    return false
  }
}

async function assertPublicUrlReachesSuite(publicBase: string, runId: string): Promise<void> {
  let response: Response
  try {
    response = await fetch(`${publicBase}${PROBE_PATH}`, { method: 'GET', redirect: 'error' })
  } catch {
    throw new Error('the public webhook URL did not reach this suite process')
  }
  if (!response.ok) {
    throw new Error('the public webhook URL did not reach this suite process')
  }
  try {
    const body = (await response.json()) as { ok?: unknown; runId?: unknown }
    if (body.ok !== true || body.runId !== runId) {
      throw new Error('the public webhook URL did not reach this suite process')
    }
  } catch (error) {
    if (error instanceof Error && error.message === 'the public webhook URL did not reach this suite process') {
      throw error
    }
    throw new Error('the public webhook URL did not reach this suite process')
  }
}

async function assertStoredTrigger(
  databaseUrl: string,
  notificationId: string,
  destination: string,
): Promise<{ providerMessageId: string }> {
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ provider_message_id: string | null; status: string; address: string | null }>(
      'SELECT provider_message_id, status, address FROM notivora_deliveries WHERE notification_id = ?',
      [notificationId],
    )
    if (row?.address !== destination) {
      throw new Error('stored Resend destination is not on the scenario allowlist')
    }
    if (row?.status !== 'sent' || !row.provider_message_id) {
      throw new Error('stored provider_message_id is missing')
    }
    return { providerMessageId: row.provider_message_id }
  } finally {
    await driver.close()
  }
}

async function waitForInbound(
  databaseUrl: string,
  webhook: { accepted: boolean; rejected: boolean },
): Promise<{ eventId: string }> {
  const deadline = Date.now() + POLL_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (webhook.rejected) {
      throw new Error('Resend inbound webhook signature was rejected')
    }
    const driver = await openDriver(databaseUrl)
    try {
      const row = await driver.get<{
        provider_event_id: string | null
        channel: string
        provider: string
        correlation: string | null
      }>(
        `SELECT provider_event_id, channel, provider, correlation FROM notivora_inbound_messages
         WHERE provider = 'resend' AND channel = 'email'
         ORDER BY created_at DESC`,
      )
      if (row?.provider_event_id && row.correlation && webhook.accepted) {
        return { eventId: row.provider_event_id }
      }
    } finally {
      await driver.close()
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS))
  }
  throw new Error('Resend inbound webhook did not arrive')
}

function assertOmitsResendSecret(payload: string, secrets: readonly string[], surface: string): void {
  if (secrets.some((secret) => secret && payload.includes(secret))) {
    throw new Error(`${surface} included a Resend secret`)
  }
}
