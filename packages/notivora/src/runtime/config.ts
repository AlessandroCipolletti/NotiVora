import { NotivoraError } from '../errors.js'
import { resolveFeatureSelection, type FeatureId } from '../features/registry.js'
import { migrate } from '../storage/migrate.js'
import { removedChannels } from './channels.js'
import {
  cancelQueuedDeliveries,
  INSTALL_TENANT,
  withDriver,
  writeFeatureConfig,
  type ConfigSource,
} from './config-store.js'
import { isProviderId, type ProviderId } from './providers.js'
import { assertSecretValues } from './secret-store.js'
import {
  clearProviderSecret,
  listProviderStatus,
  resolveEffectiveFeatures,
  setProviderSecret,
  type ProviderStatus,
} from './secrets.js'
import { workspaceWebhookUrl } from '../channels/tenant-webhook.js'

export interface ConfigGetResult {
  features: FeatureId[]
  source: ConfigSource
  providers: ProviderStatus[]
  webhookUrls?: Record<string, string>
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

function rejectWorkspaceScope(tenantId?: string): void {
  if (!tenantId) return
  throw new NotivoraError(
    'INVALID_INPUT',
    'Provider keys and feature selection are install-wide. Set them on the install, not on a workspace.',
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
    async setFeatures(input) {
      rejectWorkspaceScope(input.tenantId)
      const next = resolveFeatureSelection(input.features)
      const previous = await resolve()
      await migrate({ databaseUrl: options.databaseUrl, features: next })
      await withDriver(options.databaseUrl, async (driver) => {
        await writeFeatureConfig(driver, 'install', INSTALL_TENANT, next, input.actorSubjectId)
        await cancelQueuedDeliveries(driver, removedChannels(previous.features, next), null, null)
      })
      return resolve()
    },
    async setSecret(input) {
      rejectWorkspaceScope(input.tenantId)
      const provider = requireProvider(input.provider)
      assertSecretValues(provider, input.values)
      void input.actorSubjectId
      await setProviderSecret({
        databaseUrl: options.databaseUrl,
        installFeatures: options.installFeatures,
        provider,
        values: input.values,
      })
      return resolve()
    },
    async clearSecret(input) {
      rejectWorkspaceScope(input.tenantId)
      const provider = requireProvider(input.provider)
      void input.actorSubjectId
      await clearProviderSecret({
        databaseUrl: options.databaseUrl,
        provider,
      })
      return resolve()
    },
  }
}
