import type { FeatureId } from '../features/ids.js'
import { fetchWithTimeout } from '../send/timeout.js'
import type { TransportAdapter, TransportResult } from '../send/types.js'
import { createEmailTransport } from './email.js'
import type { BrevoCredentials } from './brevo.js'
import type { FetchLike, ResendCredentials } from './resend.js'
import type { SesCredentials, SesSendClient } from './ses.js'
import type { SmtpCredentials, SmtpSocketFactory } from './smtp.js'
import { createTwilioSmsTransport, type TwilioSmsCredentials } from './twilio-sms.js'
import { createTwilioWhatsAppTransport, type TwilioWhatsAppCredentials } from './twilio-whatsapp.js'
import { createVonageSmsTransport, type VonageSmsCredentials } from './vonage-sms.js'
import { createTelegramTransport, type TelegramCredentials } from './telegram.js'
import { createSlackTransport } from './slack.js'
import { createDiscordTransport } from './discord.js'
import { createWebPushTransport, type VapidCredentials } from './web-push.js'

function isNoAdapter(result: void | TransportResult): boolean {
  return Boolean(result && result.errorCode === 'NO_ADAPTER')
}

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
  sesClient?: SesSendClient
  sesFallback?: Partial<SesCredentials>
  sesIncludeEnv?: boolean
  twilioFallback?: Partial<TwilioSmsCredentials>
  twilioIncludeEnv?: boolean
  whatsappFallback?: Partial<TwilioWhatsAppCredentials>
  whatsappIncludeEnv?: boolean
  now?: () => string
  vonageFallback?: Partial<VonageSmsCredentials>
  vonageIncludeEnv?: boolean
  telegramFallback?: Partial<TelegramCredentials>
  telegramIncludeEnv?: boolean
  vapidFallback?: Partial<VapidCredentials>
  vapidIncludeEnv?: boolean
}): TransportAdapter {
  const fetchImpl = fetchWithTimeout(options.fetch ?? fetch)
  const email = createEmailTransport({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    fetch: fetchImpl,
    resendFallback: options.resendFallback,
    resendIncludeEnv: options.resendIncludeEnv,
    smtpConnect: options.smtpConnect,
    smtpFallback: options.smtpFallback,
    smtpIncludeEnv: options.smtpIncludeEnv,
    brevoFallback: options.brevoFallback,
    brevoIncludeEnv: options.brevoIncludeEnv,
    sesClient: options.sesClient,
    sesFallback: options.sesFallback,
    sesIncludeEnv: options.sesIncludeEnv,
  })
  const twilio = createTwilioSmsTransport({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    fetch: fetchImpl,
    fallback: options.twilioFallback,
    includeEnv: options.twilioIncludeEnv,
  })
  const whatsapp = createTwilioWhatsAppTransport({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    fetch: fetchImpl,
    fallback: options.whatsappFallback,
    includeEnv: options.whatsappIncludeEnv,
    now: options.now,
  })
  const vonage = createVonageSmsTransport({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    fetch: fetchImpl,
    fallback: options.vonageFallback,
    includeEnv: options.vonageIncludeEnv,
  })
  const telegram = createTelegramTransport({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    fetch: fetchImpl,
    fallback: options.telegramFallback,
    includeEnv: options.telegramIncludeEnv,
  })
  const slack = createSlackTransport({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    fetch: fetchImpl,
  })
  const discord = createDiscordTransport({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    fetch: fetchImpl,
  })
  const webPush = createWebPushTransport({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    fetch: fetchImpl,
    fallback: options.vapidFallback,
    includeEnv: options.vapidIncludeEnv,
  })
  return {
    async send(message) {
      if (message.channel === 'email') return email.send(message)
      if (message.channel === 'sms') {
        const vonageResult = await vonage.send(message)
        if (!isNoAdapter(vonageResult)) return vonageResult
        return twilio.send(message)
      }
      if (message.channel === 'whatsapp') return whatsapp.send(message)
      if (message.channel === 'telegram') return telegram.send(message)
      if (message.channel === 'slack') return slack.send(message)
      if (message.channel === 'discord') return discord.send(message)
      if (message.channel === 'web_push') return webPush.send(message)
      return { retry: false, errorCode: 'NO_ADAPTER' }
    },
  }
}
