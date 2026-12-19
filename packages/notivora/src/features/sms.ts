import type { FeatureDefinition } from './definition.js'

const SHARED_SMS_TABLES = ['notivora_suppressions', 'notivora_provider_events'] as const

export const SMS_FEATURES = {
  'twilio-sms': {
    id: 'twilio-sms',
    summary: 'Twilio SMS outbound and inbound. Shares suppression and provider-event tables.',
    requires: { all: [], any: [] },
    tables: [...SHARED_SMS_TABLES],
    routes: ['POST /notivora/webhooks/twilio'],
    env: ['NOTIVORA_TWILIO_ACCOUNT_SID', 'NOTIVORA_TWILIO_AUTH_TOKEN', 'NOTIVORA_TWILIO_SMS_FROM'],
    tasks: [],
    liveState: 'Queued Twilio SMS deliveries block disable until they finish or are cancelled.',
    docs: 'docs/agents/features/twilio-sms.md',
    inbound: true,
    providerGroup: 'sms',
    endpointScope: null,
  },
  'vonage-sms': {
    id: 'vonage-sms',
    summary: 'Vonage SMS outbound and inbound. Shares suppression and provider-event tables.',
    requires: { all: [], any: [] },
    tables: [...SHARED_SMS_TABLES],
    routes: ['POST /notivora/webhooks/vonage'],
    env: ['NOTIVORA_VONAGE_API_KEY', 'NOTIVORA_VONAGE_API_SECRET', 'NOTIVORA_VONAGE_SMS_FROM'],
    tasks: [],
    liveState: 'Queued Vonage SMS deliveries block disable until they finish or are cancelled.',
    docs: 'docs/agents/features/vonage-sms.md',
    inbound: true,
    providerGroup: 'sms',
    endpointScope: null,
  },
  'twilio-whatsapp': {
    id: 'twilio-whatsapp',
    summary:
      'Twilio WhatsApp. Not in the SMS group. Reuses the Twilio webhook route and the SID and token names. Shares suppression and provider-event tables.',
    requires: { all: [], any: [] },
    tables: [...SHARED_SMS_TABLES],
    routes: ['POST /notivora/webhooks/twilio'],
    env: [
      'NOTIVORA_TWILIO_ACCOUNT_SID',
      'NOTIVORA_TWILIO_AUTH_TOKEN',
      'NOTIVORA_TWILIO_WHATSAPP_FROM',
    ],
    tasks: [],
    liveState: 'Queued WhatsApp deliveries block disable until they finish or are cancelled.',
    docs: 'docs/agents/features/twilio-whatsapp.md',
    inbound: true,
    providerGroup: null,
    endpointScope: null,
  },
} as const satisfies Record<'twilio-sms' | 'vonage-sms' | 'twilio-whatsapp', FeatureDefinition>
