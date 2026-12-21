import { randomUUID } from 'node:crypto'
import { discordWebhookPostUrl } from '../../dist/channels/discord.js'
import { createNotivora } from '../../dist/server/index.js'
import { openDriver, sqliteMemoryUrl } from '../../dist/storage/driver.js'
import { createDiscordFakeFetch, createNotivoraForTests } from '../../dist/testing/index.js'
import type { ScenarioRunResult } from '../catalog.js'
import { ScenarioError } from '../errors.js'
import { assertAllowlistedDestination, assertDiscordLiveWebhook, envValue } from '../safety.js'

export const FAKE_DISCORD_WEBHOOK = 'https://discord.com/api/webhooks/1/notivora-live-fake'
const LIVE_CONTENT_PREFIX = 'NotiVora live suite Discord check.'
const LIVE_MESSAGE_ID = /^\d{17,20}$/

export function discordLiveAllowlist(): readonly string[] {
  return [
    'https://discord.com/api/webhooks/*',
    'https://discordapp.com/api/webhooks/*',
    'https://canary.discord.com/api/webhooks/*',
    'https://ptb.discord.com/api/webhooks/*',
    'https://canary.discordapp.com/api/webhooks/*',
    'https://ptb.discordapp.com/api/webhooks/*',
  ]
}

export function discordLiveContent(runId: string): string {
  return `${LIVE_CONTENT_PREFIX} ${runId}`
}

export function assertDiscordWebhookPost(
  url: string,
  init: RequestInit | undefined,
  webhookUrl: string,
  content: string,
): void {
  assertDiscordLiveWebhook(webhookUrl)
  assertAllowlistedDestination(webhookUrl, discordLiveAllowlist())
  const expected = discordWebhookPostUrl(webhookUrl)
  if (url !== expected) {
    throw new Error('refusing a Discord webhook that is not the registered test destination')
  }
  const posted = new URL(url)
  if (posted.searchParams.get('wait') !== 'true') {
    throw new Error('Discord webhook POST did not set wait=true')
  }
  if ((init?.method ?? 'GET').toUpperCase() !== 'POST') {
    throw new Error('refusing a Discord request that is not a webhook POST')
  }
  const contentType = new Headers(init?.headers).get('content-type') ?? ''
  if (!contentType.toLowerCase().includes('application/json')) {
    throw new Error('Discord webhook did not post application/json')
  }
  if (typeof init?.body !== 'string' || init.body.trim() === '') {
    throw new Error('Discord webhook did not post JSON')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(init.body) as unknown
  } catch {
    throw new Error('Discord webhook did not post JSON')
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Discord webhook did not post JSON')
  }
  const body = parsed as Record<string, unknown>
  if (body.content !== content) {
    throw new Error('Discord webhook did not post the scenario content')
  }
  if (Object.keys(body).length !== 1 || !('content' in body)) {
    throw new Error('Discord webhook posted more than { content }')
  }
}

export async function discordWebhookMessageId(response: Response): Promise<string> {
  try {
    const parsed = (await response.clone().json()) as { id?: unknown }
    return typeof parsed.id === 'string' ? parsed.id.trim() : ''
  } catch {
    return ''
  }
}

export async function discordWebhookAccepted(response: Response): Promise<boolean> {
  return response.status === 200 && (await discordWebhookMessageId(response)) !== ''
}

export async function runDiscordFakeSend(runId = 'offline'): Promise<{ providerMessageId: string }> {
  const webhookUrl = FAKE_DISCORD_WEBHOOK
  assertDiscordLiveWebhook(webhookUrl)
  const databaseUrl = sqliteMemoryUrl(`fake-discord-${runId}`)
  const observed = observingFetch(webhookUrl, discordLiveContent(runId), createDiscordFakeFetch().fetch)
  const helper = await createNotivoraForTests({
    features: 'discord',
    databaseUrl,
    fetch: observed.fetch,
  })
  return sendAndAssert({
    webhookUrl,
    runId,
    databaseUrl,
    messageId: observed.messageId,
    accepted: observed.accepted,
    create: async () => helper.notifications,
  })
}

export async function runDiscordWebhook(env: NodeJS.ProcessEnv = process.env): Promise<ScenarioRunResult> {
  const runId = randomUUID().replace(/-/g, '')
  const webhookUrl = envValue(env, 'NOTIVORA_PROVIDER_LIVE_DISCORD_WEBHOOK_URL')
  assertDiscordLiveWebhook(webhookUrl)
  assertAllowlistedDestination(webhookUrl, discordLiveAllowlist())

  try {
    await runDiscordFakeSend(runId)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'fake send failed'
    throw new ScenarioError(`fake/live parity: fake failed — ${message}`, {
      parity: { fake: 'failed', live: 'failed' },
    })
  }

  let requestIds: string[] = []
  try {
    const observed = observingFetch(webhookUrl, discordLiveContent(runId), (url, init) =>
      fetch(url, { ...init, redirect: 'error' }),
    )
    const live = await sendAndAssert({
      webhookUrl,
      runId,
      databaseUrl: sqliteMemoryUrl(`live-discord-${runId}`),
      messageId: observed.messageId,
      accepted: observed.accepted,
      requireLiveMessageId: true,
      create: async (databaseUrl) =>
        createNotivora({
          databaseUrl,
          features: 'discord',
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
  webhookUrl: string,
  content: string,
  inner: (url: string, init?: RequestInit) => Promise<Response>,
) {
  let messageId = ''
  let accepted = false
  return {
    messageId: () => messageId,
    accepted: () => accepted,
    fetch: async (url: string, init?: RequestInit): Promise<Response> => {
      assertDiscordWebhookPost(url, init, webhookUrl, content)
      const response = await inner(url, init)
      messageId = await discordWebhookMessageId(response)
      accepted = await discordWebhookAccepted(response)
      return response
    },
  }
}

async function sendAndAssert(options: {
  webhookUrl: string
  runId: string
  databaseUrl: string
  messageId: () => string
  accepted: () => boolean
  requireLiveMessageId?: boolean
  create: (databaseUrl: string) => Promise<{
    migrate(): Promise<unknown>
    doctor(): Promise<unknown>
    endpoints: {
      register(input: { channel: 'discord'; url: string }): Promise<{ scope?: string }>
      list(input: { subjectId: string; role: 'owner' }): Promise<unknown>
    }
    send(input: {
      idempotencyKey: string
      to: { subjectId: string }
      category: 'transactional'
      channels: ['discord']
      inline: { body: string }
    }): Promise<{ notificationId: string; deliveries: Array<{ channel: string; status: string }> }>
  }>
}): Promise<{ providerMessageId: string }> {
  const notifications = await options.create(options.databaseUrl)
  await notifications.migrate()
  const registered = await notifications.endpoints.register({ channel: 'discord', url: options.webhookUrl })
  if (registered.scope !== 'install') {
    throw new Error('Discord live send did not register an install webhook')
  }
  assertOmitsWebhook(JSON.stringify(registered), options.webhookUrl, 'register JSON')
  const listed = await notifications.endpoints.list({ subjectId: 'provider-live', role: 'owner' })
  assertOmitsWebhook(JSON.stringify(listed), options.webhookUrl, 'list JSON')
  const doctor = await notifications.doctor()
  assertOmitsWebhook(JSON.stringify(doctor), options.webhookUrl, 'doctor JSON')
  const doctorReport = doctor as { ok?: unknown }
  if (doctorReport.ok !== true) {
    throw new Error('Discord doctor is not ready for the live send')
  }
  const sent = await notifications.send({
    idempotencyKey: `provider-live-discord-${options.runId}`,
    to: { subjectId: 'provider-live' },
    category: 'transactional',
    channels: ['discord'],
    inline: { body: discordLiveContent(options.runId) },
  })
  assertOmitsWebhook(JSON.stringify(sent), options.webhookUrl, 'send JSON')
  const discordDelivery = sent.deliveries.find((delivery) => delivery.channel === 'discord')
  const driver = await openDriver(options.databaseUrl)
  try {
    const row = await driver.get<{
      status: string
      address: string | null
      provider_message_id: string | null
      last_error_code: string | null
    }>(
      'SELECT status, address, provider_message_id, last_error_code FROM notivora_deliveries WHERE notification_id = ? AND channel = ?',
      [sent.notificationId, 'discord'],
    )
    if (row?.address) {
      assertOmitsWebhook(row.address, options.webhookUrl, 'stored delivery address')
    }
    if (discordDelivery?.status !== 'sent' || row?.status !== 'sent' || !row.provider_message_id) {
      const code = row?.last_error_code?.trim()
      throw new Error(code ? `Discord webhook did not accept the send (${code})` : 'Discord webhook did not accept the send')
    }
    if (!options.accepted()) {
      throw new Error('Discord webhook did not return HTTP 200 and a message id')
    }
    if (!options.messageId()) {
      throw new Error('Discord webhook did not return a message id')
    }
    if (row.provider_message_id !== options.messageId()) {
      throw new Error('stored Discord message id does not match the webhook response')
    }
    if (options.requireLiveMessageId && !LIVE_MESSAGE_ID.test(row.provider_message_id)) {
      throw new Error('Discord webhook did not return a message id')
    }
    return { providerMessageId: row.provider_message_id }
  } finally {
    await driver.close()
  }
}

function assertOmitsWebhook(payload: string, webhookUrl: string, surface: string): void {
  if (payload.includes(webhookUrl) || /discord(?:app)?\.com\/api\/webhooks\//i.test(payload)) {
    throw new Error(`${surface} included the Discord webhook URL`)
  }
}
