import { createPublicKey, verify } from 'node:crypto'

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')

function publicKeyFromHex(hex: string) {
  const raw = Buffer.from(hex, 'hex')
  if (raw.length !== 32) return null
  return createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, raw]),
    format: 'der',
    type: 'spki',
  })
}

export function verifyDiscordSignature(options: {
  publicKey: string
  timestamp: string
  rawBody: string
  signature: string
}): boolean {
  if (!options.publicKey || !options.timestamp || !options.signature) return false
  try {
    const key = publicKeyFromHex(options.publicKey.trim())
    if (!key) return false
    const signature = Buffer.from(options.signature, 'hex')
    if (signature.length !== 64) return false
    return verify(null, Buffer.from(`${options.timestamp}${options.rawBody}`), key, signature)
  } catch {
    return false
  }
}
