import { createHmac, timingSafeEqual } from 'node:crypto'

export function twilioSignaturePayload(url: string, params: Record<string, string>): string {
  const keys = Object.keys(params).sort()
  let payload = url
  for (const key of keys) payload += `${key}${params[key] ?? ''}`
  return payload
}

export function signTwilioRequest(options: {
  authToken: string
  url: string
  params: Record<string, string>
}): string {
  return createHmac('sha1', options.authToken).update(twilioSignaturePayload(options.url, options.params), 'utf8').digest('base64')
}

export function verifyTwilioSignature(options: {
  authToken: string
  url: string
  params: Record<string, string>
  signature: string
}): boolean {
  if (!options.authToken || !options.signature) return false
  const expected = signTwilioRequest({
    authToken: options.authToken,
    url: options.url,
    params: options.params,
  })
  const left = Buffer.from(expected)
  const right = Buffer.from(options.signature)
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

export function parseTwilioForm(rawBody: string): Record<string, string> {
  const params: Record<string, string> = {}
  const search = new URLSearchParams(rawBody)
  for (const [key, value] of search.entries()) params[key] = value
  return params
}
