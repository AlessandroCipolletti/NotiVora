import { randomUUID } from 'node:crypto'
import { twilioMessagesUrl } from '../../dist/channels/twilio-sms.js'
import { createNotivora } from '../../dist/server/index.js'
import { openDriver, sqliteMemoryUrl } from '../../dist/storage/driver.js'
import { createNotivoraForTests } from '../../dist/testing/index.js'
import type { ScenarioRunResult } from '../catalog.js'
import { ScenarioError } from '../errors.js'
import {
  assertAllowlistedDestination,
  assertTwilioMagicDestination,
  assertTwilioMagicFrom,
  envValue,
} from '../safety.js'

export type TwilioSmsLiveKind = 'success' | 'invalid-to'

const INVALID_TO_ERROR = '21211'
const LIVE_SID = /^SM[0-9a-fA-F]{32}$/
const MESSAGES_URL = /^https:\/\/api\.twilio\.com\/2010-04-01\/Accounts\/[^/]+\/Messages\.json$/

export function twilioSmsLiveRecipient(kind: TwilioSmsLiveKind): string {
  return kind === 'success' ? '+15005550006' : '+15005550001'
}

export function twilioSmsLiveAllowlist(kind: TwilioSmsLiveKind): readonly string[] {
  return [twilioSmsLiveRecipient(kind)]
}

export function assertTwilioSmsPost(
  url: string,
  init: RequestInit | undefined,
  kind: TwilioSmsLiveKind,
  destination: string,
  options?: { expectedUrl?: string; requireMagicFrom?: boolean },
): void {
  const expectedUrl = options?.expectedUrl
  if (expectedUrl ? url !== expectedUrl : !MESSAGES_URL.test(url)) {
    throw new Error('refusing a Twilio request that is not the Messages API')
  }
  if ((init?.method ?? 'GET').toUpperCase() !== 'POST') {
    throw new Error('refusing a Twilio request that is not a Messages POST')
  }
  const params = new URLSearchParams(typeof init?.body === 'string' ? init.body : '')
  const to = params.get('To') ?? ''
  const from = params.get('From') ?? ''
  const body = params.get('Body') ?? ''
  assertTwilioMagicDestination(to, kind)
  assertAllowlistedDestination(to, [destination])
  if (options?.requireMagicFrom === false) {
    if (!from.trim()) throw new Error('Twilio Messages POST is missing From')
  } else {
    assertTwilioMagicFrom(from)
  }
  if (!body.trim()) {
    throw new Error('Twilio Messages POST is missing Body')
  }
}

export async function runTwilioSmsFakeSend(
  kind: TwilioSmsLiveKind,
  runId = 'offline',
): Promise<{ providerMessageId?: string }> {
  const destination = twilioSmsLiveRecipient(kind)
  assertTwilioMagicDestination(destination, kind)
  const databaseUrl = sqliteMemoryUrl(`fake-twilio-${kind}-${runId}`)
  const requests: Array<{ url: string; init?: RequestInit }> = []
  const helper = await createNotivoraForTests({
    features: 'twilio-sms',
    databaseUrl,
    fetch: fakeTwilioFetch(kind, destination, requests),
  })
  const result = await sendAndAssert({
    kind,
    destination,
    databaseUrl,
    create: async () => helper.notifications,
  })
  const posted = requests[0]
  if (!posted) {
    throw new Error('fake Twilio send did not use the allowlisted destination')
  }
  assertTwilioSmsPost(posted.url, posted.init, kind, destination, { requireMagicFrom: false })
  return result
}

export async function runTwilioSmsTestCredentials(
  kind: TwilioSmsLiveKind,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ScenarioRunResult> {
  const runId = randomUUID().replace(/-/g, '')
  const destination = twilioSmsLiveRecipient(kind)
  const allowlist = twilioSmsLiveAllowlist(kind)
  assertTwilioMagicDestination(destination, kind)
  assertAllowlistedDestination(destination, allowlist)
  assertTwilioMagicFrom(envValue(env, 'NOTIVORA_TWILIO_SMS_FROM'))

  try {
    await runTwilioSmsFakeSend(kind, runId)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'fake send failed'
    throw new ScenarioError(`fake/live parity: fake failed — ${message}`, {
      parity: { fake: 'failed', live: 'failed' },
    })
  }

  let requestIds: string[] = []
  try {
    const live = await sendAndAssert({
      kind,
      destination,
      databaseUrl: sqliteMemoryUrl(`live-twilio-${kind}-${runId}`),
      requireLiveSid: kind === 'success',
      create: async (databaseUrl) =>
        createNotivora({
          databaseUrl,
          features: 'twilio-sms',
          fetch: allowlistedFetch(kind, destination, env),
        }),
    })
    if (live.providerMessageId) requestIds = [live.providerMessageId]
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

function fakeTwilioFetch(
  kind: TwilioSmsLiveKind,
  destination: string,
  requests: Array<{ url: string; init?: RequestInit }>,
) {
  return async (url: string, init?: RequestInit): Promise<Response> => {
    requests.push({ url, init })
    assertTwilioSmsPost(url, init, kind, destination, { requireMagicFrom: false })
    if (kind === 'invalid-to') {
      return new Response(JSON.stringify({ code: 21211, message: 'invalid' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      })
    }
    return new Response(JSON.stringify({ sid: 'SM_1' }), {
      status: 201,
      headers: { 'content-type': 'application/json' },
    })
  }
}

function allowlistedFetch(kind: TwilioSmsLiveKind, destination: string, env: NodeJS.ProcessEnv) {
  const sid = envValue(env, 'NOTIVORA_TWILIO_ACCOUNT_SID')
  const expectedUrl = twilioMessagesUrl(sid)
  return async (url: string, init?: RequestInit): Promise<Response> => {
    assertTwilioSmsPost(url, init, kind, destination, { expectedUrl })
    return fetch(url, { ...init, redirect: 'error' })
  }
}

async function sendAndAssert(options: {
  kind: TwilioSmsLiveKind
  destination: string
  databaseUrl: string
  requireLiveSid?: boolean
  create: (databaseUrl: string) => Promise<{
    migrate(): Promise<unknown>
    dispatch(): Promise<unknown>
    send(input: {
      idempotencyKey: string
      to: { subjectId: string; phone: string }
      category: 'transactional'
      channels: ['sms']
      inline: { body: string }
    }): Promise<{ notificationId: string; deliveries: Array<{ status: string }> }>
  }>
}): Promise<{ providerMessageId?: string }> {
  const notifications = await options.create(options.databaseUrl)
  await notifications.migrate()
  const sent = await notifications.send({
    idempotencyKey: `provider-live-${options.destination}`,
    to: { subjectId: 'provider-live', phone: options.destination },
    category: 'transactional',
    channels: ['sms'],
    inline: { body: 'NotiVora live suite Twilio SMS check.' },
  })
  const driver = await openDriver(options.databaseUrl)
  try {
    const row = await driver.get<{
      provider_message_id: string | null
      status: string
      address: string | null
      last_error_code: string | null
      attempts: number
    }>(
      'SELECT provider_message_id, status, address, last_error_code, attempts FROM notivora_deliveries WHERE notification_id = ?',
      [sent.notificationId],
    )
    if (row?.address !== options.destination) {
      throw new Error('stored Twilio destination is not on the scenario allowlist')
    }
    if (options.kind === 'success') {
      if (sent.deliveries[0]?.status !== 'sent' || row.status !== 'sent' || !row.provider_message_id) {
        const code = row?.last_error_code?.trim()
        throw new Error(code ? `Twilio test credentials did not accept the send (${code})` : 'Twilio test credentials did not accept the send')
      }
      if (options.requireLiveSid && !LIVE_SID.test(row.provider_message_id)) {
        throw new Error('Twilio test credentials did not return a message sid')
      }
      return { providerMessageId: row.provider_message_id }
    }
    if (sent.deliveries[0]?.status !== 'failed' || row.status !== 'failed') {
      throw new Error('Twilio invalid-to did not fail the delivery')
    }
    if (row.last_error_code !== INVALID_TO_ERROR) {
      throw new Error(`Twilio invalid-to error is ${row.last_error_code ?? 'missing'}`)
    }
    if (row.provider_message_id) {
      throw new Error('Twilio invalid-to stored a message sid')
    }
    if (row.attempts !== 1) {
      throw new Error('Twilio invalid-to retried the documented error')
    }
    await notifications.dispatch()
    const after = await driver.get<{ status: string; attempts: number; provider_message_id: string | null }>(
      'SELECT status, attempts, provider_message_id FROM notivora_deliveries WHERE notification_id = ?',
      [sent.notificationId],
    )
    if (after?.status !== 'failed' || after.attempts !== 1 || after.provider_message_id) {
      throw new Error('Twilio invalid-to retried the documented error')
    }
    return {}
  } finally {
    await driver.close()
  }
}
