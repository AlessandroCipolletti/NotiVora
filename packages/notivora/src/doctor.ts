import { isNotivoraError } from './errors.js'
import { resolveFeatureSelection } from './features/registry.js'
import type { ResendCredentials } from './channels/resend.js'
import { listProviderStatus, resolveInstallFeatures, resolveProviderCredentials, type ProviderStatus } from './runtime/secrets.js'
import { openDriver } from './storage/driver.js'

export interface DoctorReport {
  ok: boolean
  database: 'up' | 'down'
  databaseConfigured: boolean
  features: string[]
  providers: ProviderStatus[]
  resendConfigured: boolean
  next: string[]
}

export async function runDoctor(options: {
  databaseUrl?: string
  features?: string | readonly string[]
  unsubscribeSecret?: string
  unsubscribeBaseUrl?: string
  resendFallback?: Partial<ResendCredentials>
  resendIncludeEnv?: boolean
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
      resendConfigured: false,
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
      resendConfigured: false,
      next,
    }
  }

  const features = await resolveInstallFeatures({ databaseUrl, installFeatures: fallbackFeatures })
  try {
    const listed = await listProviderStatus({
      databaseUrl,
      installFeatures: fallbackFeatures,
      features,
    })
    const fallbackReady = Boolean(options.resendFallback?.apiKey?.trim() && options.resendFallback?.from?.trim())
    const providers = listed.map((provider) =>
      provider.id === 'resend' && fallbackReady ? { ...provider, configured: true } : provider,
    )
    const missing = providers.filter((provider) => !provider.configured).map((provider) => provider.id)
    const unsubscribeSecret = options.unsubscribeSecret ?? process.env.NOTIVORA_UNSUBSCRIBE_SECRET
    const unsubscribeBaseUrl = options.unsubscribeBaseUrl ?? process.env.NOTIVORA_UNSUBSCRIBE_BASE_URL
    const unsubscribeMissing =
      features.includes('preferences') && (!unsubscribeSecret?.trim() || !unsubscribeBaseUrl?.trim())
    const resendSecrets = features.includes('resend')
      ? await resolveProviderCredentials({
          databaseUrl,
          installFeatures: fallbackFeatures,
          provider: 'resend',
          includeEnv: options.resendIncludeEnv,
        })
      : {}
    const resendConfigured = Boolean(
      resendSecrets.NOTIVORA_RESEND_API_KEY?.trim() ||
        (features.includes('resend') && options.resendFallback?.apiKey?.trim()),
    )
    const resendMissing = features.includes('resend') && !resendConfigured
    const hints = [
      ...(missing.length > 0 ? [`Set secrets for ${missing.join(', ')}`] : []),
      ...(unsubscribeMissing ? ['Set NOTIVORA_UNSUBSCRIBE_SECRET and NOTIVORA_UNSUBSCRIBE_BASE_URL'] : []),
      ...(resendMissing ? ['Set NOTIVORA_RESEND_API_KEY'] : []),
    ]
    return {
      ok: missing.length === 0 && !unsubscribeMissing && !resendMissing,
      database: 'up',
      databaseConfigured: true,
      features,
      providers,
      resendConfigured,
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
      resendConfigured: false,
      next: code === 'CONFIG_SECRET_MISSING' ? ['Set NOTIVORA_CONFIG_SECRET', ...next] : next,
    }
  }
}
