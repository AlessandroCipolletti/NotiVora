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
  unsubscribeSecret?: string
  unsubscribeBaseUrl?: string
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
    const unsubscribeSecret = options.unsubscribeSecret ?? process.env.NOTIVORA_UNSUBSCRIBE_SECRET
    const unsubscribeBaseUrl = options.unsubscribeBaseUrl ?? process.env.NOTIVORA_UNSUBSCRIBE_BASE_URL
    const unsubscribeMissing =
      features.includes('preferences') && (!unsubscribeSecret?.trim() || !unsubscribeBaseUrl?.trim())
    const hints = [
      ...(missing.length > 0 ? [`Set secrets for ${missing.join(', ')}`] : []),
      ...(unsubscribeMissing ? ['Set NOTIVORA_UNSUBSCRIBE_SECRET and NOTIVORA_UNSUBSCRIBE_BASE_URL'] : []),
    ]
    return {
      ok: missing.length === 0 && !unsubscribeMissing,
      database: 'up',
      databaseConfigured: true,
      features,
      providers,
      next: hints.length === 0 ? next : [...hints, ...next],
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
