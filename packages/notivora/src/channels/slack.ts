import type { FeatureId } from '../features/ids.js'
import { resolveEffectiveFeatures } from '../runtime/secrets.js'
import { withDriverRead } from '../runtime/config-store.js'
import { tableExists } from '../storage/migrate.js'
import type { TransportActionLink, TransportAdapter, TransportMessage, TransportResult } from '../send/types.js'
import type { FetchLike } from './resend.js'

export const SLACK_WEBHOOK_REDACTED = 'https://hooks.slack.com/...'

const SLACK_URL_PATTERN = /https?:\/\/hooks\.slack\.com\/[^\s"'\\]+/gi

export function redactSlackWebhookUrl(value: string, storedUrl?: string): string {
  let next = value
  const exact = storedUrl?.trim()
  if (exact) next = next.split(exact).join(SLACK_WEBHOOK_REDACTED)
  return next.replace(SLACK_URL_PATTERN, SLACK_WEBHOOK_REDACTED)
}

function leaksWebhook(value: string, url: string): boolean {
  if (url !== '' && value.includes(url)) return true
  return /hooks\.slack\.com\/services\//i.test(value)
}

export async function lookupSlackWebhook(options: {
  databaseUrl: string
  tenantId?: string
}): Promise<string | null> {
  const tenantId = options.tenantId?.trim()
  return withDriverRead(options.databaseUrl, async (driver) => {
    if (!(await tableExists(driver, 'notivora_endpoints'))) return null
    const row = tenantId
      ? await driver.get<{ address: string }>(
          `SELECT address FROM notivora_endpoints
           WHERE scope = 'tenant' AND tenant_id = ? AND channel = 'slack' AND revoked_at IS NULL
           ORDER BY id DESC`,
          [tenantId],
        )
      : await driver.get<{ address: string }>(
          `SELECT address FROM notivora_endpoints
           WHERE scope = 'install' AND channel = 'slack' AND revoked_at IS NULL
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
  const redacted = redactSlackWebhookUrl(trimmed, url)
  if (leaksWebhook(redacted, url)) return 'PROVIDER_REJECTED'
  return redacted.length > 120 ? 'PROVIDER_REJECTED' : redacted
}

function slackPayload(text: string, links?: TransportActionLink[]): Record<string, unknown> {
  if (!links || links.length === 0) return { text }
  return {
    text,
    blocks: [
      { type: 'section', text: { type: 'mrkdwn', text } },
      {
        type: 'actions',
        elements: links.map((link) => ({
          type: 'button',
          text: { type: 'plain_text', text: link.label },
          url: link.url,
        })),
      },
    ],
  }
}

export async function postSlackMessage(options: {
  fetch: FetchLike
  url: string
  text: string
  actionLinks?: TransportActionLink[]
}): Promise<TransportResult> {
  let response: Response
  try {
    response = await options.fetch(options.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(slackPayload(options.text, options.actionLinks)),
    })
  } catch {
    return { retry: true, errorCode: 'TRANSPORT_ERROR' }
  }
  if (response.status >= 200 && response.status < 300) {
    return { retry: false }
  }
  const body = await readBody(response)
  if (response.status >= 400 && response.status < 500) {
    return { retry: false, errorCode: errorCodeFromBody(body, options.url) }
  }
  const code = `HTTP_${response.status}`
  return { retry: true, errorCode: leaksWebhook(code, options.url) ? 'HTTP_5XX' : code }
}

export function createSlackTransport(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  fetch?: FetchLike
}): TransportAdapter {
  const fetchImpl = options.fetch ?? fetch
  return {
    async send(message: TransportMessage) {
      if (message.channel !== 'slack') {
        return { retry: false, errorCode: 'NO_ADAPTER' }
      }
      const resolved = await resolveEffectiveFeatures({
        databaseUrl: options.databaseUrl,
        installFeatures: options.installFeatures,
        tenantId: message.tenantId,
      })
      if (!resolved.features.includes('slack')) {
        return { retry: false, errorCode: 'NO_ADAPTER' }
      }
      const url = await lookupSlackWebhook({
        databaseUrl: options.databaseUrl,
        tenantId: message.tenantId,
      })
      if (!url) return { retry: false, errorCode: 'ADDRESS_MISSING' }
      return postSlackMessage({
        fetch: fetchImpl,
        url,
        text: message.body ?? message.title ?? '',
        actionLinks: message.actionLinks,
      })
    },
  }
}
