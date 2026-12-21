import assert from 'node:assert/strict'
import test from 'node:test'
import type { FetchLike } from '../dist/channels/resend.js'
import { fetchWithTimeout, withSendTimeout } from '../dist/send/timeout.js'

test('withSendTimeout rejects a send that never resolves', async () => {
  await assert.rejects(() => withSendTimeout(new Promise(() => undefined), 25), /TRANSPORT_TIMEOUT/)
})

test('withSendTimeout returns a send that finishes in time', async () => {
  assert.equal(await withSendTimeout(Promise.resolve('ok'), 25), 'ok')
})

test('fetchWithTimeout aborts a fetch that never resolves', async () => {
  const hanging: FetchLike = (_input, init) =>
    new Promise((_resolve, reject) => {
      const signal = init?.signal
      if (!signal) return
      if (signal.aborted) {
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
        return
      }
      signal.addEventListener('abort', () => {
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
      })
    })

  await assert.rejects(() => fetchWithTimeout(hanging, 25)('https://example.test/hang'), /aborted/)
})

test('fetchWithTimeout leaves a finished fetch alone', async () => {
  const fetchImpl: FetchLike = async () => new Response('ok', { status: 200 })
  const response = await fetchWithTimeout(fetchImpl, 25)('https://example.test/ok')
  assert.equal(response.status, 200)
  assert.equal(await response.text(), 'ok')
})
