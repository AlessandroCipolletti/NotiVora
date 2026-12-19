import { createHash, randomBytes } from 'node:crypto'
import { systemClock, type Clock } from './clock.js'
import { NotivoraError } from './errors.js'
import type { FeatureId } from './features/ids.js'
import { resolveTelegramCredentials, type TelegramCredentials } from './channels/telegram.js'
import { withDriver } from './runtime/config-store.js'
import { resolveEffectiveFeatures } from './runtime/secrets.js'
import { tableExists } from './storage/migrate.js'

const LINK_TTL_MS = 15 * 60 * 1000

export interface LinksApi {
  create(input: { subjectId: string; channel: string; tenantId?: string }): Promise<{ url: string; expiresAt: string }>
}

export function hashLinkCode(code: string): string {
  return createHash('sha256').update(code).digest('hex')
}

function shortCode(): string {
  return randomBytes(16).toString('base64url')
}

function botUsername(value: string): string {
  const username = value.replace(/^@/, '').trim()
  return /^[A-Za-z0-9_]{5,32}$/.test(username) ? username : ''
}

export function createLinks(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  clock?: Clock
  telegramFallback?: Partial<TelegramCredentials>
  telegramIncludeEnv?: boolean
}): LinksApi {
  const clock = options.clock ?? systemClock
  return {
    async create(input) {
      const subjectId = input.subjectId.trim()
      const channel = input.channel.trim()
      if (!subjectId) throw new NotivoraError('INVALID_INPUT', 'subjectId is required.')
      if (channel !== 'telegram') {
        throw new NotivoraError('INVALID_INPUT', 'channel must be telegram.')
      }
      const resolved = await resolveEffectiveFeatures({
        databaseUrl: options.databaseUrl,
        installFeatures: options.installFeatures,
        tenantId: input.tenantId,
      })
      if (!resolved.features.includes('telegram')) {
        throw new NotivoraError('FEATURE_NOT_ENABLED', 'Feature "telegram" is not enabled.')
      }
      const credentials = await resolveTelegramCredentials({
        databaseUrl: options.databaseUrl,
        installFeatures: options.installFeatures,
        tenantId: input.tenantId,
        fallback: options.telegramFallback,
        includeEnv: options.telegramIncludeEnv,
      })
      const username = botUsername(credentials?.botUsername ?? '')
      if (!credentials || !username) {
        throw new NotivoraError('PROVIDER_NOT_CONFIGURED', 'Telegram is not configured for this workspace.')
      }
      const code = shortCode()
      const expiresAt = new Date(clock.now().getTime() + LINK_TTL_MS).toISOString()
      await withDriver(options.databaseUrl, async (driver) => {
        if (!(await tableExists(driver, 'notivora_link_tokens'))) {
          throw new NotivoraError('FEATURE_NOT_ENABLED', 'Feature "telegram" is not enabled.')
        }
        await driver.run(
          `INSERT INTO notivora_link_tokens (token_hash, subject_id, channel, expires_at, consumed_at)
           VALUES (?, ?, 'telegram', ?, NULL)`,
          [hashLinkCode(code), subjectId, expiresAt],
        )
      })
      return {
        url: `https://t.me/${username}?start=${encodeURIComponent(code)}`,
        expiresAt,
      }
    },
  }
}