import { createHmac, timingSafeEqual } from 'node:crypto'

const MAX_AGE_MS = 5 * 60 * 1000

export interface SvixHeaders {
  id: string
  timestamp: string
  signature: string
}

function decodeSecret(secret: string): Buffer {
  const trimmed = secret.trim()
  const raw = trimmed.startsWith('whsec_') ? trimmed.slice('whsec_'.length) : trimmed
  return Buffer.from(raw, 'base64')
}

function signaturesOf(header: string): string[] {
  return header
    .split(' ')
    .map((part) => part.trim())
    .filter((part) => part.startsWith('v1,'))
    .map((part) => part.slice(3))
}

function equalSignature(left: string, right: string): boolean {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

export function signSvixPayload(options: {
  secret: string
  id: string
  timestamp: string
  payload: string
}): string {
  const signed = `${options.id}.${options.timestamp}.${options.payload}`
  const digest = createHmac('sha256', decodeSecret(options.secret)).update(signed).digest('base64')
  return `v1,${digest}`
}

export function verifySvixSignature(options: {
  secret: string
  payload: string
  headers: SvixHeaders
  now: Date
}): boolean {
  const id = options.headers.id.trim()
  const timestamp = options.headers.timestamp.trim()
  const signature = options.headers.signature.trim()
  if (!id || !timestamp || !signature || !options.secret.trim()) return false
  const seconds = Number(timestamp)
  if (!Number.isFinite(seconds)) return false
  const ageMs = options.now.getTime() - seconds * 1000
  if (Math.abs(ageMs) > MAX_AGE_MS) return false
  const expected = signSvixPayload({
    secret: options.secret,
    id,
    timestamp,
    payload: options.payload,
  }).slice(3)
  return signaturesOf(signature).some((candidate) => equalSignature(candidate, expected))
}
