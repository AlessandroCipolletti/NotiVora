import {
  createCipheriv,
  createDecipheriv,
  createECDH,
  createPrivateKey,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign,
  type KeyObject,
} from 'node:crypto'
import { isoNow } from '../clock.js'
import { NotivoraError } from '../errors.js'
import type { FeatureId } from '../features/ids.js'
import { resolveEffectiveFeatures, resolveProviderCredentials } from '../runtime/secrets.js'
import { withDriver, withDriverRead } from '../runtime/config-store.js'
import { tableExists } from '../storage/migrate.js'
import type { TransportAdapter, TransportMessage, TransportResult } from '../send/types.js'
import type { FetchLike } from './resend.js'

export interface VapidCredentials {
  publicKey: string
  privateKey: string
  subject: string
}

export interface PushSubscriptionKeys {
  p256dh: string
  auth: string
}

export interface StoredPushSubscription {
  id: string
  endpoint: string
  keys: PushSubscriptionKeys
}

const RECORD_SIZE = 4096
const VAPID_TTL_SECONDS = 12 * 60 * 60

function trim(value: string | undefined): string {
  return value?.trim() ?? ''
}

export function decodeBase64Url(value: string): Buffer {
  const trimmed = value.trim()
  if (!trimmed) return Buffer.alloc(0)
  return Buffer.from(trimmed, 'base64url')
}

export function encodeBase64Url(value: Buffer): string {
  return value.toString('base64url')
}

export function generateVapidKeys(): VapidCredentials {
  const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const publicJwk = pair.publicKey.export({ format: 'jwk' })
  const privateJwk = pair.privateKey.export({ format: 'jwk' })
  const publicKey = encodeBase64Url(
    Buffer.concat([
      Buffer.from([0x04]),
      decodeBase64Url(publicJwk.x ?? ''),
      decodeBase64Url(publicJwk.y ?? ''),
    ]),
  )
  return {
    publicKey,
    privateKey: privateJwk.d ?? '',
    subject: 'mailto:notivora@localhost',
  }
}

function uncompressedPublicKey(value: string): Buffer | null {
  const decoded = decodeBase64Url(value)
  if (decoded.length !== 65 || decoded[0] !== 0x04) return null
  return decoded
}

function vapidPrivateKey(credentials: VapidCredentials): KeyObject {
  const publicKey = uncompressedPublicKey(credentials.publicKey)
  const privateKey = decodeBase64Url(credentials.privateKey)
  if (!publicKey || privateKey.length !== 32) {
    throw new NotivoraError('PROVIDER_NOT_CONFIGURED', 'VAPID keys are not valid.')
  }
  return createPrivateKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: encodeBase64Url(publicKey.subarray(1, 33)),
      y: encodeBase64Url(publicKey.subarray(33, 65)),
      d: encodeBase64Url(privateKey),
    },
    format: 'jwk',
  })
}

function hkdf(ikm: Buffer, salt: Buffer, info: Buffer, length: number): Buffer {
  return Buffer.from(hkdfSync('sha256', ikm, salt, info, length))
}

export function encryptWebPushPayload(options: {
  userPublicKey: string
  authSecret: string
  payload: Buffer
}): Buffer {
  const userPublic = uncompressedPublicKey(options.userPublicKey)
  const authSecret = decodeBase64Url(options.authSecret)
  if (!userPublic || authSecret.length === 0) {
    throw new NotivoraError('INVALID_INPUT', 'Push subscription keys are not valid.')
  }
  const local = createECDH('prime256v1')
  local.generateKeys()
  const localPublic = local.getPublicKey()
  const shared = local.computeSecret(userPublic)
  const salt = randomBytes(16)
  const authInfo = Buffer.concat([Buffer.from('WebPush: info\0'), userPublic, localPublic])
  const ikm = hkdf(shared, authSecret, authInfo, 32)
  const contentKey = hkdf(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16)
  const nonce = hkdf(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12)
  const padded = Buffer.concat([options.payload, Buffer.from([0x02])])
  const cipher = createCipheriv('aes-128-gcm', contentKey, nonce)
  const ciphertext = Buffer.concat([cipher.update(padded), cipher.final(), cipher.getAuthTag()])
  const header = Buffer.alloc(16 + 4 + 1 + localPublic.length)
  salt.copy(header, 0)
  header.writeUInt32BE(RECORD_SIZE, 16)
  header[20] = localPublic.length
  localPublic.copy(header, 21)
  return Buffer.concat([header, ciphertext])
}

export function decryptWebPushPayload(options: {
  userPrivateKey: Buffer
  userPublicKey: Buffer
  authSecret: Buffer
  body: Buffer
}): Buffer {
  if (options.body.length < 16 + 4 + 1 + 65 + 16) {
    throw new Error('Push body is too short.')
  }
  const salt = options.body.subarray(0, 16)
  const idLen = options.body[20] ?? 0
  const keyStart = 21
  const localPublic = options.body.subarray(keyStart, keyStart + idLen)
  const ciphertext = options.body.subarray(keyStart + idLen)
  const local = createECDH('prime256v1')
  local.setPrivateKey(options.userPrivateKey)
  const shared = local.computeSecret(localPublic)
  const authInfo = Buffer.concat([Buffer.from('WebPush: info\0'), options.userPublicKey, localPublic])
  const ikm = hkdf(shared, options.authSecret, authInfo, 32)
  const contentKey = hkdf(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16)
  const nonce = hkdf(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12)
  const tag = ciphertext.subarray(ciphertext.length - 16)
  const data = ciphertext.subarray(0, ciphertext.length - 16)
  const decipher = createDecipheriv('aes-128-gcm', contentKey, nonce)
  decipher.setAuthTag(tag)
  const padded = Buffer.concat([decipher.update(data), decipher.final()])
  let end = padded.length
  while (end > 0 && padded[end - 1] === 0) end -= 1
  if (end === 0 || padded[end - 1] !== 0x02) throw new Error('Push padding is invalid.')
  return padded.subarray(0, end - 1)
}

export function createVapidAuthorization(options: {
  credentials: VapidCredentials
  endpoint: string
  now?: number
}): string {
  const audience = new URL(options.endpoint).origin
  const header = encodeBase64Url(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })))
  const payload = encodeBase64Url(
    Buffer.from(
      JSON.stringify({
        aud: audience,
        exp: Math.floor((options.now ?? Date.now()) / 1000) + VAPID_TTL_SECONDS,
        sub: options.credentials.subject,
      }),
    ),
  )
  const signingInput = `${header}.${payload}`
  const signature = sign('sha256', Buffer.from(signingInput), {
    key: vapidPrivateKey(options.credentials),
    dsaEncoding: 'ieee-p1363',
  })
  return `vapid t=${signingInput}.${encodeBase64Url(signature)}, k=${options.credentials.publicKey}`
}

export function redactPushEndpoint(value: string, endpoint?: string): string {
  const exact = endpoint?.trim()
  if (!exact) return value
  try {
    return value.split(exact).join(`https://${new URL(exact).host}/...`)
  } catch {
    return value.split(exact).join('https://push.example/...')
  }
}

function leaksSecret(value: string, secrets: readonly string[]): boolean {
  return secrets.some((secret) => secret !== '' && value.includes(secret))
}

export async function resolveVapidCredentials(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  tenantId?: string
  fallback?: Partial<VapidCredentials>
  includeEnv?: boolean
}): Promise<VapidCredentials | null> {
  const stored = await resolveProviderCredentials({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    tenantId: options.tenantId,
    provider: 'web-push',
    includeEnv: options.includeEnv,
  })
  const publicKey = trim(stored.NOTIVORA_VAPID_PUBLIC_KEY) || trim(options.fallback?.publicKey)
  const privateKey = trim(stored.NOTIVORA_VAPID_PRIVATE_KEY) || trim(options.fallback?.privateKey)
  const subject = trim(stored.NOTIVORA_VAPID_SUBJECT) || trim(options.fallback?.subject)
  if (!publicKey || !privateKey || !subject) return null
  if (!subject.startsWith('mailto:') || subject.length <= 'mailto:'.length) return null
  if (!uncompressedPublicKey(publicKey) || decodeBase64Url(privateKey).length !== 32) return null
  return { publicKey, privateKey, subject }
}

export async function requireVapidCredentials(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  tenantId?: string
  fallback?: Partial<VapidCredentials>
  includeEnv?: boolean
}): Promise<VapidCredentials> {
  const credentials = await resolveVapidCredentials(options)
  if (!credentials) {
    throw new NotivoraError('PROVIDER_NOT_CONFIGURED', 'Web Push is not configured for this install.')
  }
  return credentials
}

function parseKeys(metadataJson: string | null): PushSubscriptionKeys | null {
  if (!metadataJson) return null
  try {
    const parsed = JSON.parse(metadataJson) as { p256dh?: unknown; auth?: unknown }
    const p256dh = typeof parsed.p256dh === 'string' ? parsed.p256dh.trim() : ''
    const auth = typeof parsed.auth === 'string' ? parsed.auth.trim() : ''
    if (!p256dh || !auth) return null
    return { p256dh, auth }
  } catch {
    return null
  }
}

async function revokeGoneSubscription(options: { databaseUrl: string; id: string }): Promise<void> {
  await withDriver(options.databaseUrl, async (driver) => {
    if (!(await tableExists(driver, 'notivora_endpoints'))) return
    await driver.run(
      `UPDATE notivora_endpoints SET revoked_at = ? WHERE id = ? AND channel = 'web_push' AND revoked_at IS NULL`,
      [isoNow(), options.id],
    )
  })
}

export async function lookupPushSubscription(options: {
  databaseUrl: string
  subjectId: string
}): Promise<StoredPushSubscription | null> {
  return withDriverRead(options.databaseUrl, async (driver) => {
    if (!(await tableExists(driver, 'notivora_endpoints'))) return null
    const row = await driver.get<{ id: string; address: string; metadata_json: string | null }>(
      `SELECT id, address, metadata_json FROM notivora_endpoints
       WHERE scope = 'subject' AND subject_id = ? AND channel = 'web_push' AND revoked_at IS NULL
       ORDER BY id DESC`,
      [options.subjectId],
    )
    const endpoint = row?.address?.trim()
    const keys = parseKeys(row?.metadata_json ?? null)
    if (!row?.id || !endpoint || !endpoint.startsWith('https://') || !keys) return null
    return { id: row.id, endpoint, keys }
  })
}

async function readBody(response: Response): Promise<string> {
  try {
    return await response.text()
  } catch {
    return ''
  }
}

function errorCodeFromBody(body: string, secrets: readonly string[]): string {
  const trimmed = body.trim()
  if (!trimmed) return 'PROVIDER_REJECTED'
  if (leaksSecret(trimmed, secrets)) return 'PROVIDER_REJECTED'
  const redacted = redactPushEndpoint(trimmed, secrets[0])
  if (leaksSecret(redacted, secrets)) return 'PROVIDER_REJECTED'
  return redacted.length > 120 ? 'PROVIDER_REJECTED' : redacted
}

export async function postWebPush(options: {
  fetch: FetchLike
  credentials: VapidCredentials
  subscription: StoredPushSubscription
  title?: string
  body?: string
}): Promise<TransportResult> {
  const payload = Buffer.from(JSON.stringify({ title: options.title ?? '', body: options.body ?? '' }))
  let encrypted: Buffer
  try {
    encrypted = encryptWebPushPayload({
      userPublicKey: options.subscription.keys.p256dh,
      authSecret: options.subscription.keys.auth,
      payload,
    })
  } catch {
    return { retry: false, errorCode: 'INVALID_INPUT' }
  }
  const secrets = [
    options.subscription.endpoint,
    options.subscription.keys.auth,
    options.subscription.keys.p256dh,
    options.credentials.privateKey,
  ]
  let response: Response
  try {
    response = await options.fetch(options.subscription.endpoint, {
      method: 'POST',
      headers: {
        authorization: createVapidAuthorization({
          credentials: options.credentials,
          endpoint: options.subscription.endpoint,
        }),
        'content-encoding': 'aes128gcm',
        'content-type': 'application/octet-stream',
        ttl: '86400',
      },
      body: new Uint8Array(encrypted),
    })
  } catch {
    return { retry: true, errorCode: 'TRANSPORT_ERROR' }
  }
  if (response.status >= 200 && response.status < 300) {
    return { retry: false }
  }
  const body = await readBody(response)
  if (response.status === 404 || response.status === 410) {
    return { retry: false, errorCode: 'GONE' }
  }
  if (response.status === 429) return { retry: true, errorCode: 'HTTP_429' }
  if (response.status >= 400 && response.status < 500) {
    return { retry: false, errorCode: errorCodeFromBody(body, secrets) }
  }
  const code = `HTTP_${response.status}`
  return { retry: true, errorCode: leaksSecret(code, secrets) ? 'HTTP_5XX' : code }
}

export function createWebPushTransport(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  fetch?: FetchLike
  fallback?: Partial<VapidCredentials>
  includeEnv?: boolean
}): TransportAdapter {
  const fetchImpl = options.fetch ?? fetch
  return {
    async send(message: TransportMessage) {
      if (message.channel !== 'web_push') {
        return { retry: false, errorCode: 'NO_ADAPTER' }
      }
      const resolved = await resolveEffectiveFeatures({
        databaseUrl: options.databaseUrl,
        installFeatures: options.installFeatures,
        tenantId: message.tenantId,
      })
      if (!resolved.features.includes('web-push')) {
        return { retry: false, errorCode: 'NO_ADAPTER' }
      }
      const subscription = await lookupPushSubscription({
        databaseUrl: options.databaseUrl,
        subjectId: message.to.subjectId,
      })
      if (!subscription) return { retry: false, errorCode: 'ADDRESS_MISSING' }
      const credentials = await resolveVapidCredentials({
        databaseUrl: options.databaseUrl,
        installFeatures: options.installFeatures,
        tenantId: message.tenantId,
        fallback: options.fallback,
        includeEnv: options.includeEnv,
      })
      if (!credentials) {
        return { retry: false, errorCode: 'PROVIDER_NOT_CONFIGURED' }
      }
      const result = await postWebPush({
        fetch: fetchImpl,
        credentials,
        subscription,
        title: message.title,
        body: message.body,
      })
      if (result.errorCode === 'GONE') {
        await revokeGoneSubscription({
          databaseUrl: options.databaseUrl,
          id: subscription.id,
        })
      }
      return result
    },
  }
}
