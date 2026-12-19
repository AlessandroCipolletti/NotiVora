export class StorageError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'StorageError'
    this.code = code
  }
}

export function peerMissing(packageName: string): StorageError {
  return new StorageError('PEER_MISSING', `Optional package "${packageName}" is not installed.`)
}
