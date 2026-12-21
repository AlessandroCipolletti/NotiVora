import type { FeatureId } from '../features/ids.js'
import { resolveEffectiveFeatures } from '../runtime/secrets.js'
import { withDriverRead } from '../runtime/config-store.js'
import { tableExists } from '../storage/migrate.js'
import type { TransportActionLink, TransportAdapter, TransportMessage, TransportResult } from '../send/types.js'
import type { FetchLike } from './resend.js'

export const DISCORD_WEBHOOK_REDACTED = 'https://discord.com/api/webhooks/...'

const DISCORD_URL_PATTERN =
  /https?:\/\/(?:(?:canary|ptb)\.)?discord(?:app)?\.com\/api\/webhooks\/[^\s"'\\]+/gi

export function redactDiscordWebhookUrl(value: string, storedUrl?: string): string {
  let next = value
  const exact = storedUrl?.trim()
  if (exact) next = next.split(exact).join(DISCORD_WEBHOOK_REDACTED)
  return next.replace(DISCORD_URL_PATTERN, DISCORD_WEBHOOK_REDACTED)
}

function leaksWebhook(value: string, url: string): boolean {
  if (url !== '' && value.includes(url)) return true
  return /discord(?:app)?\.com\/api\/webhooks\//i.test(value)
}

export async function lookupDiscordWebhook(options: {
  databaseUrl: string
  tenantId?: string
}): Promise<string | null> {
  const tenantId = options.tenantId?.trim()
  return withDriverRead(options.databaseUrl, async (driver) => {
    if (!(await tableExists(driver, 'notivora_endpoints'))) return null
    const row = tenantId
      ? await driver.get<{ address: string }>(
          `SELECT address FROM notivora_endpoints
           WHERE scope = 'tenant' AND tenant_id = ? AND channel = 'discord' AND revoked_at IS NULL
           ORDER BY id DESC`,
          [tenantId],
        )
      : await driver.get<{ address: string }>(
          `SELECT address FROM notivora_endpoints
           WHERE scope = 'install' AND channel = 'discord' AND revoked_at IS NULL
           ORDER BY id DESC`,
        )
    const url = row?.address?.trim()
    if (!url || !url.startsWith('https://')) return null
    return url
  })
}

async function readBody(response: Response): Promise<string> {
  try {
    return await response.text()
  } catch {
    return ''
  }
}

function errorCodeFromBody(body: string, url: string): string {
  const trimmed = body.trim()
  if (!trimmed) return 'PROVIDER_REJECTED'
  if (leaksWebhook(trimmed, url)) return 'PROVIDER_REJECTED'
  const redacted = redactDiscordWebhookUrl(trimmed, url)
  if (leaksWebhook(redacted, url)) return 'PROVIDER_REJECTED'
  return redacted.length > 120 ? 'PROVIDER_REJECTED' : redacted
}

export function discordWebhookPostUrl(url: string): string {
  const parsed = new URL(url)
  parsed.searchParams.set('wait', 'true')
  return parsed.toString()
}

function discordPayload(text: string, links?: TransportActionLink[]): Record<string, unknown> {
  if (!links || links.length === 0) return { content: text }
  return {
    content: text,
    components: [
      {
        type: 1,
        components: links.map((link) => ({
          type: 2,
          style: 5,
          label: link.label,
          url: link.url,
        })),
      },
    ],
  }
}

export async function postDiscordMessage(options: {
  fetch: FetchLike
  url: string
  text: string
  actionLinks?: TransportActionLink[]
}): Promise<TransportResult> {
  let response: Response
  try {
    response = await options.fetch(discordWebhookPostUrl(options.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(discordPayload(options.text, options.actionLinks)),
    })
  } catch {
    return { retry: true, errorCode: 'TRANSPORT_ERROR' }
  }
  if (response.status >= 200 && response.status < 300) {
    let providerMessageId: string | undefined
    try {
      const parsed = (await response.clone().json()) as { id?: unknown }
      if (typeof parsed.id === 'string' && parsed.id.trim() !== '') providerMessageId = parsed.id.trim()
    } catch {
      providerMessageId = undefined
    }
    return { retry: false, ...(providerMessageId ? { providerMessageId } : {}) }
  }
  const body = await readBody(response)
  if (response.status >= 400 && response.status < 500) {
    return { retry: false, errorCode: errorCodeFromBody(body, options.url) }
  }
  const code = `HTTP_${response.status}`
  return { retry: true, errorCode: leaksWebhook(code, options.url) ? 'HTTP_5XX' : code }
}

export function createDiscordTransport(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  fetch?: FetchLike
}): TransportAdapter {
  const fetchImpl = options.fetch ?? fetch
  return {
    async send(message: TransportMessage) {
      if (message.channel !== 'discord') {
        return { retry: false, errorCode: 'NO_ADAPTER' }
      }
      const resolved = await resolveEffectiveFeatures({
        databaseUrl: options.databaseUrl,
        installFeatures: options.installFeatures,
        tenantId: message.tenantId,
      })
      if (!resolved.features.includes('discord')) {
        return { retry: false, errorCode: 'NO_ADAPTER' }
      }
      const url = await lookupDiscordWebhook({
        databaseUrl: options.databaseUrl,
        tenantId: message.tenantId,
      })
      if (!url) return { retry: false, errorCode: 'ADDRESS_MISSING' }
      return postDiscordMessage({
        fetch: fetchImpl,
        url,
        text: message.body ?? message.title ?? '',
        actionLinks: message.actionLinks,
      })
    },
  }
}
