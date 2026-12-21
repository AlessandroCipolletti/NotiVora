import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

function base64url(value: Buffer | string): string {
  const buffer = typeof value === 'string' ? Buffer.from(value) : value
  return buffer.toString('base64url')
}

function decodeBase64url(value: string): Buffer {
  return Buffer.from(value, 'base64url')
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

export function vonagePayloadHash(rawBody: string): string {
  return createHash('sha256').update(rawBody, 'utf8').digest('hex')
}

export function signVonageRequest(options: { apiSecret: string; rawBody: string; nowSeconds?: number }): string {
  const header = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const payload = base64url(
    JSON.stringify({
      iat: options.nowSeconds ?? Math.floor(Date.now() / 1000),
      jti: 'notivora-vonage-test',
      payload_hash: vonagePayloadHash(options.rawBody),
    }),
  )
  const signature = createHmac('sha256', options.apiSecret).update(`${header}.${payload}`).digest()
  return `${header}.${payload}.${base64url(signature)}`
}

export function verifyVonageSignature(options: {
  apiSecret: string
  rawBody: string
  authorization: string
}): boolean {
  if (!options.apiSecret) return false
  const token = options.authorization.replace(/^Bearer\s+/i, '').trim()
  const parts = token.split('.')
  if (parts.length !== 3) return false
  const [header, payload, signature] = parts
  if (!header || !payload || !signature) return false
  const expected = createHmac('sha256', options.apiSecret).update(`${header}.${payload}`).digest()
  let actual: Buffer
  try {
    actual = decodeBase64url(signature)
  } catch {
    return false
  }
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return false
  try {
    const parsed = JSON.parse(decodeBase64url(payload).toString('utf8')) as { payload_hash?: unknown }
    if (typeof parsed.payload_hash !== 'string') return false
    return safeEqual(parsed.payload_hash, vonagePayloadHash(options.rawBody))
  } catch {
    return false
  }
}

export function parseVonageInbound(rawBody: string): Record<string, string> {
  const trimmed = rawBody.trim()
  if (!trimmed) return {}
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
      const params: Record<string, string> = {}
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof value === 'string' || typeof value === 'number') params[key] = String(value)
      }
      return params
    } catch {
      return {}
    }
  }
  const params: Record<string, string> = {}
  const search = new URLSearchParams(rawBody)
  for (const [key, value] of search.entries()) params[key] = value
  return params
}
