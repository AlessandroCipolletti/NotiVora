import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto'
import { createNotivora } from '../../dist/server/index.js'
import { openDriver, sqliteMemoryUrl } from '../../dist/storage/driver.js'
import { createNotivoraForTests, createWebPushFakeFetch } from '../../dist/testing/index.js'
import type { ScenarioRunResult } from '../catalog.js'
import { ScenarioError, ScenarioSkip } from '../errors.js'
import {
  assertWebPushLiveEndpoint,
  envValue,
  parseWebPushLiveSubscription,
  type WebPushLiveSubscription,
} from '../safety.js'

const LIVE_TITLE = 'NotiVora live suite'
const LIVE_BODY_PREFIX = 'NotiVora live suite Web Push check.'
export const FAKE_WEB_PUSH_ENDPOINT = 'https://fcm.googleapis.com/fcm/send/notivora-live-fake'

export function webPushLiveBody(runId: string): string {
  return `${LIVE_BODY_PREFIX} ${runId}`
}

export function createFakeWebPushSubscription(): WebPushLiveSubscription {
  const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const publicJwk = pair.publicKey.export({ format: 'jwk' })
  const publicKey = Buffer.concat([
    Buffer.from([0x04]),
    Buffer.from(publicJwk.x ?? '', 'base64url'),
    Buffer.from(publicJwk.y ?? '', 'base64url'),
  ])
  return {
    endpoint: FAKE_WEB_PUSH_ENDPOINT,
    keys: {
      p256dh: publicKey.toString('base64url'),
      auth: randomBytes(16).toString('base64url'),
    },
  }
}

export function assertWebPushPost(
  url: string,
  init: RequestInit | undefined,
  endpoint: string,
): void {
  assertWebPushLiveEndpoint(endpoint)
  if (url !== endpoint) {
    throw new Error('refusing a destination that is not on the scenario allowlist')
  }
  if ((init?.method ?? 'GET').toUpperCase() !== 'POST') {
    throw new Error('refusing a Web Push request that is not a subscription POST')
  }
  const headers = new Headers(init?.headers)
  if ((headers.get('content-encoding') ?? '').toLowerCase() !== 'aes128gcm') {
    throw new Error('Web Push POST did not use aes128gcm')
  }
  const authorization = headers.get('authorization') ?? ''
  if (!authorization.toLowerCase().startsWith('vapid ') || !authorization.includes(' k=')) {
    throw new Error('Web Push POST did not use VAPID authorization')
  }
  if ((headers.get('content-type') ?? '').toLowerCase() !== 'application/octet-stream') {
    throw new Error('Web Push POST did not use application/octet-stream')
  }
  if ((headers.get('ttl') ?? '') !== '86400') {
    throw new Error('Web Push POST did not set TTL')
  }
  if (!webPushBodyBytes(init?.body)) {
    throw new Error('Web Push POST did not send an encrypted body')
  }
}

function webPushBodyBytes(body: RequestInit['body']): number {
  if (body == null || body === '') return 0
  if (typeof body === 'string') return body.length
  if (body instanceof ArrayBuffer) return body.byteLength
  if (ArrayBuffer.isView(body)) return body.byteLength
  return 1
}

export function webPushAccepted(status: number): boolean {
  return status >= 200 && status < 300
}

export function webPushExpired(status: number): boolean {
  return status === 404 || status === 410
}

export async function runWebPushFakeSend(runId = 'offline'): Promise<void> {
  const subscription = createFakeWebPushSubscription()
  assertWebPushLiveEndpoint(subscription.endpoint)
  const databaseUrl = sqliteMemoryUrl(`fake-web-push-${runId}`)
  const fake = createWebPushFakeFetch()
  const observed = observingFetch(subscription.endpoint, fake.fetch)
  const helper = await createNotivoraForTests({
    features: 'web-push',
    databaseUrl,
    fetch: observed.fetch,
  })
  await sendAndAssert({
    subscription,
    runId,
    databaseUrl,
    accepted: observed.accepted,
    expired: observed.expired,
    secrets: [subscription.endpoint, subscription.keys.p256dh, subscription.keys.auth],
    create: async () => helper.notifications,
  })
  if (fake.requests[0]?.host !== 'fcm.googleapis.com') {
    throw new Error('fake Web Push send did not use the allowlisted push host')
  }
}

export async function runWebPushStoredSubscription(env: NodeJS.ProcessEnv = process.env): Promise<ScenarioRunResult> {
  const runId = randomUUID().replace(/-/g, '')
  const subscription = parseWebPushLiveSubscription(envValue(env, 'NOTIVORA_PROVIDER_LIVE_WEB_PUSH_SUBSCRIPTION'))
  if (!subscription) {
    throw new Error('NOTIVORA_PROVIDER_LIVE_WEB_PUSH_SUBSCRIPTION is present but invalid')
  }
  assertWebPushLiveEndpoint(subscription.endpoint)

  try {
    await runWebPushFakeSend(runId)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'fake send failed'
    throw new ScenarioError(`fake/live parity: fake failed — ${message}`, {
      parity: { fake: 'failed', live: 'failed' },
    })
  }

  try {
    const observed = observingFetch(subscription.endpoint, (url, init) => fetch(url, { ...init, redirect: 'error' }))
    await sendAndAssert({
      subscription,
      runId,
      databaseUrl: sqliteMemoryUrl(`live-web-push-${runId}`),
      accepted: observed.accepted,
      expired: observed.expired,
      secrets: [
        envValue(env, 'NOTIVORA_VAPID_PRIVATE_KEY'),
        subscription.endpoint,
        subscription.keys.p256dh,
        subscription.keys.auth,
        envValue(env, 'NOTIVORA_PROVIDER_LIVE_WEB_PUSH_SUBSCRIPTION'),
      ],
      create: async (databaseUrl) =>
        createNotivora({
          databaseUrl,
          features: 'web-push',
          fetch: observed.fetch,
        }),
    })
    return {
      requestIds: [],
      parity: { fake: 'passed', live: 'passed' },
    }
  } catch (error) {
    if (error instanceof ScenarioSkip) throw error
    const message = error instanceof Error ? error.message : 'live send failed'
    throw new ScenarioError(`fake/live parity: fake passed, live failed — ${message}`, {
      requestIds: [],
      parity: { fake: 'passed', live: 'failed' },
    })
  }
}

function observingFetch(
  endpoint: string,
  inner: (url: string, init?: RequestInit) => Promise<Response>,
) {
  let accepted = false
  let expired = false
  return {
    accepted: () => accepted,
    expired: () => expired,
    fetch: async (url: string, init?: RequestInit): Promise<Response> => {
      assertWebPushPost(url, init, endpoint)
      const response = await inner(url, init)
      accepted = webPushAccepted(response.status)
      expired = webPushExpired(response.status)
      return response
    },
  }
}

async function sendAndAssert(options: {
  subscription: WebPushLiveSubscription
  runId: string
  databaseUrl: string
  accepted: () => boolean
  expired: () => boolean
  secrets: readonly string[]
  create: (databaseUrl: string) => Promise<{
    migrate(): Promise<unknown>
    doctor(): Promise<unknown>
    endpoints: {
      list(input: { subjectId: string; role: 'owner' }): Promise<unknown>
    }
    pushSubscriptions: {
      put(input: {
        subjectId: string
        subscription: WebPushLiveSubscription
      }): Promise<unknown>
    }
    send(input: {
      idempotencyKey: string
      to: { subjectId: string }
      category: 'transactional'
      channels: ['web_push']
      inline: { title: string; body: string }
    }): Promise<{ notificationId: string; deliveries: Array<{ channel: string; status: string }> }>
  }>
}): Promise<void> {
  const notifications = await options.create(options.databaseUrl)
  await notifications.migrate()
  const stored = await notifications.pushSubscriptions.put({
    subjectId: 'provider-live',
    subscription: options.subscription,
  })
  assertOmitsWebPushSecret(JSON.stringify(stored), options.secrets, 'put JSON')
  const listed = await notifications.endpoints.list({ subjectId: 'provider-live', role: 'owner' })
  assertOmitsWebPushSecret(JSON.stringify(listed), options.secrets, 'list JSON')
  const doctor = await notifications.doctor()
  const doctorJson = JSON.stringify(doctor)
  assertOmitsWebPushSecret(doctorJson, options.secrets, 'doctor JSON')
  const doctorReport = doctor as { ok?: unknown; vapidConfigured?: unknown }
  if (doctorReport.ok !== true || doctorReport.vapidConfigured !== true) {
    throw new Error('Web Push doctor is not ready for the live send')
  }
  const sent = await notifications.send({
    idempotencyKey: `provider-live-web-push-${options.runId}`,
    to: { subjectId: 'provider-live' },
    category: 'transactional',
    channels: ['web_push'],
    inline: { title: LIVE_TITLE, body: webPushLiveBody(options.runId) },
  })
  assertOmitsWebPushSecret(JSON.stringify(sent), options.secrets, 'send JSON')
  if (options.expired()) {
    throw new ScenarioSkip('subscription expired')
  }
  const webPushDelivery = sent.deliveries.find((delivery) => delivery.channel === 'web_push')
  const driver = await openDriver(options.databaseUrl)
  try {
    const endpoint = await driver.get<{ address: string }>(
      `SELECT address FROM notivora_endpoints
       WHERE scope = 'subject' AND subject_id = ? AND channel = 'web_push' AND revoked_at IS NULL
       ORDER BY id DESC`,
      ['provider-live'],
    )
    if (endpoint?.address !== options.subscription.endpoint) {
      throw new Error('stored Web Push destination is not on the scenario allowlist')
    }
    const row = await driver.get<{
      status: string
      last_error_code: string | null
    }>(
      'SELECT status, last_error_code FROM notivora_deliveries WHERE notification_id = ? AND channel = ?',
      [sent.notificationId, 'web_push'],
    )
    if (!row) {
      throw new Error('Web Push did not accept the send')
    }
    if (webPushDelivery?.status !== 'sent' || row.status !== 'sent') {
      const code = row.last_error_code?.trim() ?? ''
      const safeCode = code && !options.secrets.some((secret) => secret && code.includes(secret)) ? code : ''
      throw new Error(safeCode ? `Web Push did not accept the send (${safeCode})` : 'Web Push did not accept the send')
    }
    if (!options.accepted()) {
      throw new Error('Web Push did not return HTTP 2xx')
    }
  } finally {
    await driver.close()
  }
}

function assertOmitsWebPushSecret(payload: string, secrets: readonly string[], surface: string): void {
  if (secrets.some((secret) => secret && payload.includes(secret))) {
    throw new Error(`${surface} included a Web Push secret`)
  }
}
