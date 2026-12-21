import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { SesSendClient, SesSendEmailInput } from '../../dist/channels/ses.js'
import { isAllowedSnsCertUrl } from '../../dist/channels/sns-signature.js'
import { createNotivoraHandler } from '../../dist/http/index.js'
import { createNotivora } from '../../dist/server/index.js'
import { openDriver, sqliteMemoryUrl } from '../../dist/storage/driver.js'
import type { ScenarioRunResult } from '../catalog.js'
import { ScenarioError } from '../errors.js'
import { assertAllowlistedDestination, assertLivePublicBaseUrl, assertSesLiveDestination, envValue } from '../safety.js'
import { runSesFakeSend, sesSimulatorAllowlist, sesSimulatorRecipient } from './ses.js'

const WEBHOOK_PATH = '/notivora/webhooks/ses'
const PROBE_PATH = '/notivora/live-suite-probe'
const LISTEN_PORT = 8787
const POLL_INTERVAL_MS = 1_000
const POLL_TIMEOUT_MS = 180_000
const LIVE_BODY = 'NotiVora live suite SES SNS check.'

interface SesSdkModule {
  SESv2Client: new (config: {
    region: string
    credentials: { accessKeyId: string; secretAccessKey: string }
  }) => {
    send(command: unknown): Promise<{ MessageId?: string }>
  }
  SendEmailCommand: new (input: SesSendEmailInput) => unknown
}

export function sesSnsRecipient(): string {
  return sesSimulatorRecipient('bounce')
}

export function sesSnsAllowlist(): readonly string[] {
  return sesSimulatorAllowlist('bounce')
}

export function assertSesSnsCertUrl(value: string): void {
  if (!isAllowedSnsCertUrl(value)) {
    throw new Error('refusing an SNS certificate URL that is not on sns.<region>.amazonaws.com')
  }
}

export async function runSesSnsSigned(env: NodeJS.ProcessEnv = process.env): Promise<ScenarioRunResult> {
  const runId = randomUUID().replace(/-/g, '')
  const publicBase = envValue(env, 'NOTIVORA_PROVIDER_LIVE_PUBLIC_BASE_URL').replace(/\/$/, '')
  const destination = sesSnsRecipient()
  assertLivePublicBaseUrl(publicBase)
  assertSesLiveDestination(destination, 'bounce')
  assertAllowlistedDestination(destination, sesSnsAllowlist())

  try {
    await runSesFakeSend('bounce', runId)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'fake send failed'
    throw new ScenarioError(`fake/live parity: fake failed — ${message}`, {
      parity: { fake: 'failed', live: 'failed' },
    })
  }

  const databaseUrl = sqliteMemoryUrl(`live-ses-sns-${runId}`)
  const secrets = [
    envValue(env, 'NOTIVORA_SES_ACCESS_KEY_ID'),
    envValue(env, 'NOTIVORA_SES_SECRET_ACCESS_KEY'),
  ]
  let requestIds: string[] = []
  const webhook: {
    accepted: boolean
    rejected: boolean
    notices: Array<{ eventId: string; mailMessageId: string }>
  } = { accepted: false, rejected: false, notices: [] }
  try {
    const notifications = await createNotivora({
      databaseUrl,
      features: 'ses',
      publicBaseUrl: publicBase,
      sesClient: await liveAllowlistedSesClient(env),
      fetch: observingFetch(publicBase),
    })
    await notifications.migrate()
    const doctor = await notifications.doctor()
    assertOmitsSesSecret(JSON.stringify(doctor), secrets, 'doctor JSON')
    const doctorReport = doctor as { ok?: unknown; sesConfigured?: unknown; sesPeerInstalled?: unknown }
    if (doctorReport.ok !== true || doctorReport.sesConfigured !== true || doctorReport.sesPeerInstalled !== true) {
      throw new Error('SES doctor is not ready for the SNS live check')
    }

    const handler = createNotivoraHandler({
      notifications,
      authenticate: async () => null,
    })
    const server = await listenForWebhook(handler, webhook, runId)
    try {
      await assertPublicUrlReachesSuite(publicBase, runId)
      const sent = await notifications.send({
        idempotencyKey: `provider-live-ses-sns-${runId}`,
        to: { subjectId: 'provider-live', email: destination },
        category: 'transactional',
        channels: ['email'],
        inline: { title: 'NotiVora live suite', body: LIVE_BODY },
      })
      assertOmitsSesSecret(JSON.stringify(sent), secrets, 'send JSON')
      if (sent.deliveries[0]?.status !== 'sent') {
        throw new Error('SES did not accept the SNS trigger send')
      }
      const stored = await assertStoredTrigger(databaseUrl, sent.notificationId, destination)
      requestIds = [stored.providerMessageId]
      const sns = await waitForBounce(databaseUrl, webhook, stored.providerMessageId, destination)
      requestIds = sns.eventId ? [sns.eventId] : requestIds
      return {
        requestIds,
        parity: { fake: 'passed', live: 'passed' },
      }
    } finally {
      await server.close()
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'SNS live check failed'
    throw new ScenarioError(`fake/live parity: fake passed, live failed — ${message}`, {
      requestIds,
      parity: { fake: 'passed', live: 'failed' },
    })
  }
}

async function liveAllowlistedSesClient(env: NodeJS.ProcessEnv): Promise<SesSendClient> {
  const specifier = '@aws-sdk/client-sesv2'
  const sdk = (await import(specifier)) as SesSdkModule
  const client = new sdk.SESv2Client({
    region: envValue(env, 'NOTIVORA_SES_REGION'),
    credentials: {
      accessKeyId: envValue(env, 'NOTIVORA_SES_ACCESS_KEY_ID'),
      secretAccessKey: envValue(env, 'NOTIVORA_SES_SECRET_ACCESS_KEY'),
    },
  })
  return {
    async send(input) {
      const to = input.Destination.ToAddresses
      if (to.length !== 1) {
        throw new Error('refusing a destination that is not on the scenario allowlist')
      }
      const destination = to[0] ?? ''
      assertSesLiveDestination(destination, 'bounce')
      assertAllowlistedDestination(destination, sesSnsAllowlist())
      return client.send(new sdk.SendEmailCommand(input))
    },
  }
}

function observingFetch(publicBase: string): (url: string, init?: RequestInit) => Promise<Response> {
  const publicHost = new URL(publicBase).host
  return async (url, init) => {
    const parsed = new URL(url)
    if (/^sns\.[a-z0-9-]+\.amazonaws\.com$/i.test(parsed.hostname)) {
      assertSesSnsCertUrl(url)
      if ((init?.method ?? 'GET').toUpperCase() !== 'GET') {
        throw new Error('refusing an SNS request that is not a certificate or confirmation GET')
      }
      return fetch(url, { ...init, redirect: 'error' })
    }
    if (parsed.host === publicHost) {
      return fetch(url, { ...init, redirect: 'error' })
    }
    throw new Error('refusing an SES SNS request that is not on the scenario allowlist')
  }
}

async function listenForWebhook(
  handler: (request: Request) => Promise<Response>,
  webhook: {
    accepted: boolean
    rejected: boolean
    notices: Array<{ eventId: string; mailMessageId: string }>
  },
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
            : 'the SNS live suite could not listen for the webhook',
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
  webhook: {
    accepted: boolean
    rejected: boolean
    notices: Array<{ eventId: string; mailMessageId: string }>
  },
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
      const body = rawBody.toString('utf8')
      if (handled.status === 401 && isSnsNotification(body)) webhook.rejected = true
      const notice = handled.status === 200 ? signedBounceNotice(body) : null
      if (notice) {
        webhook.accepted = true
        webhook.notices.push(notice)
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

export function isSignedBounceNotification(rawBody: string): boolean {
  return signedBounceNotice(rawBody) !== null
}

export function signedBounceNotice(rawBody: string): { eventId: string; mailMessageId: string } | null {
  try {
    const envelope = JSON.parse(rawBody) as {
      Type?: unknown
      MessageId?: unknown
      Signature?: unknown
      SignatureVersion?: unknown
      SigningCertURL?: unknown
      Message?: unknown
    }
    if (envelope.Type !== 'Notification') return null
    if (typeof envelope.MessageId !== 'string' || envelope.MessageId.trim() === '') return null
    if (typeof envelope.Signature !== 'string' || envelope.Signature.trim() === '') return null
    if (envelope.SignatureVersion !== '1' && envelope.SignatureVersion !== '2') return null
    if (typeof envelope.SigningCertURL !== 'string') return null
    assertSesSnsCertUrl(envelope.SigningCertURL)
    const inner = typeof envelope.Message === 'string' ? (JSON.parse(envelope.Message) as unknown) : envelope.Message
    if (inner === null || typeof inner !== 'object' || Array.isArray(inner)) return null
    const record = inner as {
      notificationType?: unknown
      eventType?: unknown
      mail?: { messageId?: unknown }
    }
    const type =
      typeof record.notificationType === 'string'
        ? record.notificationType
        : typeof record.eventType === 'string'
          ? record.eventType
          : ''
    if (type !== 'Bounce' && type !== 'Complaint') return null
    const mailMessageId = typeof record.mail?.messageId === 'string' ? record.mail.messageId.trim() : ''
    if (!mailMessageId) return null
    return { eventId: envelope.MessageId.trim(), mailMessageId }
  } catch {
    return null
  }
}

function isSnsNotification(rawBody: string): boolean {
  try {
    const envelope = JSON.parse(rawBody) as { Type?: unknown }
    return envelope.Type === 'Notification'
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
      throw new Error('stored SES destination is not on the scenario allowlist')
    }
    if (row?.status !== 'sent' || !row.provider_message_id) {
      throw new Error('stored provider_message_id is missing')
    }
    return { providerMessageId: row.provider_message_id }
  } finally {
    await driver.close()
  }
}

async function waitForBounce(
  databaseUrl: string,
  webhook: {
    accepted: boolean
    rejected: boolean
    notices: Array<{ eventId: string; mailMessageId: string }>
  },
  providerMessageId: string,
  destination: string,
): Promise<{ eventId: string }> {
  const deadline = Date.now() + POLL_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (webhook.rejected) {
      throw new Error('SES SNS signature was rejected')
    }
    const notice = webhook.notices.find((item) => item.mailMessageId === providerMessageId)
    const driver = await openDriver(databaseUrl)
    try {
      const delivery = await driver.get<{ status: string }>(
        `SELECT status FROM notivora_deliveries WHERE provider_message_id = ? AND channel = 'email'`,
        [providerMessageId],
      )
      const suppression = await driver.get<{ reason: string }>(
        `SELECT reason FROM notivora_suppressions WHERE kind = 'email' AND lower(address) = ?`,
        [destination],
      )
      const event = notice
        ? await driver.get<{ event_id: string }>(
            `SELECT event_id FROM notivora_provider_events WHERE provider = 'ses' AND event_id = ?`,
            [notice.eventId],
          )
        : undefined
      if (delivery?.status === 'bounced' && suppression?.reason === 'bounce' && event?.event_id && notice) {
        return { eventId: event.event_id }
      }
    } finally {
      await driver.close()
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS))
  }
  throw new Error('SES SNS bounce notification did not arrive')
}

function assertOmitsSesSecret(payload: string, secrets: readonly string[], surface: string): void {
  if (secrets.some((secret) => secret && payload.includes(secret))) {
    throw new Error(`${surface} included an SES secret`)
  }
}
