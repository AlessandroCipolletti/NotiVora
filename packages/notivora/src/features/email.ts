import type { FeatureDefinition } from './definition.js'

const SHARED_EMAIL_TABLES = ['notivora_suppressions'] as const
const SHARED_EMAIL_EVENTS = ['notivora_suppressions', 'notivora_provider_events'] as const

export const EMAIL_FEATURES = {
  smtp: {
    id: 'smtp',
    summary: 'SMTP outbound. Send-only. Shares notivora_suppressions.',
    requires: { all: [], any: [] },
    tables: [...SHARED_EMAIL_TABLES],
    routes: [],
    env: ['NOTIVORA_SMTP_URL', 'NOTIVORA_EMAIL_FROM'],
    tasks: [],
    liveState: 'Queued SMTP deliveries block disable until they finish or are cancelled.',
    docs: 'docs/agents/smtp.md',
    inbound: false,
    providerGroup: 'email',
    endpointScope: null,
  },
  resend: {
    id: 'resend',
    summary:
      'Resend outbound. NOTIVORA_REPLY_DOMAIN is required together with replies. Shares suppression and provider-event tables.',
    requires: { all: [], any: [] },
    tables: [...SHARED_EMAIL_EVENTS],
    routes: ['POST /notivora/webhooks/resend'],
    env: [
      'NOTIVORA_RESEND_API_KEY',
      'NOTIVORA_EMAIL_FROM',
      'NOTIVORA_RESEND_WEBHOOK_SECRET',
      'NOTIVORA_REPLY_DOMAIN',
    ],
    tasks: [],
    liveState: 'Queued Resend deliveries block disable until they finish or are cancelled.',
    docs: 'docs/agents/resend.md',
    inbound: true,
    providerGroup: 'email',
    endpointScope: null,
  },
  ses: {
    id: 'ses',
    summary:
      'SES outbound. NOTIVORA_REPLY_DOMAIN is required together with replies. Optional peer @aws-sdk/client-sesv2. Shares suppression and provider-event tables.',
    requires: { all: [], any: [] },
    tables: [...SHARED_EMAIL_EVENTS],
    routes: ['POST /notivora/webhooks/ses'],
    env: [
      'NOTIVORA_SES_REGION',
      'NOTIVORA_SES_ACCESS_KEY_ID',
      'NOTIVORA_SES_SECRET_ACCESS_KEY',
      'NOTIVORA_EMAIL_FROM',
      'NOTIVORA_REPLY_DOMAIN',
    ],
    tasks: [],
    liveState: 'Queued SES deliveries block disable until they finish or are cancelled.',
    docs: 'docs/agents/features/ses.md',
    inbound: true,
    providerGroup: 'email',
    endpointScope: null,
  },
  brevo: {
    id: 'brevo',
    summary: 'Brevo outbound. Send-only. Shares notivora_suppressions.',
    requires: { all: [], any: [] },
    tables: [...SHARED_EMAIL_TABLES],
    routes: [],
    env: ['NOTIVORA_BREVO_API_KEY', 'NOTIVORA_EMAIL_FROM', 'NOTIVORA_EMAIL_FROM_NAME'],
    tasks: [],
    liveState: 'Queued Brevo deliveries block disable until they finish or are cancelled.',
    docs: 'docs/agents/brevo.md',
    inbound: false,
    providerGroup: 'email',
    endpointScope: null,
  },
} as const satisfies Record<'smtp' | 'resend' | 'ses' | 'brevo', FeatureDefinition>
