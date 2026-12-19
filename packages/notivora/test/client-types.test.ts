import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createNotivora,
  type NotivoraClient,
  type NotivoraClientFor,
} from '../dist/server/index.js'

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
type Expect<T extends true> = T

export type ClientTypeAssertions = [
  Expect<Equal<NotivoraClientFor<'inbox'>, NotivoraClient>>,
  Expect<Equal<NotivoraClientFor<string, false>, NotivoraClient>>,
  Expect<Equal<NotivoraClientFor<'inbox', false>['migrate'], NotivoraClient['migrate']>>,
  Expect<Equal<NotivoraClientFor<'inbox', false>['config'], NotivoraClient['config']>>,
]

test('runtime config default keeps the full client surface', () => {
  const client = createNotivora({ databaseUrl: 'sqlite::memory:', features: 'inbox' })
  assert.equal(typeof client.migrate, 'function')
  assert.equal(typeof client.doctor, 'function')
  assert.equal(typeof client.config.get, 'function')
  assert.equal(typeof client.config.setFeatures, 'function')
})

test('runtimeConfig false still exposes core methods for a literal inbox selection', () => {
  const client = createNotivora({
    databaseUrl: 'sqlite::memory:',
    features: 'inbox',
    runtimeConfig: false,
  })
  assert.equal(typeof client.migrate, 'function')
  assert.equal(typeof client.migrateStatus, 'function')
  assert.equal(typeof client.doctor, 'function')
  assert.equal(typeof client.config.get, 'function')
})
