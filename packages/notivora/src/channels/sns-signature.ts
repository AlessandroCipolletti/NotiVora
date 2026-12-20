import { createVerify } from 'node:crypto'
import type { FetchLike } from './resend.js'

export type SnsVerifier = (message: Record<string, unknown>) => Promise<boolean> | boolean

const CERT_HOST = /^sns\.[a-z0-9-]+\.amazonaws\.com$/i

export function isAllowedSnsCertUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return (
      url.protocol === 'https:' &&
      CERT_HOST.test(url.hostname) &&
      url.username === '' &&
      url.password === '' &&
      (url.port === '' || url.port === '443')
    )
  } catch {
    return false
  }
}

function field(message: Record<string, unknown>, name: string): string {
  const value = message[name]
  return typeof value === 'string' ? value : ''
}

export function snsStringToSign(message: Record<string, unknown>): string {
  const type = field(message, 'Type')
  const pairs: Array<[string, string]> = []
  if (type === 'Notification') {
    pairs.push(['Message', field(message, 'Message')])
    pairs.push(['MessageId', field(message, 'MessageId')])
    if (typeof message.Subject === 'string') pairs.push(['Subject', message.Subject])
    pairs.push(['Timestamp', field(message, 'Timestamp')])
    pairs.push(['TopicArn', field(message, 'TopicArn')])
    pairs.push(['Type', type])
  } else if (type === 'SubscriptionConfirmation' || type === 'UnsubscribeConfirmation') {
    pairs.push(['Message', field(message, 'Message')])
    pairs.push(['MessageId', field(message, 'MessageId')])
    pairs.push(['SubscribeURL', field(message, 'SubscribeURL')])
    pairs.push(['Timestamp', field(message, 'Timestamp')])
    pairs.push(['Token', field(message, 'Token')])
    pairs.push(['TopicArn', field(message, 'TopicArn')])
    pairs.push(['Type', type])
  }
  return pairs.map(([key, value]) => `${key}\n${value}\n`).join('')
}

export async function verifySnsSignature(options: {
  message: Record<string, unknown>
  fetch?: FetchLike
  verifier?: SnsVerifier
}): Promise<boolean> {
  const certUrl = field(options.message, 'SigningCertURL')
  if (!isAllowedSnsCertUrl(certUrl)) return false
  if (options.verifier) return Boolean(await options.verifier(options.message))
  const signature = field(options.message, 'Signature')
  const version = field(options.message, 'SignatureVersion') || '1'
  if (!signature || (version !== '1' && version !== '2')) return false
  const canonical = snsStringToSign(options.message)
  if (!canonical) return false
  const fetchImpl = options.fetch ?? fetch
  let pem = ''
  try {
    const response = await fetchImpl(certUrl, { method: 'GET', redirect: 'error' })
    if (!response.ok) return false
    pem = await response.text()
  } catch {
    return false
  }
  if (!pem.includes('BEGIN CERTIFICATE') && !pem.includes('BEGIN PUBLIC KEY')) return false
  try {
    const verifier = createVerify(version === '2' ? 'RSA-SHA256' : 'RSA-SHA1')
    verifier.update(canonical, 'utf8')
    verifier.end()
    return verifier.verify(pem, signature, 'base64')
  } catch {
    return false
  }
}
