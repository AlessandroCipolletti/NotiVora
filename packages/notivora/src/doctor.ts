import { isNotivoraError } from './errors.js'
import { resolveFeatureSelection } from './features/registry.js'
import type { ResendCredentials } from './channels/resend.js'
import type { SmtpCredentials } from './channels/smtp.js'
import type { BrevoCredentials } from './channels/brevo.js'
import { sesPeerInstalled, type SesCredentials } from './channels/ses.js'
import { inboundChannelMissing } from './replies.js'
import type { TwilioSmsCredentials } from './channels/twilio-sms.js'
import type { TwilioWhatsAppCredentials } from './channels/twilio-whatsapp.js'
import type { VonageSmsCredentials } from './channels/vonage-sms.js'
import type { TelegramCredentials } from './channels/telegram.js'
import { resolveVapidCredentials, type VapidCredentials } from './channels/web-push.js'
import { listProviderStatus, resolveInstallFeatures, resolveProviderCredentials, type ProviderStatus } from './runtime/secrets.js'
import { openDriver } from './storage/driver.js'

export interface DoctorReport {
  ok: boolean
  database: 'up' | 'down'
  databaseConfigured: boolean
  features: string[]
  providers: ProviderStatus[]
  resendConfigured: boolean
  smtpConfigured: boolean
  brevoConfigured: boolean
  sesConfigured: boolean
  sesPeerInstalled: boolean
  twilioConfigured: boolean
  whatsappConfigured: boolean
  vonageConfigured: boolean
  telegramConfigured: boolean
  vapidConfigured: boolean
  replyDomain: string | null
  inboundUrlConfigured: boolean
  next: string[]
}

export async function runDoctor(options: {
  databaseUrl?: string
  features?: string | readonly string[]
  unsubscribeSecret?: string
  unsubscribeBaseUrl?: string
  resendFallback?: Partial<ResendCredentials>
  resendIncludeEnv?: boolean
  smtpFallback?: Partial<SmtpCredentials>
  smtpIncludeEnv?: boolean
  brevoFallback?: Partial<BrevoCredentials>
  brevoIncludeEnv?: boolean
  sesFallback?: Partial<SesCredentials>
  sesIncludeEnv?: boolean
  twilioFallback?: Partial<TwilioSmsCredentials>
  twilioIncludeEnv?: boolean
  whatsappFallback?: Partial<TwilioWhatsAppCredentials>
  whatsappIncludeEnv?: boolean
  vonageFallback?: Partial<VonageSmsCredentials>
  vonageIncludeEnv?: boolean
  telegramFallback?: Partial<TelegramCredentials>
  telegramIncludeEnv?: boolean
  vapidFallback?: Partial<VapidCredentials>
  vapidIncludeEnv?: boolean
  inboundBaseUrl?: string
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
      smtpConfigured: false,
      brevoConfigured: false,
      sesConfigured: false,
      sesPeerInstalled: false,
      twilioConfigured: false,
      whatsappConfigured: false,
      vonageConfigured: false,
      telegramConfigured: false,
      vapidConfigured: false,
      replyDomain: null,
      inboundUrlConfigured: false,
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
      smtpConfigured: false,
      brevoConfigured: false,
      sesConfigured: false,
      sesPeerInstalled: false,
      twilioConfigured: false,
      whatsappConfigured: false,
      vonageConfigured: false,
      telegramConfigured: false,
      vapidConfigured: false,
      replyDomain: null,
      inboundUrlConfigured: false,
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
    const smtpFallbackReady = Boolean(options.smtpFallback?.url?.trim() && options.smtpFallback?.from?.trim())
    const brevoFallbackReady = Boolean(options.brevoFallback?.apiKey?.trim() && options.brevoFallback?.from?.trim())
    const twilioFallbackReady = Boolean(
      options.twilioFallback?.accountSid?.trim() &&
        options.twilioFallback?.authToken?.trim() &&
        options.twilioFallback?.from?.trim(),
    )
    const whatsappFallbackReady = Boolean(
      options.whatsappFallback?.accountSid?.trim() &&
        options.whatsappFallback?.authToken?.trim() &&
        options.whatsappFallback?.from?.trim(),
    )
    const vonageFallbackReady = Boolean(
      options.vonageFallback?.apiKey?.trim() &&
        options.vonageFallback?.apiSecret?.trim() &&
        options.vonageFallback?.from?.trim(),
    )
    const telegramFallbackReady = Boolean(
      options.telegramFallback?.botToken?.trim() && options.telegramFallback?.webhookSecret?.trim(),
    )
    const vapidFallbackReady = Boolean(
      options.vapidFallback?.publicKey?.trim() &&
        options.vapidFallback?.privateKey?.trim() &&
        options.vapidFallback?.subject?.trim(),
    )
    const providers = listed.map((provider) => {
      if (provider.id === 'resend' && fallbackReady) return { ...provider, configured: true }
      if (provider.id === 'smtp' && smtpFallbackReady) return { ...provider, configured: true }
      if (provider.id === 'brevo' && brevoFallbackReady) return { ...provider, configured: true }
      if (provider.id === 'twilio-sms' && twilioFallbackReady) return { ...provider, configured: true }
      if (provider.id === 'twilio-whatsapp' && whatsappFallbackReady) return { ...provider, configured: true }
      if (provider.id === 'vonage-sms' && vonageFallbackReady) return { ...provider, configured: true }
      if (provider.id === 'telegram' && telegramFallbackReady) return { ...provider, configured: true }
      if (provider.id === 'web-push' && vapidFallbackReady) return { ...provider, configured: true }
      return provider
    })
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
    const resendFrom = Boolean(
      resendSecrets.NOTIVORA_EMAIL_FROM?.trim() || (features.includes('resend') && options.resendFallback?.from?.trim()),
    )
    const resendWebhook = Boolean(
      resendSecrets.NOTIVORA_RESEND_WEBHOOK_SECRET?.trim() ||
        (features.includes('resend') && options.resendFallback?.webhookSecret?.trim()),
    )
    const resendMissing = features.includes('resend') && (!resendConfigured || !resendFrom)
    const resendWebhookMissing = features.includes('resend') && !resendWebhook
    const smtpSecrets = features.includes('smtp')
      ? await resolveProviderCredentials({
          databaseUrl,
          installFeatures: fallbackFeatures,
          provider: 'smtp',
          includeEnv: options.smtpIncludeEnv,
        })
      : {}
    const smtpConfigured = Boolean(
      smtpSecrets.NOTIVORA_SMTP_URL?.trim() || (features.includes('smtp') && options.smtpFallback?.url?.trim()),
    )
    const smtpFrom = Boolean(
      smtpSecrets.NOTIVORA_EMAIL_FROM?.trim() || (features.includes('smtp') && options.smtpFallback?.from?.trim()),
    )
    const smtpMissing = features.includes('smtp') && (!smtpConfigured || !smtpFrom)
    const brevoSecrets = features.includes('brevo')
      ? await resolveProviderCredentials({
          databaseUrl,
          installFeatures: fallbackFeatures,
          provider: 'brevo',
          includeEnv: options.brevoIncludeEnv,
        })
      : {}
    const brevoConfigured = Boolean(
      brevoSecrets.NOTIVORA_BREVO_API_KEY?.trim() ||
        (features.includes('brevo') && options.brevoFallback?.apiKey?.trim()),
    )
    const brevoFrom = Boolean(
      brevoSecrets.NOTIVORA_EMAIL_FROM?.trim() || (features.includes('brevo') && options.brevoFallback?.from?.trim()),
    )
    const brevoMissing = features.includes('brevo') && (!brevoConfigured || !brevoFrom)
    const sesSecrets = features.includes('ses')
      ? await resolveProviderCredentials({
          databaseUrl,
          installFeatures: fallbackFeatures,
          provider: 'ses',
          includeEnv: options.sesIncludeEnv,
        })
      : {}
    const sesRegion = Boolean(
      sesSecrets.NOTIVORA_SES_REGION?.trim() || (features.includes('ses') && options.sesFallback?.region?.trim()),
    )
    const sesAccessKey = Boolean(
      sesSecrets.NOTIVORA_SES_ACCESS_KEY_ID?.trim() ||
        (features.includes('ses') && options.sesFallback?.accessKeyId?.trim()),
    )
    const sesSecret = Boolean(
      sesSecrets.NOTIVORA_SES_SECRET_ACCESS_KEY?.trim() ||
        (features.includes('ses') && options.sesFallback?.secretAccessKey?.trim()),
    )
    const sesFrom = Boolean(
      sesSecrets.NOTIVORA_EMAIL_FROM?.trim() || (features.includes('ses') && options.sesFallback?.from?.trim()),
    )
    const sesConfigured = sesRegion && sesAccessKey && sesSecret && sesFrom
    const peerInstalled = features.includes('ses') ? await sesPeerInstalled() : false
    const sesMissing = features.includes('ses') && (!sesConfigured || !peerInstalled)
    const replyDomain = features.includes('resend')
      ? resendSecrets.NOTIVORA_REPLY_DOMAIN?.trim() || options.resendFallback?.replyDomain?.trim() || ''
      : features.includes('ses')
        ? sesSecrets.NOTIVORA_REPLY_DOMAIN?.trim() || options.sesFallback?.replyDomain?.trim() || ''
        : ''
    const replyDomainMissing =
      (features.includes('resend') || features.includes('ses')) && features.includes('replies') && !replyDomain
    const inboundUrl =
      options.inboundBaseUrl?.trim() ||
      process.env.NOTIVORA_INBOUND_BASE_URL?.trim() ||
      process.env.NOTIVORA_PUBLIC_BASE_URL?.trim() ||
      ''
    const inboundUrlConfigured = Boolean(inboundUrl)
    const inboundUrlMissing = features.includes('replies') && !inboundUrlConfigured
    const twilioSecrets = features.includes('twilio-sms')
      ? await resolveProviderCredentials({
          databaseUrl,
          installFeatures: fallbackFeatures,
          provider: 'twilio-sms',
          includeEnv: options.twilioIncludeEnv,
        })
      : {}
    const twilioSid = Boolean(
      twilioSecrets.NOTIVORA_TWILIO_ACCOUNT_SID?.trim() ||
        (features.includes('twilio-sms') && options.twilioFallback?.accountSid?.trim()),
    )
    const twilioToken = Boolean(
      twilioSecrets.NOTIVORA_TWILIO_AUTH_TOKEN?.trim() ||
        (features.includes('twilio-sms') && options.twilioFallback?.authToken?.trim()),
    )
    const twilioFrom = Boolean(
      twilioSecrets.NOTIVORA_TWILIO_SMS_FROM?.trim() ||
        (features.includes('twilio-sms') && options.twilioFallback?.from?.trim()),
    )
    const twilioConfigured = twilioSid && twilioToken && twilioFrom
    const twilioMissing = features.includes('twilio-sms') && !twilioConfigured
    const whatsappSecrets = features.includes('twilio-whatsapp')
      ? await resolveProviderCredentials({
          databaseUrl,
          installFeatures: fallbackFeatures,
          provider: 'twilio-whatsapp',
          includeEnv: options.whatsappIncludeEnv,
        })
      : {}
    const whatsappSid = Boolean(
      whatsappSecrets.NOTIVORA_TWILIO_ACCOUNT_SID?.trim() ||
        twilioSecrets.NOTIVORA_TWILIO_ACCOUNT_SID?.trim() ||
        (features.includes('twilio-whatsapp') &&
          (options.whatsappFallback?.accountSid?.trim() || options.twilioFallback?.accountSid?.trim())),
    )
    const whatsappToken = Boolean(
      whatsappSecrets.NOTIVORA_TWILIO_AUTH_TOKEN?.trim() ||
        twilioSecrets.NOTIVORA_TWILIO_AUTH_TOKEN?.trim() ||
        (features.includes('twilio-whatsapp') &&
          (options.whatsappFallback?.authToken?.trim() || options.twilioFallback?.authToken?.trim())),
    )
    const whatsappFrom = Boolean(
      whatsappSecrets.NOTIVORA_TWILIO_WHATSAPP_FROM?.trim() ||
        (features.includes('twilio-whatsapp') && options.whatsappFallback?.from?.trim()),
    )
    const whatsappConfigured = whatsappSid && whatsappToken && whatsappFrom
    const whatsappMissing = features.includes('twilio-whatsapp') && !whatsappConfigured
    const vonageSecrets = features.includes('vonage-sms')
      ? await resolveProviderCredentials({
          databaseUrl,
          installFeatures: fallbackFeatures,
          provider: 'vonage-sms',
          includeEnv: options.vonageIncludeEnv,
        })
      : {}
    const vonageKey = Boolean(
      vonageSecrets.NOTIVORA_VONAGE_API_KEY?.trim() ||
        (features.includes('vonage-sms') && options.vonageFallback?.apiKey?.trim()),
    )
    const vonageSecret = Boolean(
      vonageSecrets.NOTIVORA_VONAGE_API_SECRET?.trim() ||
        (features.includes('vonage-sms') && options.vonageFallback?.apiSecret?.trim()),
    )
    const vonageFrom = Boolean(
      vonageSecrets.NOTIVORA_VONAGE_SMS_FROM?.trim() ||
        (features.includes('vonage-sms') && options.vonageFallback?.from?.trim()),
    )
    const vonageConfigured = vonageKey && vonageSecret && vonageFrom
    const vonageMissing = features.includes('vonage-sms') && !vonageConfigured
    const telegramSecrets = features.includes('telegram')
      ? await resolveProviderCredentials({
          databaseUrl,
          installFeatures: fallbackFeatures,
          provider: 'telegram',
          includeEnv: options.telegramIncludeEnv,
        })
      : {}
    const telegramToken = Boolean(
      telegramSecrets.NOTIVORA_TELEGRAM_BOT_TOKEN?.trim() ||
        (features.includes('telegram') && options.telegramFallback?.botToken?.trim()),
    )
    const telegramWebhook = Boolean(
      telegramSecrets.NOTIVORA_TELEGRAM_WEBHOOK_SECRET?.trim() ||
        (features.includes('telegram') && options.telegramFallback?.webhookSecret?.trim()),
    )
    const telegramUsername = Boolean(
      telegramSecrets.NOTIVORA_TELEGRAM_BOT_USERNAME?.trim() ||
        (features.includes('telegram') && options.telegramFallback?.botUsername?.trim()),
    )
    const telegramConfigured = telegramToken && telegramWebhook
    const telegramMissing = features.includes('telegram') && !telegramConfigured
    const telegramUsernameMissing = features.includes('telegram') && !telegramUsername
    const vapidSecrets = features.includes('web-push')
      ? await resolveProviderCredentials({
          databaseUrl,
          installFeatures: fallbackFeatures,
          provider: 'web-push',
          includeEnv: options.vapidIncludeEnv,
        })
      : {}
    const vapidPublic = Boolean(
      vapidSecrets.NOTIVORA_VAPID_PUBLIC_KEY?.trim() ||
        (features.includes('web-push') && options.vapidFallback?.publicKey?.trim()),
    )
    const vapidPrivate = Boolean(
      vapidSecrets.NOTIVORA_VAPID_PRIVATE_KEY?.trim() ||
        (features.includes('web-push') && options.vapidFallback?.privateKey?.trim()),
    )
    const vapidSubject = Boolean(
      vapidSecrets.NOTIVORA_VAPID_SUBJECT?.trim() ||
        (features.includes('web-push') && options.vapidFallback?.subject?.trim()),
    )
    const vapidResolved = features.includes('web-push')
      ? await resolveVapidCredentials({
          databaseUrl,
          installFeatures: fallbackFeatures,
          fallback: options.vapidFallback,
          includeEnv: options.vapidIncludeEnv,
        })
      : null
    const vapidConfigured = Boolean(vapidResolved)
    const vapidMissing = features.includes('web-push') && !vapidConfigured
    const reportedProviders = providers.map((provider) => {
      if (provider.id === 'web-push') return { ...provider, configured: vapidConfigured }
      if (provider.id === 'ses') return { ...provider, configured: sesConfigured }
      if (provider.id === 'twilio-whatsapp') return { ...provider, configured: whatsappConfigured }
      return provider
    })
    const reportedMissing = reportedProviders.filter((provider) => !provider.configured).map((provider) => provider.id)
    const hints = [
      ...(reportedMissing.length > 0 ? [`Set secrets for ${reportedMissing.join(', ')}`] : []),
      ...(unsubscribeMissing ? ['Set NOTIVORA_UNSUBSCRIBE_SECRET and NOTIVORA_UNSUBSCRIBE_BASE_URL'] : []),
      ...(resendMissing && !resendConfigured ? ['Set NOTIVORA_RESEND_API_KEY'] : []),
      ...(resendMissing && resendConfigured && !resendFrom ? ['Set NOTIVORA_EMAIL_FROM'] : []),
      ...(resendWebhookMissing ? ['Set NOTIVORA_RESEND_WEBHOOK_SECRET'] : []),
      ...(replyDomainMissing ? ['Set NOTIVORA_REPLY_DOMAIN'] : []),
      ...(inboundUrlMissing ? ['Set NOTIVORA_INBOUND_BASE_URL'] : []),
      ...(smtpMissing && !smtpConfigured ? ['Set NOTIVORA_SMTP_URL'] : []),
      ...(smtpMissing && smtpConfigured && !smtpFrom ? ['Set NOTIVORA_EMAIL_FROM'] : []),
      ...(brevoMissing && !brevoConfigured ? ['Set NOTIVORA_BREVO_API_KEY'] : []),
      ...(brevoMissing && brevoConfigured && !brevoFrom ? ['Set NOTIVORA_EMAIL_FROM'] : []),
      ...(features.includes('ses') && !sesRegion ? ['Set NOTIVORA_SES_REGION'] : []),
      ...(features.includes('ses') && sesRegion && !sesAccessKey ? ['Set NOTIVORA_SES_ACCESS_KEY_ID'] : []),
      ...(features.includes('ses') && sesRegion && sesAccessKey && !sesSecret ? ['Set NOTIVORA_SES_SECRET_ACCESS_KEY'] : []),
      ...(features.includes('ses') && sesRegion && sesAccessKey && sesSecret && !sesFrom ? ['Set NOTIVORA_EMAIL_FROM'] : []),
      ...(features.includes('ses') && !peerInstalled ? ['Install @aws-sdk/client-sesv2'] : []),
      ...(twilioMissing && !twilioSid ? ['Set NOTIVORA_TWILIO_ACCOUNT_SID'] : []),
      ...(twilioMissing && twilioSid && !twilioToken ? ['Set NOTIVORA_TWILIO_AUTH_TOKEN'] : []),
      ...(twilioMissing && twilioSid && twilioToken && !twilioFrom ? ['Set NOTIVORA_TWILIO_SMS_FROM'] : []),
      ...(whatsappMissing && !whatsappSid ? ['Set NOTIVORA_TWILIO_ACCOUNT_SID'] : []),
      ...(whatsappMissing && whatsappSid && !whatsappToken ? ['Set NOTIVORA_TWILIO_AUTH_TOKEN'] : []),
      ...(whatsappMissing && whatsappSid && whatsappToken && !whatsappFrom
        ? ['Set NOTIVORA_TWILIO_WHATSAPP_FROM']
        : []),
      ...(vonageMissing && !vonageKey ? ['Set NOTIVORA_VONAGE_API_KEY'] : []),
      ...(vonageMissing && vonageKey && !vonageSecret ? ['Set NOTIVORA_VONAGE_API_SECRET'] : []),
      ...(vonageMissing && vonageKey && vonageSecret && !vonageFrom ? ['Set NOTIVORA_VONAGE_SMS_FROM'] : []),
      ...(telegramMissing && !telegramToken ? ['Set NOTIVORA_TELEGRAM_BOT_TOKEN'] : []),
      ...(telegramMissing && telegramToken && !telegramWebhook ? ['Set NOTIVORA_TELEGRAM_WEBHOOK_SECRET'] : []),
      ...(telegramUsernameMissing ? ['Set NOTIVORA_TELEGRAM_BOT_USERNAME'] : []),
      ...(vapidMissing && !vapidPublic ? ['Set NOTIVORA_VAPID_PUBLIC_KEY'] : []),
      ...(vapidMissing && vapidPublic && !vapidPrivate ? ['Set NOTIVORA_VAPID_PRIVATE_KEY'] : []),
      ...(vapidMissing && vapidPublic && vapidPrivate && !vapidSubject ? ['Set NOTIVORA_VAPID_SUBJECT'] : []),
      ...(features.includes('slack') &&
      (features.includes('actions') || features.includes('replies')) &&
      reportedMissing.includes('slack')
        ? ['Set NOTIVORA_SLACK_SIGNING_SECRET']
        : []),
      ...(features.includes('discord') &&
      (features.includes('actions') || features.includes('replies')) &&
      reportedMissing.includes('discord')
        ? ['Set NOTIVORA_DISCORD_PUBLIC_KEY']
        : []),
      ...(features.includes('actions') && reportedMissing.includes('actions') ? ['Set NOTIVORA_ACTION_SECRET'] : []),
      ...(inboundChannelMissing(features) ? ['INBOUND_CHANNEL_MISSING'] : []),
    ]
    return {
      ok:
        reportedMissing.length === 0 &&
        !unsubscribeMissing &&
        !resendMissing &&
        !resendWebhookMissing &&
        !replyDomainMissing &&
        !smtpMissing &&
        !brevoMissing &&
        !sesMissing &&
        !twilioMissing &&
        !whatsappMissing &&
        !vonageMissing &&
        !telegramMissing &&
        !telegramUsernameMissing &&
        !vapidMissing &&
        !inboundChannelMissing(features),
      database: 'up',
      databaseConfigured: true,
      features,
      providers: reportedProviders,
      resendConfigured,
      smtpConfigured,
      brevoConfigured,
      sesConfigured,
      sesPeerInstalled: peerInstalled,
      twilioConfigured,
      whatsappConfigured,
      vonageConfigured,
      telegramConfigured,
      vapidConfigured,
      replyDomain: replyDomain || null,
      inboundUrlConfigured,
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
      smtpConfigured: false,
      brevoConfigured: false,
      sesConfigured: false,
      sesPeerInstalled: false,
      twilioConfigured: false,
      whatsappConfigured: false,
      vonageConfigured: false,
      telegramConfigured: false,
      vapidConfigured: false,
      replyDomain: null,
      inboundUrlConfigured: false,
      next: code === 'CONFIG_SECRET_MISSING' ? ['Set NOTIVORA_CONFIG_SECRET', ...next] : next,
    }
  }
}
