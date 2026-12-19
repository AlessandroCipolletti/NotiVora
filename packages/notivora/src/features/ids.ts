export const FEATURE_IDS = [
  'in-app',
  'smtp',
  'resend',
  'ses',
  'brevo',
  'twilio-sms',
  'vonage-sms',
  'twilio-whatsapp',
  'web-push',
  'telegram',
  'slack',
  'discord',
  'templates',
  'preferences',
  'routing',
  'audiences',
  'actions',
  'replies',
] as const

export type FeatureId = (typeof FEATURE_IDS)[number]

export const UNSUPPORTED_FEATURE_IDS = [
  'digests',
  'quiet-hours',
  'apns',
  'fcm',
  'marketing',
  'vonage-whatsapp',
  'meta-whatsapp',
] as const

export type UnsupportedFeatureId = (typeof UNSUPPORTED_FEATURE_IDS)[number]

export const CHANNEL_IDS = [
  'in-app',
  'smtp',
  'resend',
  'ses',
  'brevo',
  'twilio-sms',
  'vonage-sms',
  'twilio-whatsapp',
  'web-push',
  'telegram',
  'slack',
  'discord',
] as const satisfies readonly FeatureId[]

export const EMAIL_GROUP_IDS = ['smtp', 'resend', 'ses', 'brevo'] as const satisfies readonly FeatureId[]

export const SMS_GROUP_IDS = ['twilio-sms', 'vonage-sms'] as const satisfies readonly FeatureId[]

export const SHARED_TABLES = new Set([
  'notivora_suppressions',
  'notivora_endpoints',
  'notivora_provider_events',
  'notivora_link_tokens',
])

export const CONNECTION_ROUTES = [
  'GET /notivora/endpoints',
  'POST /notivora/endpoints',
  'DELETE /notivora/endpoints/:id',
] as const
