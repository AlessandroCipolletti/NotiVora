import { randomUUID } from 'node:crypto'
import { createNotivora } from '../../dist/server/index.js'
import { openDriver, sqliteMemoryUrl } from '../../dist/storage/driver.js'
import { createNotivoraForTests, createSlackFakeFetch } from '../../dist/testing/index.js'
import type { ScenarioRunResult } from '../catalog.js'
import { ScenarioError } from '../errors.js'
import { assertAllowlistedDestination, assertSlackLiveWebhook, envValue } from '../safety.js'

const SLACK_HOST = 'https://hooks.slack.com/'
export const FAKE_SLACK_WEBHOOK = 'https://hooks.slack.com/services/T000/B000/notivora-live-fake'
const LIVE_TEXT_PREFIX = 'NotiVora live suite Slack check.'

export function slackLiveAllowlist(): readonly string[] {
  return ['https://hooks.slack.com/services/*']
}

export function slackLiveText(runId: string): string {
  return `${LIVE_TEXT_PREFIX} ${runId}`
}

export function assertSlackWebhookPost(
  url: string,
  init: RequestInit | undefined,
  webhookUrl: string,
  text: string,
): void {
  assertSlackLiveWebhook(url)
  assertAllowlistedDestination(url, slackLiveAllowlist())
  if (url !== webhookUrl) {
    throw new Error('refusing a Slack webhook that is not the registered test destination')
  }
  if ((init?.method ?? 'GET').toUpperCase() !== 'POST') {
    throw new Error('refusing a Slack request that is not an incoming-webhook POST')
  }
  const contentType = new Headers(init?.headers).get('content-type') ?? ''
  if (!contentType.toLowerCase().includes('application/json')) {
    throw new Error('Slack incoming webhook did not post application/json')
  }
  if (typeof init?.body !== 'string' || init.body.trim() === '') {
    throw new Error('Slack incoming webhook did not post JSON')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(init.body) as unknown
  } catch {
    throw new Error('Slack incoming webhook did not post JSON')
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Slack incoming webhook did not post JSON')
  }
  const body = parsed as Record<string, unknown>
  if (body.text !== text) {
    throw new Error('Slack incoming webhook did not post the scenario text')
  }
  if (Object.keys(body).length !== 1 || !('text' in body)) {
    throw new Error('Slack incoming webhook posted more than { text }')
  }
}

export async function slackWebhookAccepted(response: Response): Promise<boolean> {
  const body = (await response.clone().text()).trim()
  return response.status === 200 && body === 'ok'
}

export async function assertSlackWebhookOk(response: Response): Promise<void> {
  if (!(await slackWebhookAccepted(response))) {
    throw new Error('Slack incoming webhook did not return HTTP 200 ok')
  }
}

export async function runSlackFakeSend(runId = 'offline'): Promise<void> {
  const webhookUrl = FAKE_SLACK_WEBHOOK
  assertSlackLiveWebhook(webhookUrl)
  const databaseUrl = sqliteMemoryUrl(`fake-slack-${runId}`)
  const observed = observingFetch(webhookUrl, slackLiveText(runId), createSlackFakeFetch().fetch)
  const helper = await createNotivoraForTests({
    features: 'slack',
    databaseUrl,
    fetch: observed.fetch,
  })
  await sendAndAssert({
    webhookUrl,
    runId,
    databaseUrl,
    accepted: observed.accepted,
    create: async () => helper.notifications,
  })
}

export async function runSlackIncomingWebhook(env: NodeJS.ProcessEnv = process.env): Promise<ScenarioRunResult> {
  const runId = randomUUID().replace(/-/g, '')
  const webhookUrl = envValue(env, 'NOTIVORA_PROVIDER_LIVE_SLACK_WEBHOOK_URL')
  assertSlackLiveWebhook(webhookUrl)
  assertAllowlistedDestination(webhookUrl, slackLiveAllowlist())

  try {
    await runSlackFakeSend(runId)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'fake send failed'
    throw new ScenarioError(`fake/live parity: fake failed — ${message}`, {
      parity: { fake: 'failed', live: 'failed' },
    })
  }

  try {
    const observed = observingFetch(webhookUrl, slackLiveText(runId), (url, init) =>
      fetch(url, { ...init, redirect: 'error' }),
    )
    await sendAndAssert({
      webhookUrl,
      runId,
      databaseUrl: sqliteMemoryUrl(`live-slack-${runId}`),
      accepted: observed.accepted,
      create: async (databaseUrl) =>
        createNotivora({
          databaseUrl,
          features: 'slack',
          fetch: observed.fetch,
        }),
    })
    return {
      requestIds: [],
      parity: { fake: 'passed', live: 'passed' },
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'live send failed'
    throw new ScenarioError(`fake/live parity: fake passed, live failed — ${message}`, {
      requestIds: [],
      parity: { fake: 'passed', live: 'failed' },
    })
  }
}

function observingFetch(
  webhookUrl: string,
  text: string,
  inner: (url: string, init?: RequestInit) => Promise<Response>,
) {
  let accepted = false
  return {
    accepted: () => accepted,
    fetch: async (url: string, init?: RequestInit): Promise<Response> => {
      if (!url.startsWith(SLACK_HOST)) {
        throw new Error('refusing a Slack request that is not on hooks.slack.com')
      }
      assertSlackWebhookPost(url, init, webhookUrl, text)
      const response = await inner(url, init)
      accepted = await slackWebhookAccepted(response)
      return response
    },
  }
}

async function sendAndAssert(options: {
  webhookUrl: string
  runId: string
  databaseUrl: string
  accepted: () => boolean
  create: (databaseUrl: string) => Promise<{
    migrate(): Promise<unknown>
    doctor(): Promise<unknown>
    endpoints: {
      register(input: { channel: 'slack'; url: string }): Promise<{ scope?: string }>
      list(input: { subjectId: string; role: 'owner' }): Promise<unknown>
    }
    send(input: {
      idempotencyKey: string
      to: { subjectId: string }
      category: 'transactional'
      channels: ['slack']
      inline: { body: string }
    }): Promise<{ notificationId: string; deliveries: Array<{ channel: string; status: string }> }>
  }>
}): Promise<void> {
  const notifications = await options.create(options.databaseUrl)
  await notifications.migrate()
  const registered = await notifications.endpoints.register({ channel: 'slack', url: options.webhookUrl })
  if (registered.scope !== 'install') {
    throw new Error('Slack live send did not register an install webhook')
  }
  assertOmitsWebhook(JSON.stringify(registered), options.webhookUrl, 'register JSON')
  const listed = await notifications.endpoints.list({ subjectId: 'provider-live', role: 'owner' })
  assertOmitsWebhook(JSON.stringify(listed), options.webhookUrl, 'list JSON')
  const doctor = await notifications.doctor()
  assertOmitsWebhook(JSON.stringify(doctor), options.webhookUrl, 'doctor JSON')
  const sent = await notifications.send({
    idempotencyKey: `provider-live-slack-${options.runId}`,
    to: { subjectId: 'provider-live' },
    category: 'transactional',
    channels: ['slack'],
    inline: { body: slackLiveText(options.runId) },
  })
  assertOmitsWebhook(JSON.stringify(sent), options.webhookUrl, 'send JSON')
  const slackDelivery = sent.deliveries.find((delivery) => delivery.channel === 'slack')
  const driver = await openDriver(options.databaseUrl)
  try {
    const row = await driver.get<{
      status: string
      address: string | null
      last_error_code: string | null
    }>('SELECT status, address, last_error_code FROM notivora_deliveries WHERE notification_id = ? AND channel = ?', [
      sent.notificationId,
      'slack',
    ])
    if (row?.address) {
      assertOmitsWebhook(row.address, options.webhookUrl, 'stored delivery address')
    }
    if (slackDelivery?.status !== 'sent' || row?.status !== 'sent') {
      const code = row?.last_error_code?.trim()
      throw new Error(code ? `Slack incoming webhook did not accept the send (${code})` : 'Slack incoming webhook did not accept the send')
    }
    if (!options.accepted()) {
      throw new Error('Slack incoming webhook did not return HTTP 200 ok')
    }
  } finally {
    await driver.close()
  }
}

function assertOmitsWebhook(payload: string, webhookUrl: string, surface: string): void {
  if (payload.includes(webhookUrl) || /hooks\.slack\.com\/services\//i.test(payload)) {
    throw new Error(`${surface} included the Slack webhook URL`)
  }
}
