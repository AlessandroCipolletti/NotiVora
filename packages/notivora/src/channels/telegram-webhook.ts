import { randomUUID, timingSafeEqual } from 'node:crypto'
import { isoNow, systemClock, type Clock } from '../clock.js'
import type { FeatureId } from '../features/ids.js'
import { listTenantOverrides, withDriver } from '../runtime/config-store.js'
import { resolveEffectiveFeatures } from '../runtime/secrets.js'
import { tableExists } from '../storage/migrate.js'
import { hashLinkCode } from '../links.js'
import { resolveTelegramInstallWebhookSecret, type TelegramCredentials } from './telegram.js'

export interface TelegramWebhookResult {
  status: number
  body: Record<string, unknown>
}

function secretsEqual(left: string, right: string): boolean {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

function startCode(text: string): string | null {
  const trimmed = text.trim()
  const match = trimmed.match(/^\/start(?:@\S+)?(?:\s+(.+))?$/)
  const code = match?.[1]?.trim()
  return code ? code : null
}

function chatIdOf(payload: unknown): string | null {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return null
  const message = (payload as { message?: { chat?: { id?: unknown }; text?: unknown } }).message
  const id = message?.chat?.id
  if (typeof id === 'number' && Number.isFinite(id)) return String(id)
  if (typeof id === 'string' && id.trim() !== '') return id.trim()
  return null
}

function chatObjectSlice(rawBody: string): string | null {
  const key = /"chat"\s*:\s*\{/.exec(rawBody)
  if (!key || key.index === undefined) return null
  let depth = 1
  let inString = false
  let escape = false
  const start = key.index + key[0].length
  for (let i = start; i < rawBody.length; i += 1) {
    const ch = rawBody[i]
    if (inString) {
      if (escape) escape = false
      else if (ch === '\\') escape = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    else if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) return rawBody.slice(start, i)
    }
  }
  return null
}

export function chatIdFromRaw(rawBody: string): string | null {
  const object = chatObjectSlice(rawBody)
  if (!object) return null
  const match = object.match(/"id"\s*:\s*(?:"(-?\d+)"|(-?\d+))/)
  const value = match?.[1] ?? match?.[2]
  return value ? value : null
}

function textOf(payload: unknown): string {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return ''
  const text = (payload as { message?: { text?: unknown } }).message?.text
  return typeof text === 'string' ? text : ''
}

export async function isTelegramWebhookEnabled(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
}): Promise<boolean> {
  const install = await resolveEffectiveFeatures({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
  })
  if (install.features.includes('telegram')) return true
  return withDriver(options.databaseUrl, async (driver) => {
    if (!(await tableExists(driver, 'notivora_feature_config'))) return false
    const tenants = await listTenantOverrides(driver)
    for (const tenantId of tenants) {
      const resolved = await resolveEffectiveFeatures({
        databaseUrl: options.databaseUrl,
        installFeatures: options.installFeatures,
        tenantId,
      })
      if (resolved.features.includes('telegram')) return true
    }
    return false
  })
}

export async function handleTelegramWebhook(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  rawBody: string
  headers: Headers
  clock?: Clock
  fallback?: Partial<TelegramCredentials>
  includeEnv?: boolean
}): Promise<TelegramWebhookResult> {
  const expected = await resolveTelegramInstallWebhookSecret({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    fallback: options.fallback?.webhookSecret,
    includeEnv: options.includeEnv,
  })
  const provided = options.headers.get('x-telegram-bot-api-secret-token')?.trim() ?? ''
  if (!expected || !provided || !secretsEqual(provided, expected)) {
    return { status: 401, body: { code: 'INBOUND_SIGNATURE_INVALID' } }
  }

  let payload: unknown
  try {
    payload = options.rawBody ? (JSON.parse(options.rawBody) as unknown) : null
  } catch {
    return { status: 200, body: { ok: true } }
  }

  const code = startCode(textOf(payload))
  const chatId = chatIdFromRaw(options.rawBody) ?? chatIdOf(payload)
  if (!code || !chatId) return { status: 200, body: { ok: true } }

  const clock = options.clock ?? systemClock
  const now = isoNow(clock)
  await withDriver(options.databaseUrl, async (driver) => {
    if (!(await tableExists(driver, 'notivora_link_tokens')) || !(await tableExists(driver, 'notivora_endpoints'))) {
      return
    }
    await driver.transaction(async (tx) => {
      const token = await tx.get<{ subject_id: string; expires_at: string; consumed_at: string | null }>(
        `SELECT subject_id, expires_at, consumed_at FROM notivora_link_tokens
         WHERE token_hash = ? AND channel = 'telegram'`,
        [hashLinkCode(code)],
      )
      if (!token || token.consumed_at || token.expires_at <= now) return
      const consumed = await tx.run(
        `UPDATE notivora_link_tokens SET consumed_at = ? WHERE token_hash = ? AND consumed_at IS NULL`,
        [now, hashLinkCode(code)],
      )
      if (consumed.changes === 0) return
      await tx.run(
        `UPDATE notivora_endpoints SET revoked_at = ?
         WHERE scope = 'subject' AND subject_id = ? AND channel = 'telegram' AND revoked_at IS NULL`,
        [now, token.subject_id],
      )
      await tx.run(
        `INSERT INTO notivora_endpoints (id, scope, subject_id, tenant_id, channel, address, metadata_json, revoked_at, session_expires_at)
         VALUES (?, 'subject', ?, NULL, 'telegram', ?, NULL, NULL, NULL)`,
        [randomUUID(), token.subject_id, chatId],
      )
    })
  })
  return { status: 200, body: { ok: true } }
}
