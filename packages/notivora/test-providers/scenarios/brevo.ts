import { randomUUID } from 'node:crypto'
import { BREVO_SMTP_EMAIL_URL } from '../../dist/channels/brevo.js'
import { createNotivora, defineTemplates } from '../../dist/server/index.js'
import { openDriver, sqliteMemoryUrl } from '../../dist/storage/driver.js'
import { createNotivoraForTests } from '../../dist/testing/index.js'
import type { ScenarioRunResult } from '../catalog.js'
import { ScenarioError } from '../errors.js'
import { assertAllowlistedDestination, assertBrevoLiveDestination, envValue } from '../safety.js'

const BREVO_HOST = 'https://api.brevo.com/'
const SANDBOX_HEADER = 'X-Sib-Sandbox'
const SANDBOX_VALUE = 'drop'
const FAKE_TEMPLATE_ID = '12'
const BREVO_MESSAGE_ID = /^<[^>\s]+@[^>\s]+>$/
export const FAKE_MESSAGE_ID = '<brevo_1@smtp-relay.mailin.fr>'

export function brevoLiveRecipient(runId: string): string {
  return `notivora-live+${runId}@example.com`
}

export function brevoLiveAllowlist(): readonly string[] {
  return ['notivora-live+*@example.com']
}

export function brevoLiveTemplates(templateId: string) {
  return defineTemplates({
    'provider-live': {
      defaultLocale: 'en',
      data: {} as { run: string },
      channels: {
        email: { providerTemplateId: templateId },
      },
    },
  })
}

export function applyBrevoSandboxHeader(url: string, init?: RequestInit): RequestInit {
  const headers = new Headers(init?.headers)
  if (!url.startsWith(BREVO_HOST)) {
    if (headers.has(SANDBOX_HEADER)) headers.delete(SANDBOX_HEADER)
    return { ...init, headers, redirect: 'error' }
  }
  headers.set(SANDBOX_HEADER, SANDBOX_VALUE)
  return { ...init, headers, body: withSandboxBodyHeader(init?.body), redirect: 'error' }
}

function parseJsonObject(body: string): Record<string, unknown> {
  let parsed: unknown
  try {
    parsed = JSON.parse(body) as unknown
  } catch {
    throw new Error('refusing a Brevo sandbox body that is not JSON')
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('refusing a Brevo sandbox body that is not a JSON object')
  }
  return parsed as Record<string, unknown>
}

function withSandboxBodyHeader(body: BodyInit | null | undefined): string {
  if (typeof body !== 'string' || body.trim() === '') {
    throw new Error('refusing a Brevo sandbox body that is not JSON')
  }
  const parsed = parseJsonObject(body)
  const existing =
    parsed.headers !== null && typeof parsed.headers === 'object' && !Array.isArray(parsed.headers)
      ? (parsed.headers as Record<string, unknown>)
      : {}
  parsed.headers = { ...existing, [SANDBOX_HEADER]: SANDBOX_VALUE }
  return JSON.stringify(parsed)
}

function bodySandboxValue(body: unknown): string {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return ''
  const headers = (body as { headers?: unknown }).headers
  if (headers === null || typeof headers !== 'object' || Array.isArray(headers)) return ''
  const value = (headers as Record<string, unknown>)[SANDBOX_HEADER]
  return typeof value === 'string' ? value : ''
}

export function assertBrevoSandboxPost(
  url: string,
  init: RequestInit | undefined,
  destination: string,
  templateId: string,
  options?: { requireSandbox?: boolean },
): void {
  if (url !== BREVO_SMTP_EMAIL_URL) {
    throw new Error('refusing a Brevo request that is not the SMTP email API')
  }
  if ((init?.method ?? 'GET').toUpperCase() !== 'POST') {
    throw new Error('refusing a Brevo request that is not an SMTP email POST')
  }
  if (typeof init?.body !== 'string' || init.body.trim() === '') {
    throw new Error('refusing a Brevo sandbox body that is not JSON')
  }
  const body = parseJsonObject(init.body) as {
    to?: unknown
    templateId?: unknown
    params?: unknown
    headers?: unknown
  }
  const to = Array.isArray(body.to) ? body.to : []
  const first = to[0]
  const email =
    first !== null && typeof first === 'object' && !Array.isArray(first) && typeof (first as { email?: unknown }).email === 'string'
      ? (first as { email: string }).email
      : ''
  if (to.length !== 1) {
    throw new Error('refusing a destination that is not on the scenario allowlist')
  }
  assertBrevoLiveDestination(email)
  assertAllowlistedDestination(email, [destination])
  if (body.templateId !== Number(templateId)) {
    throw new Error('Brevo sandbox send did not post the configured template id')
  }
  if (body.params === null || typeof body.params !== 'object' || Array.isArray(body.params)) {
    throw new Error('Brevo sandbox send did not post template params')
  }
  const runId = destination.match(/^notivora-live\+([A-Za-z0-9]+)@example\.com$/)?.[1]
  if (runId && (body.params as { run?: unknown }).run !== runId) {
    throw new Error('Brevo sandbox send did not post template params')
  }
  if (options?.requireSandbox !== false) {
    const headers = new Headers(init?.headers)
    if (headers.get(SANDBOX_HEADER) !== SANDBOX_VALUE || bodySandboxValue(body) !== SANDBOX_VALUE) {
      throw new Error('Brevo sandbox send is missing X-Sib-Sandbox: drop')
    }
  }
}

export async function runBrevoFakeSend(
  runId = 'offline',
  templateId = FAKE_TEMPLATE_ID,
): Promise<{ providerMessageId: string }> {
  const destination = brevoLiveRecipient(runId)
  assertBrevoLiveDestination(destination)
  const databaseUrl = sqliteMemoryUrl(`fake-brevo-${runId}`)
  const helper = await createNotivoraForTests({
    features: ['brevo', 'templates'],
    templates: brevoLiveTemplates(templateId),
    databaseUrl,
  })
  const result = await sendAndAssert({
    destination,
    templateId,
    runId,
    databaseUrl,
    create: async () => helper.notifications,
  })
  const posted = helper.brevo.requests[0]
  if (posted?.url !== BREVO_SMTP_EMAIL_URL || posted.body.templateId !== Number(templateId)) {
    throw new Error('fake Brevo send did not post the allowlisted template request')
  }
  const to = posted.body.to
  const email =
    Array.isArray(to) &&
    to[0] !== null &&
    typeof to[0] === 'object' &&
    typeof (to[0] as { email?: unknown }).email === 'string'
      ? (to[0] as { email: string }).email
      : ''
  if (email !== destination) {
    throw new Error('fake Brevo send did not use the allowlisted destination')
  }
  if (posted.sandbox) {
    throw new Error('fake Brevo send posted a sandbox header')
  }
  const postedHeaders = posted.body.headers
  if (
    postedHeaders !== null &&
    typeof postedHeaders === 'object' &&
    !Array.isArray(postedHeaders) &&
    SANDBOX_HEADER in (postedHeaders as Record<string, unknown>)
  ) {
    throw new Error('fake Brevo send posted a sandbox header')
  }
  const params = posted.body.params
  if (params === null || typeof params !== 'object' || Array.isArray(params) || (params as { run?: unknown }).run !== runId) {
    throw new Error('fake Brevo send did not post template params')
  }
  return result
}

export async function runBrevoSandbox(env: NodeJS.ProcessEnv = process.env): Promise<ScenarioRunResult> {
  const runId = randomUUID().replace(/-/g, '')
  const destination = brevoLiveRecipient(runId)
  const templateId = envValue(env, 'NOTIVORA_PROVIDER_LIVE_BREVO_TEMPLATE_ID')
  assertBrevoLiveDestination(destination)
  assertAllowlistedDestination(destination, brevoLiveAllowlist())

  try {
    await runBrevoFakeSend(runId, templateId)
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
      templateId,
      runId,
      databaseUrl: sqliteMemoryUrl(`live-brevo-${runId}`),
      requireLiveMessageId: true,
      create: async (databaseUrl) =>
        createNotivora({
          databaseUrl,
          features: ['brevo', 'templates'],
          templates: brevoLiveTemplates(templateId),
          fetch: sandboxFetch(destination, templateId),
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

function sandboxFetch(destination: string, templateId: string) {
  return async (url: string, init?: RequestInit): Promise<Response> => {
    if (!url.startsWith(BREVO_HOST)) {
      throw new Error('refusing a Brevo request that is not on api.brevo.com')
    }
    const next = applyBrevoSandboxHeader(url, init)
    assertBrevoSandboxPost(url, next, destination, templateId)
    return fetch(url, next)
  }
}

async function sendAndAssert(options: {
  destination: string
  templateId: string
  runId: string
  databaseUrl: string
  requireLiveMessageId?: boolean
  create: (databaseUrl: string) => Promise<{
    migrate(): Promise<unknown>
    send(input: {
      idempotencyKey: string
      to: { subjectId: string; email: string }
      category: 'transactional'
      channels: ['email']
      template: 'provider-live'
      data: { run: string }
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
    template: 'provider-live',
    data: { run: options.runId },
  })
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
      throw new Error('stored Brevo destination is not on the scenario allowlist')
    }
    if (sent.deliveries[0]?.status !== 'sent' || row.status !== 'sent' || !row.provider_message_id) {
      const code = row?.last_error_code?.trim()
      throw new Error(code ? `Brevo sandbox did not accept the send (${code})` : 'Brevo sandbox did not accept the send')
    }
    if (options.requireLiveMessageId && !BREVO_MESSAGE_ID.test(row.provider_message_id)) {
      throw new Error('Brevo sandbox did not return a messageId')
    }
    return { providerMessageId: row.provider_message_id }
  } finally {
    await driver.close()
  }
}
