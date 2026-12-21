import { NotivoraError } from '../errors.js'
import type { FeatureId } from '../features/ids.js'
import { resolveEffectiveFeatures, resolveProviderCredentials } from '../runtime/secrets.js'
import type { TransportAdapter, TransportMessage, TransportResult } from '../send/types.js'
import { SEND_TIMEOUT_MS, withSendTimeout } from '../send/timeout.js'

export const SES_PEER_PACKAGE = '@aws-sdk/client-sesv2'

export interface SesCredentials {
  region: string
  accessKeyId: string
  secretAccessKey: string
  from: string
  replyDomain?: string
}

export interface SesEmailContent {
  Data: string
  Charset?: string
}

export interface SesSendEmailInput {
  FromEmailAddress: string
  Destination: { ToAddresses: string[] }
  Content: {
    Simple: {
      Subject: SesEmailContent
      Body: {
        Text?: SesEmailContent
        Html?: SesEmailContent
      }
      Headers?: Array<{ Name: string; Value: string }>
    }
  }
}

export interface SesSendClient {
  send(input: SesSendEmailInput): Promise<{ MessageId?: string }>
}

interface SesSdkModule {
  SESv2Client: new (config: {
    region: string
    credentials: { accessKeyId: string; secretAccessKey: string }
  }) => {
    send(command: unknown): Promise<{ MessageId?: string }>
  }
  SendEmailCommand: new (input: SesSendEmailInput) => unknown
}

function trim(value: string | undefined): string {
  return value?.trim() ?? ''
}

function sanitizeAddress(value: string): string {
  return value.replace(/[\r\n]/g, '').trim()
}

export async function resolveSesCredentials(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  tenantId?: string
  fallback?: Partial<SesCredentials>
  includeEnv?: boolean
}): Promise<SesCredentials | null> {
  const stored = await resolveProviderCredentials({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    tenantId: options.tenantId,
    provider: 'ses',
    includeEnv: options.includeEnv,
  })
  const region = trim(stored.NOTIVORA_SES_REGION) || trim(options.fallback?.region)
  const accessKeyId = trim(stored.NOTIVORA_SES_ACCESS_KEY_ID) || trim(options.fallback?.accessKeyId)
  const secretAccessKey = trim(stored.NOTIVORA_SES_SECRET_ACCESS_KEY) || trim(options.fallback?.secretAccessKey)
  const from = sanitizeAddress(trim(stored.NOTIVORA_EMAIL_FROM) || trim(options.fallback?.from))
  if (!region || !accessKeyId || !secretAccessKey || !from) return null
  return { region, accessKeyId, secretAccessKey, from }
}

export async function resolveSesReplyDomain(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  tenantId?: string
  fallback?: string
  includeEnv?: boolean
}): Promise<string | null> {
  const stored = await resolveProviderCredentials({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    tenantId: options.tenantId,
    provider: 'ses',
    includeEnv: options.includeEnv,
  })
  const domain = trim(stored.NOTIVORA_REPLY_DOMAIN) || trim(options.fallback)
  return domain || null
}

export async function requireSesCredentials(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  tenantId?: string
  fallback?: Partial<SesCredentials>
  includeEnv?: boolean
}): Promise<SesCredentials> {
  const credentials = await resolveSesCredentials(options)
  if (!credentials) {
    throw new NotivoraError('PROVIDER_NOT_CONFIGURED', 'SES is not configured for this install.')
  }
  return credentials
}

async function importSesSdk(): Promise<SesSdkModule> {
  const specifier: string = SES_PEER_PACKAGE
  try {
    return (await import(specifier)) as SesSdkModule
  } catch {
    throw new NotivoraError('PEER_MISSING', 'Optional package "@aws-sdk/client-sesv2" is not installed.')
  }
}

export async function sesPeerInstalled(): Promise<boolean> {
  try {
    await importSesSdk()
    return true
  } catch (error) {
    if (error instanceof NotivoraError && error.code === 'PEER_MISSING') return false
    return false
  }
}

export async function requireSesPeer(client?: SesSendClient): Promise<void> {
  if (client) return
  await importSesSdk()
}

function leaksSecret(value: string, credentials: SesCredentials): boolean {
  return (
    (credentials.secretAccessKey !== '' && value.includes(credentials.secretAccessKey)) ||
    (credentials.accessKeyId !== '' && value.includes(credentials.accessKeyId))
  )
}

function errorName(error: unknown): string {
  if (error && typeof error === 'object' && 'name' in error && typeof error.name === 'string' && error.name.trim() !== '') {
    return error.name.trim()
  }
  return 'PROVIDER_REJECTED'
}

function httpStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined
  const metadata = (error as { $metadata?: { httpStatusCode?: unknown } }).$metadata
  return typeof metadata?.httpStatusCode === 'number' ? metadata.httpStatusCode : undefined
}

function isThrottle(error: unknown, status: number | undefined): boolean {
  if (status === 429) return true
  const name = errorName(error)
  return (
    name === 'TooManyRequestsException' ||
    name === 'ThrottlingException' ||
    name === 'Throttling' ||
    name === 'LimitExceededException'
  )
}

const SES_CLIENT_ERRORS = new Set([
  'MessageRejected',
  'MailFromDomainNotVerifiedException',
  'AccountSendingPausedException',
  'ConfigurationSetDoesNotExistException',
  'ConfigurationSetSendingPausedException',
  'BadRequestException',
  'NotFoundException',
])

function isClientError(error: unknown, status: number | undefined): boolean {
  if (status !== undefined && status >= 400 && status < 500) return true
  return SES_CLIENT_ERRORS.has(errorName(error))
}

export function classifySesError(error: unknown, credentials: SesCredentials): TransportResult {
  const status = httpStatus(error)
  const name = errorName(error)
  const safeName = leaksSecret(name, credentials) ? 'PROVIDER_REJECTED' : name
  if (isThrottle(error, status)) {
    return { retry: true, errorCode: safeName === 'PROVIDER_REJECTED' ? 'HTTP_429' : safeName }
  }
  if (isClientError(error, status)) {
    return { retry: false, errorCode: safeName }
  }
  if (status !== undefined && status >= 500) {
    return { retry: true, errorCode: `HTTP_${status}` }
  }
  return { retry: true, errorCode: 'TRANSPORT_ERROR' }
}

function headersFor(message: TransportMessage): Array<{ Name: string; Value: string }> | undefined {
  if (!message.headers) return undefined
  const headers = Object.entries(message.headers)
    .map(([name, value]) => ({ Name: name, Value: value }))
    .filter((header) => header.Name.trim() !== '' && header.Value.trim() !== '')
  return headers.length > 0 ? headers : undefined
}

export function sesSendEmailInput(credentials: SesCredentials, message: TransportMessage): SesSendEmailInput {
  const to = message.to.email ? sanitizeAddress(message.to.email) : ''
  const headers = headersFor(message)
  return {
    FromEmailAddress: credentials.from,
    Destination: { ToAddresses: to ? [to] : [] },
    Content: {
      Simple: {
        Subject: { Data: message.title ?? '', Charset: 'UTF-8' },
        Body: {
          Text: { Data: message.body ?? '', Charset: 'UTF-8' },
          ...(message.html ? { Html: { Data: message.html, Charset: 'UTF-8' } } : {}),
        },
        ...(headers ? { Headers: headers } : {}),
      },
    },
  }
}

async function clientFromPeer(credentials: SesCredentials): Promise<SesSendClient> {
  const sdk = await importSesSdk()
  const client = new sdk.SESv2Client({
    region: credentials.region,
    credentials: {
      accessKeyId: credentials.accessKeyId,
      secretAccessKey: credentials.secretAccessKey,
    },
  })
  return {
    async send(input) {
      return client.send(new sdk.SendEmailCommand(input))
    },
  }
}

export async function postSesEmail(options: {
  credentials: SesCredentials
  message: TransportMessage
  client?: SesSendClient
}): Promise<TransportResult & { providerMessageId?: string }> {
  const to = options.message.to.email ? sanitizeAddress(options.message.to.email) : ''
  if (!to) return { retry: false, errorCode: 'PROVIDER_REJECTED' }
  if (options.message.providerTemplateId) {
    return { retry: false, errorCode: 'PROVIDER_REJECTED' }
  }
  const client = options.client ?? (await clientFromPeer(options.credentials))
  try {
    const result = await withSendTimeout(
      client.send(sesSendEmailInput(options.credentials, options.message)),
      SEND_TIMEOUT_MS,
    )
    const id = typeof result.MessageId === 'string' ? result.MessageId : undefined
    const safeId = id && leaksSecret(id, options.credentials) ? undefined : id
    return { retry: false, ...(safeId ? { providerMessageId: safeId } : {}) }
  } catch (error) {
    if (error instanceof NotivoraError) throw error
    return classifySesError(error, options.credentials)
  }
}

export function createSesTransport(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  client?: SesSendClient
  fallback?: Partial<SesCredentials>
  includeEnv?: boolean
}): TransportAdapter {
  return {
    async send(message) {
      if (message.channel !== 'email') {
        return { retry: false, errorCode: 'NO_ADAPTER' }
      }
      const resolved = await resolveEffectiveFeatures({
        databaseUrl: options.databaseUrl,
        installFeatures: options.installFeatures,
        tenantId: message.tenantId,
      })
      if (!resolved.features.includes('ses')) {
        return { retry: false, errorCode: 'NO_ADAPTER' }
      }
      const credentials = await resolveSesCredentials({
        databaseUrl: options.databaseUrl,
        installFeatures: options.installFeatures,
        tenantId: message.tenantId,
        fallback: options.fallback,
        includeEnv: options.includeEnv,
      })
      if (!credentials) {
        return { retry: false, errorCode: 'PROVIDER_NOT_CONFIGURED' }
      }
      return postSesEmail({ credentials, message, client: options.client })
    },
  }
}
