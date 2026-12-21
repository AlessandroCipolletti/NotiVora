import { randomUUID } from 'node:crypto'
import {
  connectSmtpSocket,
  type SmtpConnectOptions,
  type SmtpSocket,
  type SmtpSocketFactory,
} from '../../dist/channels/smtp.js'
import { createNotivora } from '../../dist/server/index.js'
import { openDriver, sqliteMemoryUrl } from '../../dist/storage/driver.js'
import { createNotivoraForTests } from '../../dist/testing/index.js'
import type { ScenarioRunResult } from '../catalog.js'
import { ScenarioError } from '../errors.js'
import {
  assertSmtpCaptureHost,
  assertSmtpLiveDestination,
  envValue,
  smtpLiveTarget,
} from '../safety.js'

export const FAKE_SMTP_TO = 'notivora-live-smtp@example.com'
const FAKE_SMTP_URL = 'smtp://helper:helper-secret@127.0.0.1:587'
const LIVE_BODY_PREFIX = 'SMTP capture check.'

export interface SmtpObservation {
  connected: boolean
  secure: boolean
  startTls: boolean
  auth: boolean
  accepted: boolean
  recipients: string[]
}

export function smtpLiveBody(runId: string): string {
  return `${LIVE_BODY_PREFIX} ${runId}`
}

export async function runSmtpFakeSend(runId = 'offline'): Promise<void> {
  const destination = FAKE_SMTP_TO
  assertSmtpLiveDestination(destination, FAKE_SMTP_TO)
  const databaseUrl = sqliteMemoryUrl(`fake-smtp-${runId}`)
  const helper = await createNotivoraForTests({ features: 'smtp', databaseUrl })
  await sendAndAssert({
    destination,
    runId,
    databaseUrl,
    smtpUrl: FAKE_SMTP_URL,
    requireStartTls: false,
    requireAuth: true,
    observation: () => fakeObservation(helper.smtp.messages),
    create: async () => helper.notifications,
  })
  const captured = helper.smtp.messages[0]
  if (!captured || captured.to !== destination) {
    throw new Error('fake SMTP send did not use the allowlisted destination')
  }
}

export async function runSmtpCaptureSend(env: NodeJS.ProcessEnv = process.env): Promise<ScenarioRunResult> {
  const runId = randomUUID().replace(/-/g, '')
  const smtpUrl = envValue(env, 'NOTIVORA_PROVIDER_LIVE_SMTP_URL')
  const destination = envValue(env, 'NOTIVORA_PROVIDER_LIVE_SMTP_TO')
  const target = smtpLiveTarget(smtpUrl)
  if (!target.username || !target.password) {
    throw new Error('refusing an SMTP URL that is not a capture smtp or smtps URL')
  }
  assertSmtpLiveDestination(destination, destination)

  try {
    await runSmtpFakeSend(runId)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'fake send failed'
    throw new ScenarioError(`fake/live parity: fake failed — ${message}`, {
      parity: { fake: 'failed', live: 'failed' },
    })
  }

  try {
    const observed = observingSmtpFactory(target, destination)
    await withCaptureSmtpUrl(smtpUrl, () =>
      sendAndAssert({
        destination,
        runId,
        databaseUrl: sqliteMemoryUrl(`live-smtp-${runId}`),
        smtpUrl,
        requireStartTls: !target.secure,
        requireAuth: true,
        observation: observed.observation,
        create: async (databaseUrl) =>
          createNotivora({
            databaseUrl,
            features: 'smtp',
            smtpSocketFactory: observed.factory,
          }),
      }),
    )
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

function fakeObservation(messages: Array<{ to: string; commands: string[] }>): SmtpObservation {
  const captured = messages[0]
  const commands = captured?.commands ?? []
  return {
    connected: Boolean(captured),
    secure: false,
    startTls: commands.some((line) => line.toUpperCase() === 'STARTTLS'),
    auth: commands.some((line) => line.toUpperCase().startsWith('AUTH PLAIN')),
    accepted: Boolean(captured),
    recipients: captured?.to ? [captured.to] : [],
  }
}

function observingSmtpFactory(
  allowed: { host: string; port: number; secure: boolean },
  destination: string,
): { factory: SmtpSocketFactory; observation: () => SmtpObservation } {
  const state = emptyObservation()
  return {
    observation: () => state,
    factory: async (options: SmtpConnectOptions) => {
      assertSmtpCaptureHost(options, allowed)
      const socket = await connectSmtpSocket(options)
      state.connected = true
      state.secure = options.secure
      return observeSmtpCaptureSocket(socket, state, destination)
    },
  }
}

export function emptyObservation(): SmtpObservation {
  return {
    connected: false,
    secure: false,
    startTls: false,
    auth: false,
    accepted: false,
    recipients: [],
  }
}

export function observeSmtpCaptureSocket(
  inner: SmtpSocket,
  state: SmtpObservation,
  destination: string,
): SmtpSocket {
  let inData = false
  let awaitingAuth = false
  let awaitingAccept = false
  return {
    async write(chunk: string) {
      const lines = chunk.replace(/\r\n/g, '\n').split('\n')
      if (inData) {
        if (lines.some((line) => line === '.')) {
          inData = false
          awaitingAccept = true
        }
        await inner.write(chunk)
        return
      }
      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed) continue
        const upper = trimmed.toUpperCase()
        if (upper.startsWith('AUTH PLAIN')) awaitingAuth = true
        if (upper === 'DATA') inData = true
        if (upper.startsWith('RCPT TO:')) {
          const match = trimmed.match(/<([^>]+)>/)
          const recipient = match?.[1] ?? ''
          assertSmtpLiveDestination(recipient, destination)
          state.recipients.push(recipient)
        }
      }
      await inner.write(chunk)
    },
    async readReply() {
      const reply = await inner.readReply()
      if (awaitingAuth && reply.code === 235) {
        state.auth = true
        awaitingAuth = false
      }
      if (awaitingAccept && reply.code === 250) {
        state.accepted = true
        awaitingAccept = false
      }
      return reply
    },
    async startTls() {
      await inner.startTls()
      state.startTls = true
    },
    close: () => inner.close(),
  }
}

async function withCaptureSmtpUrl<T>(url: string, run: () => Promise<T>): Promise<T> {
  const previous = process.env.NOTIVORA_SMTP_URL
  process.env.NOTIVORA_SMTP_URL = url
  try {
    return await run()
  } finally {
    if (previous === undefined) delete process.env.NOTIVORA_SMTP_URL
    else process.env.NOTIVORA_SMTP_URL = previous
  }
}

async function sendAndAssert(options: {
  destination: string
  runId: string
  databaseUrl: string
  smtpUrl: string
  requireStartTls: boolean
  requireAuth: boolean
  observation: () => SmtpObservation
  create: (databaseUrl: string) => Promise<{
    migrate(): Promise<unknown>
    doctor(): Promise<unknown>
    send(input: {
      idempotencyKey: string
      to: { subjectId: string; email: string }
      category: 'transactional'
      channels: ['email']
      inline: { title: string; body: string }
    }): Promise<{ notificationId: string; deliveries: Array<{ status: string }> }>
  }>
}): Promise<void> {
  const notifications = await options.create(options.databaseUrl)
  await notifications.migrate()
  const doctor = await notifications.doctor()
  assertOmitsSmtpUrl(JSON.stringify(doctor), options.smtpUrl, 'doctor JSON')
  const doctorReport = doctor as { ok?: unknown; smtpConfigured?: unknown }
  if (doctorReport.ok !== true || doctorReport.smtpConfigured !== true) {
    throw new Error('SMTP doctor is not ready for the live send')
  }
  const sent = await notifications.send({
    idempotencyKey: `provider-live-smtp-${options.runId}`,
    to: { subjectId: 'provider-live', email: options.destination },
    category: 'transactional',
    channels: ['email'],
    inline: { title: 'NotiVora live suite', body: smtpLiveBody(options.runId) },
  })
  assertOmitsSmtpUrl(JSON.stringify(sent), options.smtpUrl, 'send JSON')
  const driver = await openDriver(options.databaseUrl)
  try {
    const row = await driver.get<{
      status: string
      address: string | null
      last_error_code: string | null
    }>('SELECT status, address, last_error_code FROM notivora_deliveries WHERE notification_id = ?', [
      sent.notificationId,
    ])
    if (row?.address !== options.destination) {
      throw new Error('stored SMTP destination is not on the scenario allowlist')
    }
    if (sent.deliveries[0]?.status !== 'sent' || row.status !== 'sent') {
      const code = row?.last_error_code?.trim()
      throw new Error(code ? `SMTP capture did not accept the send (${code})` : 'SMTP capture did not accept the send')
    }
    const observed = options.observation()
    if (!observed.connected) {
      throw new Error('SMTP capture did not open a socket to the capture host')
    }
    if (options.requireStartTls && !observed.startTls) {
      throw new Error('SMTP capture did not upgrade with STARTTLS')
    }
    if (!options.requireStartTls && !observed.secure && options.smtpUrl !== FAKE_SMTP_URL) {
      throw new Error('SMTP capture did not use the smtps URL scheme')
    }
    if (options.requireAuth && !observed.auth) {
      throw new Error('SMTP capture did not authenticate')
    }
    if (!observed.accepted) {
      throw new Error('SMTP capture did not accept the message')
    }
    if (observed.recipients.length !== 1 || observed.recipients[0] !== options.destination) {
      throw new Error('SMTP capture did not use the allowlisted destination')
    }
  } finally {
    await driver.close()
  }
}

function assertOmitsSmtpUrl(payload: string, smtpUrl: string, surface: string): void {
  if (payload.includes(smtpUrl) || /smtps?:\/\//i.test(payload) || payload.includes('helper-secret')) {
    throw new Error(`${surface} included the SMTP URL`)
  }
}
