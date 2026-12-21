import { randomUUID } from 'node:crypto'
import { telegramSendUrl } from '../../dist/channels/telegram.js'
import { createNotivora } from '../../dist/server/index.js'
import { openDriver, sqliteMemoryUrl } from '../../dist/storage/driver.js'
import { createNotivoraForTests, createTelegramFakeFetch } from '../../dist/testing/index.js'
import type { ScenarioRunResult } from '../catalog.js'
import { ScenarioError } from '../errors.js'
import { assertTelegramLiveChatId, envValue } from '../safety.js'

export const FAKE_TELEGRAM_CHAT_ID = '424242'
export const FAKE_TELEGRAM_BOT_TOKEN = 'telegram_test_helper_token'
export const FAKE_TELEGRAM_BOT_USERNAME = 'notivora_test_bot'
const LIVE_TEXT_PREFIX = 'NotiVora live suite Telegram check.'
const TELEGRAM_HOST = 'https://api.telegram.org/'

export function telegramLiveText(runId: string): string {
  return `${LIVE_TEXT_PREFIX} ${runId}`
}

export function telegramGetMeUrl(botToken: string): string {
  return `https://api.telegram.org/bot${botToken}/getMe`
}

export function telegramBotUsername(value: string): string {
  return value.trim().replace(/^@/, '')
}

export function assertTelegramSendPost(
  url: string,
  init: RequestInit | undefined,
  botToken: string,
  chatId: string,
  text: string,
): void {
  assertTelegramLiveChatId(chatId, chatId)
  if (url !== telegramSendUrl(botToken)) {
    throw new Error('refusing a Telegram request that is not sendMessage')
  }
  if ((init?.method ?? 'GET').toUpperCase() !== 'POST') {
    throw new Error('refusing a Telegram request that is not a sendMessage POST')
  }
  const contentType = new Headers(init?.headers).get('content-type') ?? ''
  if (!contentType.toLowerCase().includes('application/json')) {
    throw new Error('Telegram sendMessage did not post application/json')
  }
  if (typeof init?.body !== 'string' || init.body.trim() === '') {
    throw new Error('Telegram sendMessage did not post JSON')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(init.body) as unknown
  } catch {
    throw new Error('Telegram sendMessage did not post JSON')
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Telegram sendMessage did not post JSON')
  }
  const body = parsed as Record<string, unknown>
  if (typeof body.chat_id !== 'string' || body.chat_id !== chatId) {
    throw new Error('refusing a destination that is not on the scenario allowlist')
  }
  if (body.text !== text) {
    throw new Error('Telegram sendMessage did not post the scenario text')
  }
  if (Object.keys(body).length !== 2 || !('chat_id' in body) || !('text' in body)) {
    throw new Error('Telegram sendMessage posted more than { chat_id, text }')
  }
}

export async function telegramSendAcceptedId(response: Response): Promise<string> {
  try {
    const parsed = (await response.clone().json()) as {
      ok?: unknown
      result?: { message_id?: unknown }
    }
    const messageId = parsed.result?.message_id
    if (response.ok && parsed.ok === true && (typeof messageId === 'number' || typeof messageId === 'string')) {
      const value = String(messageId).trim()
      return value
    }
    return ''
  } catch {
    return ''
  }
}

export async function proveTelegramGetMe(options: {
  fetch: (url: string, init?: RequestInit) => Promise<Response>
  botToken: string
  botUsername: string
}): Promise<void> {
  const expectedUsername = telegramBotUsername(options.botUsername)
  if (!expectedUsername) {
    throw new Error('Telegram getMe is missing the configured bot username')
  }
  let response: Response
  try {
    response = await options.fetch(telegramGetMeUrl(options.botToken), {
      method: 'GET',
      redirect: 'error',
    })
  } catch {
    throw new Error('Telegram getMe did not accept the bot token')
  }
  let parsed: unknown
  try {
    parsed = (await response.json()) as unknown
  } catch {
    throw new Error('Telegram getMe did not accept the bot token')
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Telegram getMe did not accept the bot token')
  }
  const body = parsed as { ok?: unknown; result?: { is_bot?: unknown; username?: unknown } }
  if (!response.ok || body.ok !== true || body.result?.is_bot !== true) {
    throw new Error('Telegram getMe did not accept the bot token')
  }
  const username = typeof body.result.username === 'string' ? telegramBotUsername(body.result.username) : ''
  if (username.toLowerCase() !== expectedUsername.toLowerCase()) {
    throw new Error('Telegram getMe did not match the configured bot username')
  }
}

export async function runTelegramFakeSend(runId = 'offline'): Promise<{ providerMessageId: string }> {
  const chatId = FAKE_TELEGRAM_CHAT_ID
  assertTelegramLiveChatId(chatId, FAKE_TELEGRAM_CHAT_ID)
  await proveTelegramGetMe({
    fetch: async (url) => {
      if (url !== telegramGetMeUrl(FAKE_TELEGRAM_BOT_TOKEN)) {
        throw new Error('fake Telegram getMe did not use the Bot API getMe URL')
      }
      return new Response(JSON.stringify({ ok: true, result: { is_bot: true, username: FAKE_TELEGRAM_BOT_USERNAME } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    },
    botToken: FAKE_TELEGRAM_BOT_TOKEN,
    botUsername: FAKE_TELEGRAM_BOT_USERNAME,
  })
  const databaseUrl = sqliteMemoryUrl(`fake-telegram-${runId}`)
  const fake = createTelegramFakeFetch()
  const observed = observingFetch(FAKE_TELEGRAM_BOT_TOKEN, chatId, telegramLiveText(runId), fake.fetch)
  const helper = await createNotivoraForTests({
    features: 'telegram',
    databaseUrl,
    fetch: observed.fetch,
  })
  const result = await sendAndAssert({
    chatId,
    runId,
    databaseUrl,
    requireLiveId: false,
    acceptedId: observed.acceptedId,
    secrets: [FAKE_TELEGRAM_BOT_TOKEN, 'telegram_test_helper_webhook'],
    create: async () => helper.notifications,
  })
  if (fake.requests[0]?.chatId !== chatId) {
    throw new Error('fake Telegram send did not use the allowlisted chat id')
  }
  return result
}

export async function runTelegramGetMeAndSend(env: NodeJS.ProcessEnv = process.env): Promise<ScenarioRunResult> {
  const runId = randomUUID().replace(/-/g, '')
  const chatId = envValue(env, 'NOTIVORA_PROVIDER_LIVE_TELEGRAM_CHAT_ID')
  const botToken = envValue(env, 'NOTIVORA_TELEGRAM_BOT_TOKEN')
  const botUsername = envValue(env, 'NOTIVORA_TELEGRAM_BOT_USERNAME')
  assertTelegramLiveChatId(chatId, chatId)

  try {
    await runTelegramFakeSend(runId)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'fake send failed'
    throw new ScenarioError(`fake/live parity: fake failed — ${message}`, {
      parity: { fake: 'failed', live: 'failed' },
    })
  }

  let requestIds: string[] = []
  try {
    await proveTelegramGetMe({
      fetch: (url, init) => {
        if (url !== telegramGetMeUrl(botToken)) {
          throw new Error('refusing a Telegram request that is not getMe')
        }
        return fetch(url, { ...init, redirect: 'error' })
      },
      botToken,
      botUsername,
    })
    const observed = observingFetch(botToken, chatId, telegramLiveText(runId), (url, init) =>
      fetch(url, { ...init, redirect: 'error' }),
    )
    const live = await sendAndAssert({
      chatId,
      runId,
      databaseUrl: sqliteMemoryUrl(`live-telegram-${runId}`),
      requireLiveId: true,
      acceptedId: observed.acceptedId,
      secrets: [botToken, envValue(env, 'NOTIVORA_TELEGRAM_WEBHOOK_SECRET')],
      create: async (databaseUrl) =>
        createNotivora({
          databaseUrl,
          features: 'telegram',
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
  botToken: string,
  chatId: string,
  text: string,
  inner: (url: string, init?: RequestInit) => Promise<Response>,
) {
  let acceptedId = ''
  return {
    acceptedId: () => acceptedId,
    fetch: async (url: string, init?: RequestInit): Promise<Response> => {
      if (!url.startsWith(TELEGRAM_HOST)) {
        throw new Error('refusing a Telegram request that is not on api.telegram.org')
      }
      assertTelegramSendPost(url, init, botToken, chatId, text)
      const response = await inner(url, init)
      acceptedId = await telegramSendAcceptedId(response)
      return response
    },
  }
}

async function storeKnownChat(databaseUrl: string, subjectId: string, chatId: string): Promise<void> {
  assertTelegramLiveChatId(chatId, chatId)
  const driver = await openDriver(databaseUrl)
  try {
    await driver.run(
      `INSERT INTO notivora_endpoints (id, scope, subject_id, tenant_id, channel, address, metadata_json, revoked_at, session_expires_at)
       VALUES (?, 'subject', ?, NULL, 'telegram', ?, NULL, NULL, NULL)`,
      [randomUUID(), subjectId, chatId],
    )
  } finally {
    await driver.close()
  }
}

async function sendAndAssert(options: {
  chatId: string
  runId: string
  databaseUrl: string
  requireLiveId: boolean
  acceptedId: () => string
  secrets: readonly string[]
  create: (databaseUrl: string) => Promise<{
    migrate(): Promise<unknown>
    doctor(): Promise<unknown>
    endpoints: {
      list(input: { subjectId: string; role: 'owner' }): Promise<unknown>
    }
    send(input: {
      idempotencyKey: string
      to: { subjectId: string }
      category: 'transactional'
      channels: ['telegram']
      inline: { body: string }
    }): Promise<{ notificationId: string; deliveries: Array<{ channel: string; status: string }> }>
  }>
}): Promise<{ providerMessageId: string }> {
  const notifications = await options.create(options.databaseUrl)
  await notifications.migrate()
  await storeKnownChat(options.databaseUrl, 'provider-live', options.chatId)
  const listed = await notifications.endpoints.list({ subjectId: 'provider-live', role: 'owner' })
  const listedJson = JSON.stringify(listed)
  assertOmitsTelegramSecret(listedJson, options.secrets, 'list JSON')
  if (options.chatId.length > 2 && listedJson.includes(options.chatId)) {
    throw new Error('list JSON included the Telegram chat id')
  }
  const doctor = await notifications.doctor()
  const doctorJson = JSON.stringify(doctor)
  assertOmitsTelegramSecret(doctorJson, options.secrets, 'doctor JSON')
  const doctorReport = doctor as { ok?: unknown; telegramConfigured?: unknown }
  if (doctorReport.ok !== true || doctorReport.telegramConfigured !== true) {
    throw new Error('Telegram doctor is not ready for the live send')
  }
  const sent = await notifications.send({
    idempotencyKey: `provider-live-telegram-${options.runId}`,
    to: { subjectId: 'provider-live' },
    category: 'transactional',
    channels: ['telegram'],
    inline: { body: telegramLiveText(options.runId) },
  })
  assertOmitsTelegramSecret(JSON.stringify(sent), options.secrets, 'send JSON')
  const telegramDelivery = sent.deliveries.find((delivery) => delivery.channel === 'telegram')
  const driver = await openDriver(options.databaseUrl)
  try {
    const endpoint = await driver.get<{ address: string }>(
      `SELECT address FROM notivora_endpoints
       WHERE scope = 'subject' AND subject_id = ? AND channel = 'telegram' AND revoked_at IS NULL
       ORDER BY id DESC`,
      ['provider-live'],
    )
    if (endpoint?.address !== options.chatId) {
      throw new Error('stored Telegram destination is not on the scenario allowlist')
    }
    const row = await driver.get<{
      provider_message_id: string | null
      status: string
      address: string | null
      last_error_code: string | null
    }>(
      'SELECT provider_message_id, status, address, last_error_code FROM notivora_deliveries WHERE notification_id = ? AND channel = ?',
      [sent.notificationId, 'telegram'],
    )
    if (!row) {
      throw new Error('Telegram did not accept the send')
    }
    if (row.address && row.address !== options.chatId) {
      throw new Error('stored Telegram destination is not on the scenario allowlist')
    }
    if (telegramDelivery?.status !== 'sent' || row.status !== 'sent' || !row.provider_message_id) {
      const code = row.last_error_code?.trim() ?? ''
      const safeCode = code && !options.secrets.some((secret) => secret && code.includes(secret)) ? code : ''
      throw new Error(safeCode ? `Telegram did not accept the send (${safeCode})` : 'Telegram did not accept the send')
    }
    if (options.requireLiveId && !/^[1-9][0-9]*$/.test(row.provider_message_id)) {
      throw new Error('Telegram did not return a message id')
    }
    if (options.acceptedId() !== row.provider_message_id) {
      throw new Error('Telegram did not return a message id')
    }
    return { providerMessageId: row.provider_message_id }
  } finally {
    await driver.close()
  }
}

function assertOmitsTelegramSecret(payload: string, secrets: readonly string[], surface: string): void {
  if (secrets.some((secret) => secret && payload.includes(secret))) {
    throw new Error(`${surface} included the Telegram bot token`)
  }
}
