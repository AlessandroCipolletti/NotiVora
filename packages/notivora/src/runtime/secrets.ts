import { FEATURE_IDS, resolveAvailableSelection, resolveFeatureSelection, type FeatureId } from '../features/registry.js'
import { migrate } from '../storage/migrate.js'
import { INSTALL_TENANT, readFeatureConfig, withDriver } from './config-store.js'
import { providersFor, requiredSecretKeys, secretKeysFor, type ProviderId } from './providers.js'
import { deleteProviderSecret, readProviderSecret, writeProviderSecret } from './secret-store.js'
import { requireConfigSecret } from './secrets-crypto.js'

export interface ProviderStatus {
  id: ProviderId
  configured: boolean
}

export interface ResolveSecretOptions {
  databaseUrl: string
  installFeatures: FeatureId[]
  tenantId?: string
  provider: ProviderId
  includeEnv?: boolean
  tenantOnly?: boolean
}

function intersectCatalog(features: readonly FeatureId[], catalog: readonly FeatureId[] | null): FeatureId[] {
  if (!catalog) return [...features]
  return resolveFeatureSelection(features.filter((id) => catalog.includes(id)))
}

export async function readAvailableFeatures(options: {
  databaseUrl: string
}): Promise<FeatureId[] | null> {
  return withDriver(options.databaseUrl, async (driver) => {
    const row = await readFeatureConfig(driver, 'available', INSTALL_TENANT)
    if (!row) return null
    return resolveAvailableSelection(row.features)
  })
}

export async function resolveAvailableFeatures(options: { databaseUrl: string }): Promise<FeatureId[]> {
  const stored = await readAvailableFeatures(options)
  return stored ?? [...FEATURE_IDS]
}

export async function resolveEffectiveFeatures(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  tenantId?: string
}): Promise<{ features: FeatureId[]; source: 'tenant' | 'install' | 'env' }> {
  return withDriver(options.databaseUrl, async (driver) => {
    const catalogRow = await readFeatureConfig(driver, 'available', INSTALL_TENANT)
    const catalog = catalogRow ? resolveAvailableSelection(catalogRow.features) : null
    if (options.tenantId) {
      const tenant = await readFeatureConfig(driver, 'tenant', options.tenantId)
      if (tenant) {
        return { features: intersectCatalog(resolveFeatureSelection(tenant.features), catalog), source: 'tenant' }
      }
    }
    const install = await readFeatureConfig(driver, 'install', INSTALL_TENANT)
    if (install) {
      return { features: intersectCatalog(resolveFeatureSelection(install.features), catalog), source: 'install' }
    }
    return { features: intersectCatalog(options.installFeatures, catalog), source: 'env' }
  })
}

export async function resolveInstallFeatures(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
}): Promise<FeatureId[]> {
  try {
    const resolved = await resolveEffectiveFeatures(options)
    return resolved.features
  } catch {
    return options.installFeatures
  }
}

export async function resolveProviderCredentials(options: ResolveSecretOptions): Promise<Record<string, string>> {
  return withDriver(options.databaseUrl, async (driver) => {
    const merged: Record<string, string> = {}
    if (options.tenantId) {
      const tenant = await readProviderSecret(driver, 'tenant', options.tenantId, options.provider)
      if (tenant) Object.assign(merged, tenant)
    }
    if (options.tenantOnly) return merged
    const install = await readProviderSecret(driver, 'install', INSTALL_TENANT, options.provider)
    if (install) {
      for (const [key, value] of Object.entries(install)) {
        if (!(key in merged)) merged[key] = value
      }
    }
    if (options.includeEnv !== false) {
      for (const key of secretKeysFor(options.provider)) {
        if (!(key in merged) && process.env[key]) merged[key] = process.env[key] as string
      }
    }
    return merged
  })
}

export async function providerConfigured(
  options: Omit<ResolveSecretOptions, 'provider'> & { provider: ProviderId; features: readonly FeatureId[] },
): Promise<boolean> {
  const credentials = await resolveProviderCredentials(options)
  return requiredSecretKeys(options.provider, options.features).every((key) => Boolean(credentials[key]))
}

export async function listProviderStatus(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  tenantId?: string
  features: readonly FeatureId[]
}): Promise<ProviderStatus[]> {
  const statuses: ProviderStatus[] = []
  for (const provider of providersFor(options.features)) {
    statuses.push({
      id: provider,
      configured: await providerConfigured({ ...options, provider }),
    })
  }
  return statuses
}

export async function setProviderSecret(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  tenantId?: string
  provider: ProviderId
  values: Record<string, string>
}): Promise<void> {
  const configSecret = requireConfigSecret()
  await migrate({ databaseUrl: options.databaseUrl, features: options.installFeatures })
  await withDriver(options.databaseUrl, async (driver) => {
    const scope = options.tenantId ? 'tenant' : 'install'
    const tenantId = options.tenantId ?? INSTALL_TENANT
    const existing = (await readProviderSecret(driver, scope, tenantId, options.provider)) ?? {}
    await writeProviderSecret(driver, scope, tenantId, options.provider, { ...existing, ...options.values }, configSecret)
  })
}

export async function clearProviderSecret(options: {
  databaseUrl: string
  tenantId?: string
  provider: ProviderId
}): Promise<void> {
  await withDriver(options.databaseUrl, async (driver) => {
    if (options.tenantId) {
      await deleteProviderSecret(driver, 'tenant', options.tenantId, options.provider)
      return
    }
    await deleteProviderSecret(driver, 'install', INSTALL_TENANT, options.provider)
  })
}
