import { PACKAGE_VERSION } from '../version.js'

export { PACKAGE_VERSION }
export { createNotivora } from './create.js'
export type { CreateNotivoraConfig, NotivoraClient, NotivoraClientFor } from './create.js'
export type { ConfigGetResult, RuntimeConfigApi } from '../runtime/config.js'
export { resolveProviderCredentials } from '../runtime/secrets.js'
export type { ProviderStatus } from '../runtime/secrets.js'
export { migrate, migrateStatus } from '../storage/migrate.js'
export type { MigrateOptions, MigrateStatus } from '../storage/migrate.js'
export { FeatureSelectionError, resolveFeatureSelection } from '../features/registry.js'
export { NotivoraError, isNotivoraError } from '../errors.js'
export { DEFAULT_AUTO_MIGRATE } from './defaults.js'
export type { SendInput, SendResult, SendChannel, SendCategory } from '../send/types.js'
