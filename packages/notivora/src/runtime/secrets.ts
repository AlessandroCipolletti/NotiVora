import { resolveFeatureSelection, type FeatureId } from '../features/registry.js'
import { migrate } from '../storage/migrate.js'
import { INSTALL_TENANT, readFeatureConfig, withDriver, withDriverRead, type ConfigSource } from './config-store.js'
import { providersFor, requiredSecretKeys, secretKeysFor, type ProviderId } from './providers.js'
import { deleteProviderSecret, readProviderSecret, writeProviderSecret } from './secret-store.js'
import { requireConfigSecret } from './secrets-crypto.js'

export type ProviderCredentialSource = 'install' | 'env'

export interface ProviderStatus {
  id: ProviderId
  configured: boolean
  source: ProviderCredentialSource | null
}

export interface ResolveSecretOptions {
  databaseUrl: string
  installFeatures: FeatureId[]
  tenantId?: string
  provider: ProviderId
  includeEnv?: boolean
}

export async function resolveEffectiveFeatures(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  tenantId?: string
}): Promise<{ features: FeatureId[]; source: ConfigSource }> {
  void options.tenantId
  return withDriverRead(options.databaseUrl, async (driver) => {
    const install = await readFeatureConfig(driver, 'install', INSTALL_TENANT)
    if (install) return { features: resolveFeatureSelection(install.features), source: 'install' }
    return { features: options.installFeatures, source: 'env' }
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
  return withDriverRead(options.databaseUrl, async (driver) => {
    const merged: Record<string, string> = {}
    const install = await readProviderSecret(driver, 'install', INSTALL_TENANT, options.provider)
    if (install) Object.assign(merged, install)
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

export async function providerCredentialSource(options: {
  databaseUrl: string
  provider: ProviderId
  features: readonly FeatureId[]
}): Promise<ProviderCredentialSource | null> {
  const required = requiredSecretKeys(options.provider, options.features)
  return withDriverRead(options.databaseUrl, async (driver) => {
    const install = (await readProviderSecret(driver, 'install', INSTALL_TENANT, options.provider)) ?? {}
    const fromInstall = (key: string) => Boolean(install[key])
    const fromEnv = (key: string) => Boolean(process.env[key])
    if (required.length === 0) {
      if (secretKeysFor(options.provider).some(fromInstall)) return 'install'
      if (secretKeysFor(options.provider).some(fromEnv)) return 'env'
      return null
    }
    const configured = required.every((key) => fromInstall(key) || fromEnv(key))
    if (!configured) return null
    if (required.some(fromInstall)) return 'install'
    return 'env'
  })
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
      source: await providerCredentialSource({
        databaseUrl: options.databaseUrl,
        provider,
        features: options.features,
      }),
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
    const existing = (await readProviderSecret(driver, 'install', INSTALL_TENANT, options.provider)) ?? {}
    await writeProviderSecret(
      driver,
      'install',
      INSTALL_TENANT,
      options.provider,
      { ...existing, ...options.values },
      configSecret,
    )
  })
}

export async function clearProviderSecret(options: {
  databaseUrl: string
  tenantId?: string
  provider: ProviderId
}): Promise<void> {
  await withDriver(options.databaseUrl, async (driver) => {
    await deleteProviderSecret(driver, 'install', INSTALL_TENANT, options.provider)
  })
}
