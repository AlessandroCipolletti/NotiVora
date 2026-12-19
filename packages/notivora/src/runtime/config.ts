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

export interface ConfigGetResult {
  features: FeatureId[]
  source: ConfigSource
}

export interface RuntimeConfigApi {
  get(input?: { tenantId?: string }): Promise<ConfigGetResult>
  setFeatures(input: { tenantId?: string; features: string | readonly string[]; actorSubjectId: string }): Promise<ConfigGetResult>
}

export function createRuntimeConfig(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
}): RuntimeConfigApi {
  async function resolve(tenantId?: string): Promise<ConfigGetResult> {
    return withDriver(options.databaseUrl, async (driver) => {
      if (tenantId) {
        const tenant = await readFeatureConfig(driver, 'tenant', tenantId)
        if (tenant) return { features: resolveFeatureSelection(tenant.features), source: 'tenant' }
      }
      const install = await readFeatureConfig(driver, 'install', INSTALL_TENANT)
      if (install) return { features: resolveFeatureSelection(install.features), source: 'install' }
      return { features: options.installFeatures, source: 'env' }
    })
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
  }
}
