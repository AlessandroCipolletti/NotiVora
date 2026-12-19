import { FEATURE_IDS, type FeatureId } from './ids.js'

const ALL_EXCEPT_ALTERNATE_PROVIDERS = FEATURE_IDS.filter(
  (id) => id !== 'smtp' && id !== 'ses' && id !== 'brevo' && id !== 'vonage-sms',
)

export const FEATURE_PRESETS = {
  inbox: ['in-app'],
  'transactional-email': ['in-app', 'resend', 'templates', 'preferences'],
  product: ['in-app', 'resend', 'templates', 'preferences', 'web-push', 'routing'],
  workspace: ['in-app', 'resend', 'templates', 'preferences', 'web-push', 'routing', 'audiences'],
  interactive: [
    'in-app',
    'resend',
    'templates',
    'preferences',
    'web-push',
    'routing',
    'audiences',
    'actions',
    'replies',
  ],
  all: ALL_EXCEPT_ALTERNATE_PROVIDERS,
} as const satisfies Record<string, readonly FeatureId[]>

export type FeaturePresetName = keyof typeof FEATURE_PRESETS
