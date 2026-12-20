import type { FeatureId } from '../features/ids.js'
import type { ProviderId } from '../runtime/providers.js'
import { resolveProviderCredentials } from '../runtime/secrets.js'

export async function readTenantOnlySecrets(options: {
  databaseUrl: string
  tenantId: string
  provider: ProviderId
  installFeatures?: FeatureId[]
}): Promise<Record<string, string>> {
  return resolveProviderCredentials({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures ?? [],
    tenantId: options.tenantId,
    provider: options.provider,
    includeEnv: false,
    tenantOnly: true,
  })
}

export function tenantNotificationSql(notificationExpr: string, tenantId?: string): { sql: string; params: string[] } {
  if (!tenantId) return { sql: '', params: [] }
  return {
    sql: ` AND ${notificationExpr} IN (SELECT id FROM notivora_notifications WHERE tenant_id = ?)`,
    params: [tenantId],
  }
}

export function workspaceWebhookUrl(options: {
  publicBaseUrl?: string
  prefix?: string
  provider: string
  tenantId: string
}): string {
  const prefix = options.prefix && options.prefix.length > 0 ? options.prefix : '/notivora'
  const withSlash = prefix.startsWith('/') ? prefix : `/${prefix}`
  const normalized = withSlash.length > 1 && withSlash.endsWith('/') ? withSlash.slice(0, -1) : withSlash
  const path = `${normalized}/webhooks/${options.provider}/${encodeURIComponent(options.tenantId)}`
  const base = options.publicBaseUrl?.trim().replace(/\/$/, '') ?? ''
  return base ? `${base}${path}` : path
}
