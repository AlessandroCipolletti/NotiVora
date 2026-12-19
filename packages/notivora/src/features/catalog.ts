import { CHAT_FEATURES } from './chat.js'
import { EMAIL_FEATURES } from './email.js'
import { INBOX_FEATURES } from './inbox.js'
import { PRODUCT_FEATURES } from './product.js'
import { SMS_FEATURES } from './sms.js'
import type { FeatureDefinition } from './definition.js'
import type { FeatureId } from './ids.js'

export const FEATURES = {
  ...INBOX_FEATURES,
  ...EMAIL_FEATURES,
  ...SMS_FEATURES,
  ...CHAT_FEATURES,
  ...PRODUCT_FEATURES,
} as const satisfies Record<FeatureId, FeatureDefinition>
