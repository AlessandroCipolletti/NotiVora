import { NotivoraError } from '../errors.js'
import { resolveFeatureSelection, type FeatureId } from '../features/registry.js'
import { migrate } from '../storage/migrate.js'
import { removedChannels } from './channels.js'
import {
  cancelQueuedDeliveries,
  INSTALL_TENANT,
  listTenantOverrides,
  readFeatureConfig,
  withDriver,
  writeFeatureConfig,
  type ConfigSource,
} from './config-store.js'
import { isProviderId, type ProviderId } from './providers.js'
import { assertSecretValues } from './secret-store.js'
import {
  clearProviderSecret,
  listProviderStatus,
  setProviderSecret,
  type ProviderStatus,
} from './secrets.js'

export interface ConfigGetResult {
  features: FeatureId[]
  source: ConfigSource
  providers: ProviderStatus[]
}

export interface RuntimeConfigApi {
  get(input?: { tenantId?: string }): Promise<ConfigGetResult>
  setFeatures(input: { tenantId?: string; features: string | readonly string[]; actorSubjectId: string }): Promise<ConfigGetResult>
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

export function createRuntimeConfig(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
}): RuntimeConfigApi {
  async function resolve(tenantId?: string): Promise<ConfigGetResult> {
    const resolved = await withDriver(options.databaseUrl, async (driver) => {
      if (tenantId) {
        const tenant = await readFeatureConfig(driver, 'tenant', tenantId)
        if (tenant) return { features: resolveFeatureSelection(tenant.features), source: 'tenant' as const }
      }
      const install = await readFeatureConfig(driver, 'install', INSTALL_TENANT)
      if (install) return { features: resolveFeatureSelection(install.features), source: 'install' as const }
      return { features: options.installFeatures, source: 'env' as const }
    })
    return {
      ...resolved,
      providers: await listProviderStatus({
        databaseUrl: options.databaseUrl,
        installFeatures: options.installFeatures,
        tenantId,
        features: resolved.features,
      }),
    }
  }

  return {
    get(input) {
      return resolve(input?.tenantId)
    },
    async setFeatures(input) {
      const next = resolveFeatureSelection(input.features)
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
