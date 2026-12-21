import type { FeatureId } from './ids.js'

export const METHOD_OWNERS = {
  migrate: 'core',
  migrateStatus: 'core',
  doctor: 'core',
  send: 'core',
  dispatch: 'core',
  revokeUndelivered: 'audiences',
  inbox: 'in-app',
  inboxEnabled: 'in-app',
  preferences: 'preferences',
  preferencesEnabled: 'preferences',
  unsubscribe: 'preferences',
  endpoints: 'core',
  endpointsEnabled: 'core',
  pushSubscriptions: 'web-push',
  webPushEnabled: 'web-push',
  links: 'telegram',
  consumeAction: 'actions',
  actionsEnabled: 'actions',
  replyInbox: 'replies',
  repliesEnabled: 'replies',
  media: 'replies',
  close: 'core',
} as const

export type ClientMethod = keyof typeof METHOD_OWNERS
export type MethodOwner = 'core' | FeatureId
