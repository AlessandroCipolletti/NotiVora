import { PACKAGE_VERSION } from '../version.js'

export { PACKAGE_VERSION }

export const NOT_IMPLEMENTED = 'NOT_IMPLEMENTED'

/** Throws until a later step implements HTTP. Does not open a database. */
export function createNotivoraHandler(): never {
  throw new Error(NOT_IMPLEMENTED)
}
