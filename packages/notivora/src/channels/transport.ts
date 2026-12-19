import type { FeatureId } from '../features/ids.js'
import type { TransportAdapter } from '../send/types.js'
import { createEmailTransport } from './email.js'
import type { BrevoCredentials } from './brevo.js'
import type { FetchLike, ResendCredentials } from './resend.js'
import type { SmtpCredentials, SmtpSocketFactory } from './smtp.js'
import { createTwilioSmsTransport, type TwilioSmsCredentials } from './twilio-sms.js'

export function createDeliveryTransport(options: {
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
  twilioFallback?: Partial<TwilioSmsCredentials>
  twilioIncludeEnv?: boolean
}): TransportAdapter {
  const email = createEmailTransport({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    fetch: options.fetch,
    resendFallback: options.resendFallback,
    resendIncludeEnv: options.resendIncludeEnv,
    smtpConnect: options.smtpConnect,
    smtpFallback: options.smtpFallback,
    smtpIncludeEnv: options.smtpIncludeEnv,
    brevoFallback: options.brevoFallback,
    brevoIncludeEnv: options.brevoIncludeEnv,
  })
  const twilio = createTwilioSmsTransport({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    fetch: options.fetch,
    fallback: options.twilioFallback,
    includeEnv: options.twilioIncludeEnv,
  })
  return {
    async send(message) {
      if (message.channel === 'email') return email.send(message)
      if (message.channel === 'sms') return twilio.send(message)
      return { retry: false, errorCode: 'NO_ADAPTER' }
    },
  }
}
