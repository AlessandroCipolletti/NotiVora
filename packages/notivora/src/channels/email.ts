import type { FeatureId } from '../features/ids.js'
import { resolveEffectiveFeatures } from '../runtime/secrets.js'
import type { TransportAdapter } from '../send/types.js'
import { createBrevoTransport, type BrevoCredentials } from './brevo.js'
import { createResendTransport, type FetchLike, type ResendCredentials } from './resend.js'
import { createSesTransport, type SesCredentials, type SesSendClient } from './ses.js'
import { createSmtpTransport, type SmtpCredentials, type SmtpSocketFactory } from './smtp.js'

export function createEmailTransport(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  fetch?: FetchLike
  resendFallback?: Partial<ResendCredentials>
  resendIncludeEnv?: boolean
  smtpConnect?: SmtpSocketFactory
  smtpFallback?: Partial<SmtpCredentials>
  smtpIncludeEnv?: boolean
  brevoFallback?: Partial<BrevoCredentials>
  brevoIncludeEnv?: boolean
  sesClient?: SesSendClient
  sesFallback?: Partial<SesCredentials>
  sesIncludeEnv?: boolean
}): TransportAdapter {
  const resend = createResendTransport({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    fetch: options.fetch,
    fallback: options.resendFallback,
    includeEnv: options.resendIncludeEnv,
  })
  const smtp = createSmtpTransport({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    connect: options.smtpConnect,
    fallback: options.smtpFallback,
    includeEnv: options.smtpIncludeEnv,
  })
  const brevo = createBrevoTransport({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    fetch: options.fetch,
    fallback: options.brevoFallback,
    includeEnv: options.brevoIncludeEnv,
  })
  const ses = createSesTransport({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    client: options.sesClient,
    fallback: options.sesFallback,
    includeEnv: options.sesIncludeEnv,
  })
  return {
    async send(message) {
      if (message.channel !== 'email') {
        return { retry: false, errorCode: 'NO_ADAPTER' }
      }
      const resolved = await resolveEffectiveFeatures({
        databaseUrl: options.databaseUrl,
        installFeatures: options.installFeatures,
        tenantId: message.tenantId,
      })
      if (resolved.features.includes('smtp')) return smtp.send(message)
      if (resolved.features.includes('brevo')) return brevo.send(message)
      if (resolved.features.includes('ses')) return ses.send(message)
      if (resolved.features.includes('resend')) return resend.send(message)
      return { retry: false, errorCode: 'NO_ADAPTER' }
    },
  }
}
