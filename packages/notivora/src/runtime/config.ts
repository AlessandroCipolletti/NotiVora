import { NotivoraError } from '../errors.js'
import { resolveAvailableSelection, resolveFeatureSelection, type FeatureId } from '../features/registry.js'
import { migrate, migrateResolved } from '../storage/migrate.js'
import { removedChannels } from './channels.js'
import {
  cancelQueuedDeliveries,
  INSTALL_TENANT,
  listTenantOverrides,
  withDriver,
  writeFeatureConfig,
  type ConfigSource,
} from './config-store.js'
import { isProviderId, type ProviderId } from './providers.js'
import { assertSecretValues } from './secret-store.js'
import {
  clearProviderSecret,
  listProviderStatus,
  readAvailableFeatures,
  resolveAvailableFeatures,
  resolveEffectiveFeatures,
  setProviderSecret,
  type ProviderStatus,
} from './secrets.js'
import { workspaceWebhookUrl } from '../channels/tenant-webhook.js'

export interface ConfigGetResult {
  features: FeatureId[]
  availableFeatures: FeatureId[]
  source: ConfigSource
  providers: ProviderStatus[]
  webhookUrls?: Record<string, string>
}

export interface RuntimeConfigApi {
  get(input?: { tenantId?: string }): Promise<ConfigGetResult>
  setFeatures(input: { tenantId?: string; features: string | readonly string[]; actorSubjectId: string }): Promise<ConfigGetResult>
  setAvailableFeatures(input: { features: string | readonly string[]; actorSubjectId: string }): Promise<ConfigGetResult>
  setSecret(input: {
    tenantId?: string
    provider: string
    values: Record<string, string>
    actorSubjectId: string
  }): Promise<ConfigGetResult>
  clearSecret(input: { tenantId?: string; provider: string; actorSubjectId: string }): Promise<ConfigGetResult>
}

function requireProvider(provider: string): ProviderId {
  if (!isProviderId(provider)) {
    throw new NotivoraError('UNKNOWN_PROVIDER', `Unknown provider "${provider}".`)
  }
  return provider
}

function assertSubset(features: readonly FeatureId[], catalog: readonly FeatureId[] | null): void {
  if (!catalog) return
  const blocked = features.filter((id) => !catalog.includes(id))
  if (blocked.length === 0) return
  throw new NotivoraError(
    'FEATURE_NOT_AVAILABLE',
    `Feature "${blocked[0]}" is not available on this install. The platform catalog is the allowlist.`,
  )
}

function webhookUrlsFor(features: readonly FeatureId[], tenantId: string, options: {
  publicBaseUrl?: string
  httpPrefix?: string
}): Record<string, string> {
  const urls: Record<string, string> = {}
  const add = (provider: string) => {
    urls[provider] = workspaceWebhookUrl({
      publicBaseUrl: options.publicBaseUrl,
      prefix: options.httpPrefix,
      provider,
      tenantId,
    })
  }
  if (features.includes('resend')) add('resend')
  if (features.includes('ses')) add('ses')
  if (features.includes('twilio-sms') || features.includes('twilio-whatsapp')) add('twilio')
  if (features.includes('telegram')) add('telegram')
  if (features.includes('vonage-sms')) add('vonage')
  if (features.includes('slack')) add('slack')
  if (features.includes('discord')) add('discord')
  return urls
}

export function createRuntimeConfig(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  publicBaseUrl?: string
  httpPrefix?: string
}): RuntimeConfigApi {
  async function resolve(tenantId?: string): Promise<ConfigGetResult> {
    const resolved = await resolveEffectiveFeatures({
      databaseUrl: options.databaseUrl,
      installFeatures: options.installFeatures,
      tenantId,
    })
    return {
      ...resolved,
      availableFeatures: await resolveAvailableFeatures({ databaseUrl: options.databaseUrl }),
      providers: await listProviderStatus({
        databaseUrl: options.databaseUrl,
        installFeatures: options.installFeatures,
        tenantId,
        features: resolved.features,
      }),
      ...(tenantId ? { webhookUrls: webhookUrlsFor(resolved.features, tenantId, options) } : {}),
    }
  }

  return {
    get(input) {
      return resolve(input?.tenantId)
    },
    async setAvailableFeatures(input) {
      const next = resolveAvailableSelection(input.features)
      const current = await resolve()
      assertSubset(current.features, next)
      await migrateResolved(options.databaseUrl, next)
      await withDriver(options.databaseUrl, async (driver) => {
        await writeFeatureConfig(driver, 'available', INSTALL_TENANT, next, input.actorSubjectId)
      })
      return resolve()
    },
    async setFeatures(input) {
      const next = resolveFeatureSelection(input.features)
      const catalog = await readAvailableFeatures({ databaseUrl: options.databaseUrl })
      assertSubset(next, catalog)
      const previous = await resolve(input.tenantId)
      await migrate({ databaseUrl: options.databaseUrl, features: next })
      await withDriver(options.databaseUrl, async (driver) => {
        if (input.tenantId) {
          await writeFeatureConfig(driver, 'tenant', input.tenantId, next, input.actorSubjectId)
          await cancelQueuedDeliveries(driver, removedChannels(previous.features, next), input.tenantId, null)
          return
        }
        await writeFeatureConfig(driver, 'install', INSTALL_TENANT, next, input.actorSubjectId)
        const overrides = await listTenantOverrides(driver)
        await cancelQueuedDeliveries(driver, removedChannels(previous.features, next), null, overrides)
      })
      return resolve(input.tenantId)
    },
    async setSecret(input) {
      const provider = requireProvider(input.provider)
      assertSecretValues(provider, input.values)
      const catalog = await readAvailableFeatures({ databaseUrl: options.databaseUrl })
      assertSubset([provider], catalog)
      void input.actorSubjectId
      await setProviderSecret({
        databaseUrl: options.databaseUrl,
        installFeatures: options.installFeatures,
        tenantId: input.tenantId,
        provider,
        values: input.values,
      })
      return resolve(input.tenantId)
    },
    async clearSecret(input) {
      const provider = requireProvider(input.provider)
      void input.actorSubjectId
      await clearProviderSecret({
        databaseUrl: options.databaseUrl,
        tenantId: input.tenantId,
        provider,
      })
      return resolve(input.tenantId)
    },
  }
}
