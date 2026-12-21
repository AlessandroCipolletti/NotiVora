import { brevoLiveAllowlist, runBrevoSandbox } from './scenarios/brevo.js'
import { discordLiveAllowlist, runDiscordWebhook } from './scenarios/discord.js'
import { resendLiveAllowlist, runResendOutbound } from './scenarios/resend.js'
import { runResendInboundSigned } from './scenarios/resend-inbound.js'
import { runSesSimulator, sesSimulatorAllowlist } from './scenarios/ses.js'
import { runSlackIncomingWebhook, slackLiveAllowlist } from './scenarios/slack.js'
import { runSmtpCaptureSend } from './scenarios/smtp.js'
import { runTwilioSmsTestCredentials, twilioSmsLiveAllowlist } from './scenarios/twilio-sms.js'
import { runTelegramGetMeAndSend } from './scenarios/telegram.js'
import { runWebPushStoredSubscription } from './scenarios/web-push.js'
import { runVonageSmsVerifiedSend } from './scenarios/vonage-sms.js'

export type ScenarioTier = 'api' | 'webhook'

export interface ScenarioParity {
  fake: 'passed' | 'failed'
  live: 'passed' | 'failed'
}

export interface ScenarioRunResult {
  requestIds: string[]
  parity?: ScenarioParity
}

export interface Scenario {
  id: string
  provider: string
  features: string[]
  tier: ScenarioTier
  requires: string[]
  skipReason?: string
  claimSkipReason?: string
  liveRecorded?: boolean
  allowlist?: readonly string[]
  run: (env?: NodeJS.ProcessEnv) => Promise<ScenarioRunResult>
}

export function providerLiveMap(rows: readonly Scenario[] = scenarios): Record<string, string> {
  const map: Record<string, string> = {}
  for (const row of rows) {
    const skip = row.skipReason?.trim() ?? ''
    if (skip) {
      map[row.id] = `skipped: ${skip}`
      continue
    }
    if (row.liveRecorded === true) {
      map[row.id] = 'tested'
      continue
    }
    const claim = row.claimSkipReason?.trim() || 'live run not recorded yet'
    map[row.id] = `skipped: ${claim}`
  }
  return map
}

export const REQUIRED_PATHS = [
  'resend-send-delivered',
  'resend-send-bounced',
  'resend-send-complained',
  'ses-simulator-success',
  'ses-simulator-bounce',
  'twilio-sms-test-credentials-success',
  'twilio-sms-test-credentials-invalid-to',
  'brevo-sandbox-template-send',
  'slack-incoming-webhook-send',
  'discord-webhook-send',
  'smtp-capture-send',
  'vonage-sms-verified-send',
  'telegram-getme-and-send',
  'web-push-stored-subscription',
  'resend-inbound-signed',
  'ses-sns-signed',
  'twilio-whatsapp',
  'twilio-sms-live-delivery',
  'production-inbox-or-phone',
] as const

export const PHASE1_PATHS = [
  'resend-send-delivered',
  'resend-send-bounced',
  'resend-send-complained',
  'ses-simulator-success',
  'ses-simulator-bounce',
  'twilio-sms-test-credentials-success',
  'twilio-sms-test-credentials-invalid-to',
  'brevo-sandbox-template-send',
  'slack-incoming-webhook-send',
  'discord-webhook-send',
] as const

const LATER = 'live scenario lands in a later step'

async function unusedRun(): Promise<ScenarioRunResult> {
  throw new Error('live scenario run is not available in this step')
}

function skipped(row: Omit<Scenario, 'run' | 'skipReason'> & { skipReason: string }): Scenario {
  return { ...row, run: unusedRun }
}

const RESEND_REQUIRES = ['NOTIVORA_RESEND_API_KEY', 'NOTIVORA_EMAIL_FROM']
const RESEND_CLAIM = 'live run not recorded yet'
const SES_REQUIRES = [
  'NOTIVORA_SES_REGION',
  'NOTIVORA_SES_ACCESS_KEY_ID',
  'NOTIVORA_SES_SECRET_ACCESS_KEY',
  'NOTIVORA_EMAIL_FROM',
]
const SES_CLAIM = 'live run not recorded yet'
const TWILIO_REQUIRES = [
  'NOTIVORA_TWILIO_ACCOUNT_SID',
  'NOTIVORA_TWILIO_AUTH_TOKEN',
  'NOTIVORA_TWILIO_SMS_FROM',
  'NOTIVORA_PROVIDER_LIVE_TWILIO_TEST',
]
const TWILIO_CLAIM = 'live run not recorded yet'
const BREVO_REQUIRES = ['NOTIVORA_BREVO_API_KEY', 'NOTIVORA_EMAIL_FROM', 'NOTIVORA_PROVIDER_LIVE_BREVO_TEMPLATE_ID']
const BREVO_CLAIM = 'live run not recorded yet'
const SLACK_REQUIRES = ['NOTIVORA_PROVIDER_LIVE_SLACK_WEBHOOK_URL']
const SLACK_CLAIM = 'live run not recorded yet'
const DISCORD_REQUIRES = ['NOTIVORA_PROVIDER_LIVE_DISCORD_WEBHOOK_URL']
const DISCORD_CLAIM = 'live run not recorded yet'
const SMTP_REQUIRES = ['NOTIVORA_PROVIDER_LIVE_SMTP_URL', 'NOTIVORA_EMAIL_FROM', 'NOTIVORA_PROVIDER_LIVE_SMTP_TO']
const SMTP_CLAIM = 'live run not recorded yet'
const VONAGE_REQUIRES = [
  'NOTIVORA_VONAGE_API_KEY',
  'NOTIVORA_VONAGE_API_SECRET',
  'NOTIVORA_VONAGE_SMS_FROM',
  'NOTIVORA_PROVIDER_LIVE_VONAGE_TO',
]
const VONAGE_CLAIM = 'live run not recorded yet'
const TELEGRAM_REQUIRES = [
  'NOTIVORA_TELEGRAM_BOT_TOKEN',
  'NOTIVORA_TELEGRAM_BOT_USERNAME',
  'NOTIVORA_TELEGRAM_WEBHOOK_SECRET',
  'NOTIVORA_PROVIDER_LIVE_TELEGRAM_CHAT_ID',
]
const TELEGRAM_CLAIM = 'live run not recorded yet'
const WEB_PUSH_REQUIRES = [
  'NOTIVORA_VAPID_PUBLIC_KEY',
  'NOTIVORA_VAPID_PRIVATE_KEY',
  'NOTIVORA_VAPID_SUBJECT',
  'NOTIVORA_PROVIDER_LIVE_WEB_PUSH_SUBSCRIPTION',
]
const WEB_PUSH_CLAIM = 'live run not recorded yet'

export const scenarios: Scenario[] = [
  {
    id: 'resend-send-delivered',
    provider: 'resend',
    features: ['resend'],
    tier: 'api',
    requires: RESEND_REQUIRES,
    claimSkipReason: RESEND_CLAIM,
    allowlist: resendLiveAllowlist('delivered'),
    run: (env) => runResendOutbound('delivered', env),
  },
  {
    id: 'resend-send-bounced',
    provider: 'resend',
    features: ['resend'],
    tier: 'api',
    requires: RESEND_REQUIRES,
    claimSkipReason: RESEND_CLAIM,
    allowlist: resendLiveAllowlist('bounced'),
    run: (env) => runResendOutbound('bounced', env),
  },
  {
    id: 'resend-send-complained',
    provider: 'resend',
    features: ['resend'],
    tier: 'api',
    requires: RESEND_REQUIRES,
    claimSkipReason: RESEND_CLAIM,
    allowlist: resendLiveAllowlist('complained'),
    run: (env) => runResendOutbound('complained', env),
  },
  {
    id: 'ses-simulator-success',
    provider: 'ses',
    features: ['ses'],
    tier: 'api',
    requires: SES_REQUIRES,
    claimSkipReason: SES_CLAIM,
    allowlist: sesSimulatorAllowlist('success'),
    run: (env) => runSesSimulator('success', env),
  },
  {
    id: 'ses-simulator-bounce',
    provider: 'ses',
    features: ['ses'],
    tier: 'api',
    requires: SES_REQUIRES,
    claimSkipReason: SES_CLAIM,
    allowlist: sesSimulatorAllowlist('bounce'),
    run: (env) => runSesSimulator('bounce', env),
  },
  {
    id: 'twilio-sms-test-credentials-success',
    provider: 'twilio-sms',
    features: ['twilio-sms'],
    tier: 'api',
    requires: TWILIO_REQUIRES,
    claimSkipReason: TWILIO_CLAIM,
    allowlist: twilioSmsLiveAllowlist('success'),
    run: (env) => runTwilioSmsTestCredentials('success', env),
  },
  {
    id: 'twilio-sms-test-credentials-invalid-to',
    provider: 'twilio-sms',
    features: ['twilio-sms'],
    tier: 'api',
    requires: TWILIO_REQUIRES,
    claimSkipReason: TWILIO_CLAIM,
    allowlist: twilioSmsLiveAllowlist('invalid-to'),
    run: (env) => runTwilioSmsTestCredentials('invalid-to', env),
  },
  {
    id: 'brevo-sandbox-template-send',
    provider: 'brevo',
    features: ['brevo', 'templates'],
    tier: 'api',
    requires: BREVO_REQUIRES,
    claimSkipReason: BREVO_CLAIM,
    allowlist: brevoLiveAllowlist(),
    run: (env) => runBrevoSandbox(env),
  },
  {
    id: 'slack-incoming-webhook-send',
    provider: 'slack',
    features: ['slack'],
    tier: 'api',
    requires: SLACK_REQUIRES,
    claimSkipReason: SLACK_CLAIM,
    allowlist: slackLiveAllowlist(),
    run: (env) => runSlackIncomingWebhook(env),
  },
  {
    id: 'discord-webhook-send',
    provider: 'discord',
    features: ['discord'],
    tier: 'api',
    requires: DISCORD_REQUIRES,
    claimSkipReason: DISCORD_CLAIM,
    allowlist: discordLiveAllowlist(),
    run: (env) => runDiscordWebhook(env),
  },
  {
    id: 'smtp-capture-send',
    provider: 'smtp',
    features: ['smtp'],
    tier: 'api',
    requires: SMTP_REQUIRES,
    claimSkipReason: SMTP_CLAIM,
    run: (env) => runSmtpCaptureSend(env),
  },
  {
    id: 'vonage-sms-verified-send',
    provider: 'vonage-sms',
    features: ['vonage-sms'],
    tier: 'api',
    requires: VONAGE_REQUIRES,
    claimSkipReason: VONAGE_CLAIM,
    run: (env) => runVonageSmsVerifiedSend(env),
  },
  {
    id: 'telegram-getme-and-send',
    provider: 'telegram',
    features: ['telegram'],
    tier: 'api',
    requires: TELEGRAM_REQUIRES,
    claimSkipReason: TELEGRAM_CLAIM,
    run: (env) => runTelegramGetMeAndSend(env),
  },
  {
    id: 'web-push-stored-subscription',
    provider: 'web-push',
    features: ['web-push'],
    tier: 'api',
    requires: WEB_PUSH_REQUIRES,
    claimSkipReason: WEB_PUSH_CLAIM,
    run: (env) => runWebPushStoredSubscription(env),
  },
  {
    id: 'resend-inbound-signed',
    provider: 'resend',
    features: ['resend', 'replies'],
    tier: 'webhook',
    requires: [
      'NOTIVORA_RESEND_API_KEY',
      'NOTIVORA_EMAIL_FROM',
      'NOTIVORA_RESEND_WEBHOOK_SECRET',
      'NOTIVORA_REPLY_DOMAIN',
      'NOTIVORA_PROVIDER_LIVE_PUBLIC_BASE_URL',
    ],
    claimSkipReason: 'live run not recorded yet',
    run: (env) => runResendInboundSigned(env),
  },
  skipped({
    id: 'ses-sns-signed',
    provider: 'ses',
    features: ['ses'],
    tier: 'webhook',
    requires: [
      'NOTIVORA_SES_REGION',
      'NOTIVORA_SES_ACCESS_KEY_ID',
      'NOTIVORA_SES_SECRET_ACCESS_KEY',
      'NOTIVORA_EMAIL_FROM',
      'NOTIVORA_PROVIDER_LIVE_PUBLIC_BASE_URL',
    ],
    skipReason: LATER,
  }),
  skipped({
    id: 'twilio-whatsapp',
    provider: 'twilio-whatsapp',
    features: ['twilio-whatsapp'],
    tier: 'api',
    requires: [],
    skipReason: 'sandbox needs a phone join, a 3-day session, and approved templates',
  }),
  skipped({
    id: 'twilio-sms-live-delivery',
    provider: 'twilio-sms',
    features: ['twilio-sms'],
    tier: 'webhook',
    requires: [],
    skipReason: 'needs a real handset and a public webhook',
  }),
  skipped({
    id: 'production-inbox-or-phone',
    provider: 'production',
    features: [],
    tier: 'api',
    requires: [],
    skipReason: 'never claimed',
  }),
]
