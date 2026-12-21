import type { FetchLike } from '../channels/resend.js'

export const SEND_TIMEOUT_MS = 60_000

export function withSendTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('TRANSPORT_TIMEOUT'))
    }, timeoutMs)
    work.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

export function fetchWithTimeout(fetchImpl: FetchLike, timeoutMs: number = SEND_TIMEOUT_MS): FetchLike {
  return async (input, init) => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    const signal = init?.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal
    try {
      return await fetchImpl(input, { ...init, signal })
    } finally {
      clearTimeout(timer)
    }
  }
}
