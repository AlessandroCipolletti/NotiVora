import { randomUUID, timingSafeEqual } from 'node:crypto'
import { isoNow, systemClock, type Clock } from '../clock.js'
import type { FeatureId } from '../features/ids.js'
import type { OnReply, ReplyEvent } from '../replies.js'
import { listTenantOverrides, withDriver } from '../runtime/config-store.js'
import { resolveEffectiveFeatures } from '../runtime/secrets.js'
import { tableExists } from '../storage/migrate.js'
import { hashLinkCode } from '../links.js'
import {
  lookupTelegramSubject,
  storeTelegramInbound,
  telegramReplyContent,
  telegramUpdateId,
} from './telegram-inbound.js'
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

function isStartCommand(text: string): boolean {
  return /^\/start(?:@\S+)?(?:\s|$)/.test(text.trim())
}

function chatIdOf(payload: unknown): string | null {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return null
  const message = (payload as { message?: { chat?: { id?: unknown }; text?: unknown } }).message
  const id = message?.chat?.id
  if (typeof id === 'number' && Number.isFinite(id)) return String(id)
  if (typeof id === 'string' && id.trim() !== '') return id.trim()
  return null
}

function skipJsonString(raw: string, start: number): number {
  let escape = false
  for (let i = start + 1; i < raw.length; i += 1) {
    const ch = raw[i]
    if (escape) {
      escape = false
      continue
    }
    if (ch === '\\') {
      escape = true
      continue
    }
    if (ch === '"') return i
  }
  return raw.length - 1
}

function objectInnerFrom(raw: string, braceIndex: number): string | null {
  if (raw[braceIndex] !== '{') return null
  let depth = 1
  let inString = false
  let escape = false
  for (let i = braceIndex + 1; i < raw.length; i += 1) {
    const ch = raw[i]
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
      if (depth === 0) return raw.slice(braceIndex + 1, i)
    }
  }
  return null
}

function topLevelObject(inner: string, key: string): string | null {
  let depth = 0
  let inString = false
  let escape = false
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i]
    if (inString) {
      if (escape) escape = false
      else if (ch === '\\') escape = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      if (depth === 0) {
        const end = skipJsonString(inner, i)
        const name = inner.slice(i + 1, end)
        let cursor = end + 1
        while (cursor < inner.length && /\s/.test(inner[cursor] ?? '')) cursor += 1
        if (name === key && inner[cursor] === ':') {
          cursor += 1
          while (cursor < inner.length && /\s/.test(inner[cursor] ?? '')) cursor += 1
          if (inner[cursor] === '{') return objectInnerFrom(inner, cursor)
        }
        i = end
        continue
      }
      inString = true
      continue
    }
    if (ch === '{' || ch === '[') depth += 1
    else if (ch === '}' || ch === ']') depth -= 1
  }
  return null
}

function chatIdFromObject(inner: string): string | null {
  const match = inner.match(/"id"\s*:\s*(?:"(-?\d+)"|(-?\d+))/)
  const value = match?.[1] ?? match?.[2]
  return value ? value : null
}

export function chatIdFromRaw(rawBody: string): string | null {
  const trimmed = rawBody.trim()
  const root = trimmed.startsWith('{') && trimmed.endsWith('}') ? trimmed.slice(1, -1) : trimmed
  const message = topLevelObject(root, 'message')
  if (!message) return null
  const chat = topLevelObject(message, 'chat')
  return chat ? chatIdFromObject(chat) : null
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

function isUniqueConflict(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /unique|duplicate/i.test(message)
}

async function repliesSelected(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
}): Promise<boolean> {
  const install = await resolveEffectiveFeatures({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
  })
  if (install.features.includes('replies')) return true
  return withDriver(options.databaseUrl, async (driver) => {
    if (!(await tableExists(driver, 'notivora_feature_config'))) return false
    const tenants = await listTenantOverrides(driver)
    for (const tenantId of tenants) {
      const resolved = await resolveEffectiveFeatures({
        databaseUrl: options.databaseUrl,
        installFeatures: options.installFeatures,
        tenantId,
      })
      if (resolved.features.includes('replies')) return true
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
  onReply?: OnReply
  tenantId?: string
}): Promise<TelegramWebhookResult> {
  const expected = await resolveTelegramInstallWebhookSecret({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    tenantId: options.tenantId,
    tenantOnly: options.tenantId !== undefined,
    fallback: options.tenantId !== undefined ? undefined : options.fallback?.webhookSecret,
    includeEnv: options.tenantId !== undefined ? false : options.includeEnv,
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

  const text = textOf(payload)
  const code = startCode(text)
  const chatId = chatIdFromRaw(options.rawBody) ?? chatIdOf(payload)
  const clock = options.clock ?? systemClock
  const now = isoNow(clock)

  if (isStartCommand(text)) {
    if (!code || !chatId) return { status: 200, body: { ok: true } }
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

  if (!chatId || !telegramReplyContent(payload)) return { status: 200, body: { ok: true } }
  const correlate = await repliesSelected({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
  })
  if (!correlate) return { status: 200, body: { ok: true } }

  const eventId = telegramUpdateId(payload)
  if (!eventId) return { status: 200, body: { ok: true } }

  let reply: ReplyEvent | undefined
  let notify = false
  let duplicate = false
  await withDriver(options.databaseUrl, async (driver) => {
    try {
      await driver.transaction(async (tx) => {
        if (!(await lookupTelegramSubject(tx, chatId))) return
        await tx.run(
          `INSERT INTO notivora_provider_events (provider, event_id, received_at) VALUES ('telegram', ?, ?)`,
          [eventId, now],
        )
        const stored = await storeTelegramInbound({
          driver: tx,
          payload,
          chatId,
          eventId,
          now,
          tenantId: options.tenantId,
        })
        if (!stored) return
        reply = stored.event
        notify = stored.notify
      })
    } catch (error) {
      if (!isUniqueConflict(error)) throw error
      duplicate = true
    }
  })
  if (reply && notify && !duplicate && options.onReply) {
    try {
      await options.onReply(reply)
    } catch {
      // The inbound row stays. The host callback must be idempotent.
    }
  }
  return { status: 200, body: { ok: true } }
}
