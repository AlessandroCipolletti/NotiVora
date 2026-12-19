import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { NotivoraError } from '../errors.js'

const VERSION = 'v1'

function keyFromSecret(secret: string): Buffer {
  return createHash('sha256').update(secret, 'utf8').digest()
}

export function readConfigSecret(explicit?: string): string | undefined {
  const value = explicit ?? process.env.NOTIVORA_CONFIG_SECRET
  return value && value.length > 0 ? value : undefined
}

export function requireConfigSecret(explicit?: string): string {
  const secret = readConfigSecret(explicit)
  if (!secret) {
    throw new NotivoraError(
      'CONFIG_SECRET_MISSING',
      'NOTIVORA_CONFIG_SECRET is required to store a provider secret through the API.',
    )
  }
  return secret
}

export function secretAad(scope: string, tenantId: string, provider: string): string {
  return `${scope}\0${tenantId}\0${provider}`
}

export function encryptSecretRecord(record: Record<string, string>, secret: string, aad: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', keyFromSecret(secret), iv)
  cipher.setAAD(Buffer.from(aad, 'utf8'))
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(record), 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `${VERSION}.${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`
}

export function decryptSecretRecord(ciphertext: string, secret: string, aad: string): Record<string, string> {
  const [version, ivPart, tagPart, dataPart] = ciphertext.split('.')
  if (version !== VERSION || !ivPart || !tagPart || !dataPart) {
    throw new NotivoraError('CONFIG_SECRET_INVALID', 'Stored provider secret could not be read.')
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', keyFromSecret(secret), Buffer.from(ivPart, 'base64url'))
    decipher.setAAD(Buffer.from(aad, 'utf8'))
    decipher.setAuthTag(Buffer.from(tagPart, 'base64url'))
    const decrypted = Buffer.concat([decipher.update(Buffer.from(dataPart, 'base64url')), decipher.final()])
    const parsed = JSON.parse(decrypted.toString('utf8')) as unknown
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('invalid record')
    }
    const record: Record<string, string> = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'string') record[key] = value
    }
    return record
  } catch (error) {
    if (error instanceof NotivoraError) throw error
    throw new NotivoraError('CONFIG_SECRET_INVALID', 'Stored provider secret could not be read.')
  }
}
