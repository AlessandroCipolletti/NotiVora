import { randomUUID } from 'node:crypto'
import { createNotivora } from '../../dist/server/index.js'
import { openDriver, sqliteMemoryUrl } from '../../dist/storage/driver.js'
import { createNotivoraForTests } from '../../dist/testing/index.js'
import type { ScenarioRunResult } from '../catalog.js'
import { ScenarioError } from '../errors.js'
import { assertAllowlistedDestination, assertResendLiveDestination, envValue } from '../safety.js'

const RESEND_EMAILS_URL = 'https://api.resend.com/emails'
const POLL_INTERVAL_MS = 1_000
const POLL_TIMEOUT_MS = 60_000
const COMPLAINED_POLL_TIMEOUT_MS = 90_000

export type ResendLiveEvent = 'delivered' | 'bounced' | 'complained'

export function resendLiveRecipient(event: ResendLiveEvent, runId: string): string {
  return `${event}+${runId}@resend.dev`
}

export function resendLiveAllowlist(event: ResendLiveEvent): readonly string[] {
  return [`${event}+*@resend.dev`]
}

export function resendLastEventMatches(event: ResendLiveEvent, lastEvent: string): boolean {
  if (event === 'delivered') return lastEvent === 'delivered' || lastEvent === 'opened' || lastEvent === 'clicked'
  return lastEvent === event
}

export function resendPollRetryable(status: number): boolean {
  return status === 404 || status === 429 || status >= 500
}

export async function runResendFakeSend(event: ResendLiveEvent, runId = 'offline'): Promise<{ providerMessageId: string }> {
  const destination = resendLiveRecipient(event, runId)
  assertResendLiveDestination(destination, event)
  const databaseUrl = sqliteMemoryUrl(`fake-resend-${runId}`)
  const helper = await createNotivoraForTests({ features: 'resend', databaseUrl })
  const result = await sendAndAssert({
    destination,
    databaseUrl,
    create: async () => helper.notifications,
  })
  const posted = helper.resend.requests.find((request) => request.url === RESEND_EMAILS_URL)
  if (posted?.body.to !== destination) {
    throw new Error('fake Resend send did not post the allowlisted destination')
  }
  return result
}

export async function runResendOutbound(
  event: ResendLiveEvent,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ScenarioRunResult> {
  const runId = randomUUID().replace(/-/g, '')
  const destination = resendLiveRecipient(event, runId)
  const allowlist = resendLiveAllowlist(event)
  assertResendLiveDestination(destination, event)
  assertAllowlistedDestination(destination, allowlist)

  try {
    await runResendFakeSend(event, runId)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'fake send failed'
    throw new ScenarioError(`fake/live parity: fake failed — ${message}`, {
      parity: { fake: 'failed', live: 'failed' },
    })
  }

  let requestIds: string[] = []
  try {
    const live = await sendAndAssert({
      destination,
      databaseUrl: sqliteMemoryUrl(`live-resend-${runId}`),
      create: async (databaseUrl) =>
        createNotivora({
          databaseUrl,
          features: 'resend',
          fetch: allowlistedFetch(allowlist, event),
        }),
    })
    requestIds = [live.providerMessageId]
    await pollLastEvent(live.providerMessageId, event, destination, env)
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

async function sendAndAssert(options: {
  destination: string
  databaseUrl: string
  create: (databaseUrl: string) => Promise<{
    migrate(): Promise<unknown>
    send(input: {
      idempotencyKey: string
      to: { subjectId: string; email: string }
      category: 'transactional'
      channels: ['email']
      inline: { title: string; body: string }
    }): Promise<{ notificationId: string; deliveries: Array<{ status: string }> }>
  }>
}): Promise<{ providerMessageId: string }> {
  const notifications = await options.create(options.databaseUrl)
  await notifications.migrate()
  const sent = await notifications.send({
    idempotencyKey: `provider-live-${options.destination}`,
    to: { subjectId: 'provider-live', email: options.destination },
    category: 'transactional',
    channels: ['email'],
    inline: { title: 'NotiVora live suite', body: 'Resend outbound check.' },
  })
  if (sent.deliveries[0]?.status !== 'sent') {
    throw new Error('delivery status is not sent')
  }
  const driver = await openDriver(options.databaseUrl)
  try {
    const row = await driver.get<{ provider_message_id: string | null; status: string }>(
      'SELECT provider_message_id, status FROM notivora_deliveries WHERE notification_id = ?',
      [sent.notificationId],
    )
    if (row?.status !== 'sent' || !row.provider_message_id) {
      throw new Error('stored provider_message_id is missing')
    }
    return { providerMessageId: row.provider_message_id }
  } finally {
    await driver.close()
  }
}

function allowlistedFetch(allowlist: readonly string[], event: ResendLiveEvent) {
  return async (url: string, init?: RequestInit): Promise<Response> => {
    if (!url.startsWith('https://api.resend.com/')) {
      throw new Error('refusing a Resend request that is not on api.resend.com')
    }
    if ((init?.method ?? 'GET').toUpperCase() === 'POST' && url === RESEND_EMAILS_URL) {
      const body = init?.body ? (JSON.parse(String(init.body)) as { to?: unknown }) : {}
      const to = typeof body.to === 'string' ? body.to : ''
      assertResendLiveDestination(to, event)
      assertAllowlistedDestination(to, allowlist)
    }
    return fetch(url, init)
  }
}

export async function pollLastEvent(
  emailId: string,
  expected: ResendLiveEvent,
  destination: string,
  env: NodeJS.ProcessEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const apiKey = envValue(env, 'NOTIVORA_RESEND_API_KEY')
  const url = `${RESEND_EMAILS_URL}/${encodeURIComponent(emailId)}`
  if (!url.startsWith('https://api.resend.com/emails/')) {
    throw new Error('refusing a Resend retrieve that is not on api.resend.com')
  }
  const timeoutMs = expected === 'complained' ? COMPLAINED_POLL_TIMEOUT_MS : POLL_TIMEOUT_MS
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const response = await fetchImpl(url, {
      headers: { authorization: `Bearer ${apiKey}` },
    })
    if (resendPollRetryable(response.status)) {
      await sleep(retryDelayMs(response, deadline))
      continue
    }
    if (!response.ok) {
      throw new Error(`Resend retrieve failed with HTTP ${response.status}`)
    }
    const body = (await response.json()) as { last_event?: unknown; to?: unknown }
    assertRetrievedDestination(body.to, destination, expected)
    const lastEvent = typeof body.last_event === 'string' ? body.last_event : ''
    if (resendLastEventMatches(expected, lastEvent)) return
    if (lastEvent === 'failed' || lastEvent === 'canceled' || lastEvent === 'suppressed') {
      throw new Error(`Resend last_event is ${lastEvent}`)
    }
    await sleep(POLL_INTERVAL_MS)
  }
  throw new Error(`Resend last_event did not become ${expected}`)
}

function assertRetrievedDestination(to: unknown, destination: string, event: ResendLiveEvent): void {
  const recipients = Array.isArray(to) ? to.filter((value): value is string => typeof value === 'string') : []
  if (!recipients.includes(destination)) {
    throw new Error('retrieved Resend email is not addressed to the allowlisted destination')
  }
  assertResendLiveDestination(destination, event)
}

function retryDelayMs(response: Response, deadline: number): number {
  const header = response.headers.get('retry-after')
  const seconds = header ? Number(header) : NaN
  const requested = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : POLL_INTERVAL_MS
  return Math.max(1, Math.min(requested, deadline - Date.now(), 10_000))
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
