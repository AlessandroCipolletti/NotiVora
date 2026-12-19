export class NotivoraError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'NotivoraError'
    this.code = code
  }
}

export function isNotivoraError(error: unknown): error is NotivoraError {
  return error instanceof NotivoraError
}
