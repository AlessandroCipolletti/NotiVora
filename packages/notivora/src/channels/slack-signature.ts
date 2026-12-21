import { createHmac, timingSafeEqual } from 'node:crypto'

const MAX_SKEW_SECONDS = 60 * 5

export function signSlackRequest(options: {
  signingSecret: string
  timestamp: string
  rawBody: string
}): string {
  const digest = createHmac('sha256', options.signingSecret)
    .update(`v0:${options.timestamp}:${options.rawBody}`, 'utf8')
    .digest('hex')
  return `v0=${digest}`
}

export function verifySlackSignature(options: {
  signingSecret: string
  timestamp: string
  rawBody: string
  signature: string
  nowSeconds?: number
}): boolean {
  if (!options.signingSecret || !options.timestamp || !options.signature) return false
  const timestamp = Number(options.timestamp)
  if (!Number.isFinite(timestamp)) return false
  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000)
  if (Math.abs(now - timestamp) > MAX_SKEW_SECONDS) return false
  const expected = signSlackRequest({
    signingSecret: options.signingSecret,
    timestamp: options.timestamp,
    rawBody: options.rawBody,
  })
  const left = Buffer.from(expected)
  const right = Buffer.from(options.signature)
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}
