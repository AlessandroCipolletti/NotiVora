import type { FeatureId } from './ids.js'

/** Methods that exist in this step. Later steps add feature-owned methods. */
export const METHOD_OWNERS = {
  migrate: 'core',
  migrateStatus: 'core',
  doctor: 'core',
  send: 'core',
  dispatch: 'core',
  revokeUndelivered: 'audiences',
} as const

export type ClientMethod = keyof typeof METHOD_OWNERS
export type MethodOwner = 'core' | FeatureId
