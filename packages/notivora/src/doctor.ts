import { isNotivoraError } from './errors.js'
import { resolveFeatureSelection } from './features/registry.js'
import { listProviderStatus, resolveInstallFeatures, type ProviderStatus } from './runtime/secrets.js'
import { openDriver } from './storage/driver.js'

export interface DoctorReport {
  ok: boolean
  database: 'up' | 'down'
  databaseConfigured: boolean
  features: string[]
  providers: ProviderStatus[]
  next: string[]
}

export async function runDoctor(options: {
  databaseUrl?: string
  features?: string | readonly string[]
}): Promise<DoctorReport> {
  const databaseUrl = options.databaseUrl ?? process.env.NOTIVORA_DATABASE_URL
  const featuresInput = options.features ?? process.env.NOTIVORA_FEATURES
  const fallbackFeatures = resolveFeatureSelection(featuresInput)
  const next = ['notivora migrate', 'notivora doctor --json']
  if (!databaseUrl) {
    return {
      ok: false,
      database: 'down',
      databaseConfigured: false,
      features: fallbackFeatures,
      providers: [],
      next: ['Set NOTIVORA_DATABASE_URL', ...next],
    }
  }
  try {
    const driver = await openDriver(databaseUrl)
    try {
      await driver.get('SELECT 1 AS ok')
    } finally {
      await driver.close()
    }
  } catch {
    return {
      ok: false,
      database: 'down',
      databaseConfigured: true,
      features: fallbackFeatures,
      providers: [],
      next,
    }
  }

  const features = await resolveInstallFeatures({ databaseUrl, installFeatures: fallbackFeatures })
  try {
    const providers = await listProviderStatus({
      databaseUrl,
      installFeatures: fallbackFeatures,
      features,
    })
    const missing = providers.filter((provider) => !provider.configured).map((provider) => provider.id)
    return {
      ok: missing.length === 0,
      database: 'up',
      databaseConfigured: true,
      features,
      providers,
      next: missing.length === 0 ? next : [`Set secrets for ${missing.join(', ')}`, ...next],
    }
  } catch (error) {
    const code = isNotivoraError(error) ? error.code : 'ERROR'
    return {
      ok: false,
      database: 'up',
      databaseConfigured: true,
      features,
      providers: [],
      next: code === 'CONFIG_SECRET_MISSING' ? ['Set NOTIVORA_CONFIG_SECRET', ...next] : next,
    }
  }
}
