import { randomUUID } from 'node:crypto'
import { vonageSmsUrl } from '../../dist/channels/vonage-sms.js'
import { createNotivora } from '../../dist/server/index.js'
import { openDriver, sqliteMemoryUrl } from '../../dist/storage/driver.js'
import { createNotivoraForTests, createVonageFakeFetch } from '../../dist/testing/index.js'
import type { ScenarioRunResult } from '../catalog.js'
import { ScenarioError } from '../errors.js'
import { assertVonageLiveDestination, envValue } from '../safety.js'

export const FAKE_VONAGE_TO = '+15555550199'
const FAKE_VONAGE_FROM = 'NotiVora'
const LIVE_BODY_PREFIX = 'NotiVora live suite Vonage SMS check.'
const LIVE_MESSAGE_ID =
  /^(?:[0-9A-Fa-f]{8,}|[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12})$/
const VONAGE_SMS_URL = 'https://rest.nexmo.com/sms/json'

export function vonageSmsLiveBody(runId: string): string {
  return `${LIVE_BODY_PREFIX} ${runId}`
}

export function vonagePostedDestination(phone: string): string {
  return phone.replace(/\D/g, '')
}

export function vonagePostedFrom(from: string): string {
  const cleaned = from.replace(/[\r\n]/g, '').trim()
  if (/^[+\d\s().-]+$/.test(cleaned) && /\d/.test(cleaned)) {
    return cleaned.replace(/\D/g, '')
  }
  return cleaned
}

export function isVonageLiveMessageId(value: string): boolean {
  return LIVE_MESSAGE_ID.test(value)
}

export function assertVonageSmsPost(
  url: string,
  init: RequestInit | undefined,
  destination: string,
  text: string,
  expectedFrom?: string,
): void {
  assertVonageLiveDestination(destination, destination)
  if (url !== VONAGE_SMS_URL && url !== vonageSmsUrl()) {
    throw new Error('refusing a Vonage request that is not the SMS JSON API')
  }
  if ((init?.method ?? 'GET').toUpperCase() !== 'POST') {
    throw new Error('refusing a Vonage request that is not an SMS POST')
  }
  const contentType = new Headers(init?.headers).get('content-type') ?? ''
  if (!contentType.toLowerCase().includes('application/x-www-form-urlencoded')) {
    throw new Error('Vonage SMS POST did not use form encoding')
  }
  const authorization = new Headers(init?.headers).get('authorization') ?? ''
  if (!authorization.startsWith('Basic ')) {
    throw new Error('Vonage SMS POST did not use HTTP basic auth')
  }
  const params = new URLSearchParams(typeof init?.body === 'string' ? init.body : '')
  if (params.has('api_secret') || params.has('api_key')) {
    throw new Error('Vonage SMS POST included an API credential in the body')
  }
  const to = params.get('to') ?? ''
  if (to !== vonagePostedDestination(destination)) {
    throw new Error('refusing a destination that is not on the scenario allowlist')
  }
  if ((params.get('text') ?? '') !== text) {
    throw new Error('Vonage SMS POST did not send the scenario text')
  }
  const from = params.get('from') ?? ''
  if (!from.trim()) {
    throw new Error('Vonage SMS POST is missing From')
  }
  if (expectedFrom && from !== vonagePostedFrom(expectedFrom)) {
    throw new Error('Vonage SMS POST did not use the configured From')
  }
}

export async function vonageSmsAcceptedId(response: Response): Promise<string> {
  try {
    const parsed = (await response.clone().json()) as {
      messages?: Array<{ status?: unknown; 'message-id'?: unknown }>
    }
    const first = parsed.messages?.[0]
    const status = typeof first?.status === 'number' ? String(first.status) : String(first?.status ?? '').trim()
    const messageId = typeof first?.['message-id'] === 'string' ? first['message-id'].trim() : ''
    if (response.ok && status === '0' && messageId) return messageId
    return ''
  } catch {
    return ''
  }
}

export async function runVonageSmsFakeSend(runId = 'offline'): Promise<{ providerMessageId: string }> {
  const destination = FAKE_VONAGE_TO
  assertVonageLiveDestination(destination, FAKE_VONAGE_TO)
  const databaseUrl = sqliteMemoryUrl(`fake-vonage-${runId}`)
  const fake = createVonageFakeFetch()
  const observed = observingFetch(destination, vonageSmsLiveBody(runId), FAKE_VONAGE_FROM, fake.fetch)
  const helper = await createNotivoraForTests({
    features: 'vonage-sms',
    databaseUrl,
    fetch: observed.fetch,
  })
  const result = await sendAndAssert({
    destination,
    runId,
    databaseUrl,
    requireLiveId: false,
    acceptedId: observed.acceptedId,
    secrets: ['vonage_test_helper_secret', 'vonage_test_helper_key'],
    create: async () => helper.notifications,
  })
  if (fake.requests[0]?.to !== vonagePostedDestination(destination)) {
    throw new Error('fake Vonage send did not use the allowlisted destination')
  }
  return result
}

export async function runVonageSmsVerifiedSend(env: NodeJS.ProcessEnv = process.env): Promise<ScenarioRunResult> {
  const runId = randomUUID().replace(/-/g, '')
  const destination = envValue(env, 'NOTIVORA_PROVIDER_LIVE_VONAGE_TO')
  const from = envValue(env, 'NOTIVORA_VONAGE_SMS_FROM')
  assertVonageLiveDestination(destination, destination)

  try {
    await runVonageSmsFakeSend(runId)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'fake send failed'
    throw new ScenarioError(`fake/live parity: fake failed — ${message}`, {
      parity: { fake: 'failed', live: 'failed' },
    })
  }

  let requestIds: string[] = []
  try {
    const observed = observingFetch(destination, vonageSmsLiveBody(runId), from, (url, init) =>
      fetch(url, { ...init, redirect: 'error' }),
    )
    const live = await sendAndAssert({
      destination,
      runId,
      databaseUrl: sqliteMemoryUrl(`live-vonage-${runId}`),
      requireLiveId: true,
      acceptedId: observed.acceptedId,
      secrets: [envValue(env, 'NOTIVORA_VONAGE_API_SECRET'), envValue(env, 'NOTIVORA_VONAGE_API_KEY')],
      create: async (databaseUrl) =>
        createNotivora({
          databaseUrl,
          features: 'vonage-sms',
          fetch: observed.fetch,
        }),
    })
    requestIds = [live.providerMessageId]
    return {
      requestIds,
      parity: { fake: 'passed', live: 'passed' },
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'live send failed'
    throw new ScenarioError(`fake/live parity: fake passed, live failed — ${message}`, {
      requestIds,
      parity: { fake: 'passed', live: 'failed' },
    })
  }
}

function observingFetch(
  destination: string,
  text: string,
  from: string,
  inner: (url: string, init?: RequestInit) => Promise<Response>,
) {
  let acceptedId = ''
  return {
    acceptedId: () => acceptedId,
    fetch: async (url: string, init?: RequestInit): Promise<Response> => {
      if (!url.startsWith('https://rest.nexmo.com/')) {
        throw new Error('refusing a Vonage request that is not on rest.nexmo.com')
      }
      assertVonageSmsPost(url, init, destination, text, from)
      const response = await inner(url, init)
      acceptedId = await vonageSmsAcceptedId(response)
      return response
    },
  }
}

async function sendAndAssert(options: {
  destination: string
  runId: string
  databaseUrl: string
  requireLiveId: boolean
  acceptedId: () => string
  secrets: readonly string[]
  create: (databaseUrl: string) => Promise<{
    migrate(): Promise<unknown>
    doctor(): Promise<unknown>
    send(input: {
      idempotencyKey: string
      to: { subjectId: string; phone: string }
      category: 'transactional'
      channels: ['sms']
      inline: { body: string }
    }): Promise<{ notificationId: string; deliveries: Array<{ status: string }> }>
  }>
}): Promise<{ providerMessageId: string }> {
  const notifications = await options.create(options.databaseUrl)
  await notifications.migrate()
  const doctor = await notifications.doctor()
  assertOmitsVonageSecret(JSON.stringify(doctor), options.secrets, 'doctor JSON')
  const doctorReport = doctor as { ok?: unknown; vonageConfigured?: unknown }
  if (doctorReport.ok !== true || doctorReport.vonageConfigured !== true) {
    throw new Error('Vonage doctor is not ready for the live send')
  }
  const sent = await notifications.send({
    idempotencyKey: `provider-live-vonage-${options.runId}`,
    to: { subjectId: 'provider-live', phone: options.destination },
    category: 'transactional',
    channels: ['sms'],
    inline: { body: vonageSmsLiveBody(options.runId) },
  })
  assertOmitsVonageSecret(JSON.stringify(sent), options.secrets, 'send JSON')
  const driver = await openDriver(options.databaseUrl)
  try {
    const row = await driver.get<{
      provider_message_id: string | null
      status: string
      address: string | null
      last_error_code: string | null
    }>(
      'SELECT provider_message_id, status, address, last_error_code FROM notivora_deliveries WHERE notification_id = ?',
      [sent.notificationId],
    )
    if (row?.address !== options.destination) {
      throw new Error('stored Vonage destination is not on the scenario allowlist')
    }
    if (sent.deliveries[0]?.status !== 'sent' || row.status !== 'sent' || !row.provider_message_id) {
      const code = row?.last_error_code?.trim()
      throw new Error(code ? `Vonage did not accept the send (${code})` : 'Vonage did not accept the send')
    }
    if (options.requireLiveId && !isVonageLiveMessageId(row.provider_message_id)) {
      throw new Error('Vonage did not return a message id')
    }
    if (options.acceptedId() !== row.provider_message_id) {
      throw new Error('Vonage did not return a message id')
    }
    return { providerMessageId: row.provider_message_id }
  } finally {
    await driver.close()
  }
}

function assertOmitsVonageSecret(payload: string, secrets: readonly string[], surface: string): void {
  if (/api_secret/i.test(payload) || secrets.some((secret) => secret && payload.includes(secret))) {
    throw new Error(`${surface} included the Vonage API secret`)
  }
}
