import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createNotivora,
  type NotivoraClient,
  type NotivoraClientFor,
  type SendInputFor,
} from '../dist/server/index.js'
import type { SendInput } from '../dist/types/index.js'

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
type Expect<T extends true> = T
type TemplateField<T> = T extends { template?: infer V } ? V : never

export type ClientTypeAssertions = [
  Expect<Equal<NotivoraClientFor<string>, NotivoraClient>>,
  Expect<Equal<NotivoraClientFor<'in-app,templates'>, NotivoraClient>>,
  Expect<Equal<NotivoraClientFor<string, false>, NotivoraClient>>,
  Expect<Equal<NotivoraClientFor<'inbox', false>['migrate'], NotivoraClient['migrate']>>,
  Expect<Equal<NotivoraClientFor<'inbox', false>['config'], NotivoraClient['config']>>,
  Expect<Equal<TemplateField<SendInputFor<'inbox'>>, undefined>>,
  Expect<Equal<TemplateField<SendInputFor<'in-app,templates'>>, string>>,
  Expect<Equal<SendInputFor<string>, SendInput>>,
]

test('runtime config default keeps the full client surface', () => {
  const client = createNotivora({ databaseUrl: 'sqlite::memory:', features: 'inbox' })
  assert.equal(typeof client.migrate, 'function')
  assert.equal(typeof client.doctor, 'function')
  assert.equal(typeof client.config.get, 'function')
  assert.equal(typeof client.config.setFeatures, 'function')
  assert.equal(typeof client.config.setAvailableFeatures, 'function')
})

test('a literal inbox client still accepts inline send input', () => {
  const client = createNotivora({ databaseUrl: 'sqlite::memory:', features: 'inbox' })
  assert.equal(typeof client.send, 'function')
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
