import { PACKAGE_VERSION } from '../version.js'

export { PACKAGE_VERSION }
export { migrate, migrateStatus } from '../storage/migrate.js'
export type { MigrateOptions, MigrateStatus } from '../storage/migrate.js'
export { FeatureSelectionError, resolveFeatureSelection } from '../features/registry.js'

export const NOT_IMPLEMENTED = 'NOT_IMPLEMENTED'

/** Throws until a later step implements the runtime. Does not open a database. */
export function createNotivora(): never {
  throw new Error(NOT_IMPLEMENTED)
}

/** Importing this module does not open a database. autoMigrate defaults to false. */
export const DEFAULT_AUTO_MIGRATE = false
