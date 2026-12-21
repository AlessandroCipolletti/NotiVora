import { randomUUID } from 'node:crypto'
import type { SesSendClient, SesSendEmailInput } from '../../dist/channels/ses.js'
import { createNotivora } from '../../dist/server/index.js'
import { openDriver, sqliteMemoryUrl } from '../../dist/storage/driver.js'
import { createNotivoraForTests } from '../../dist/testing/index.js'
import type { ScenarioRunResult } from '../catalog.js'
import { ScenarioError } from '../errors.js'
import { assertAllowlistedDestination, assertSesLiveDestination, envValue } from '../safety.js'

export type SesSimulatorKind = 'success' | 'bounce'

interface SesSdkModule {
  SESv2Client: new (config: {
    region: string
    credentials: { accessKeyId: string; secretAccessKey: string }
  }) => {
    send(command: unknown): Promise<{ MessageId?: string }>
  }
  SendEmailCommand: new (input: SesSendEmailInput) => unknown
}

export function sesSimulatorRecipient(kind: SesSimulatorKind): string {
  return `${kind}@simulator.amazonses.com`
}

export function sesSimulatorAllowlist(kind: SesSimulatorKind): readonly string[] {
  return [sesSimulatorRecipient(kind)]
}

export function assertSesSendDestination(input: SesSendEmailInput, kind: SesSimulatorKind): void {
  const to = input.Destination.ToAddresses
  if (to.length !== 1) {
    throw new Error('refusing a destination that is not on the scenario allowlist')
  }
  const destination = to[0] ?? ''
  assertSesLiveDestination(destination, kind)
  assertAllowlistedDestination(destination, sesSimulatorAllowlist(kind))
}

export async function runSesFakeSend(kind: SesSimulatorKind, runId = 'offline'): Promise<{ providerMessageId: string }> {
  const destination = sesSimulatorRecipient(kind)
  assertSesLiveDestination(destination, kind)
  const databaseUrl = sqliteMemoryUrl(`fake-ses-${kind}-${runId}`)
  const helper = await createNotivoraForTests({ features: 'ses', databaseUrl })
  const result = await sendAndAssert({
    destination,
    databaseUrl,
    create: async () => helper.notifications,
  })
  const posted = helper.ses.requests[0]
  if (!posted) {
    throw new Error('fake SES send did not use the allowlisted destination')
  }
  assertSesSendDestination(posted, kind)
  return result
}

export async function runSesSimulator(
  kind: SesSimulatorKind,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ScenarioRunResult> {
  const runId = randomUUID().replace(/-/g, '')
  const destination = sesSimulatorRecipient(kind)
  const allowlist = sesSimulatorAllowlist(kind)
  assertSesLiveDestination(destination, kind)
  assertAllowlistedDestination(destination, allowlist)

  try {
    await runSesFakeSend(kind, runId)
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
      databaseUrl: sqliteMemoryUrl(`live-ses-${kind}-${runId}`),
      create: async (databaseUrl) =>
        createNotivora({
          databaseUrl,
          features: 'ses',
          sesClient: await liveAllowlistedSesClient(kind, env),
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

async function liveAllowlistedSesClient(kind: SesSimulatorKind, env: NodeJS.ProcessEnv): Promise<SesSendClient> {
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
      assertSesSendDestination(input, kind)
      return client.send(new sdk.SendEmailCommand(input))
    },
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
    inline: { title: 'NotiVora live suite', body: 'SES simulator check.' },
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
      throw new Error('stored SES destination is not on the scenario allowlist')
    }
    if (sent.deliveries[0]?.status !== 'sent' || row.status !== 'sent' || !row.provider_message_id) {
      const code = row?.last_error_code?.trim()
      throw new Error(code ? `SES simulator did not accept the send (${code})` : 'SES simulator did not accept the send')
    }
    return { providerMessageId: row.provider_message_id }
  } finally {
    await driver.close()
  }
}
