import type { FeatureId } from './ids.js'

export type ProviderGroup = 'email' | 'sms' | null
export type EndpointScope = 'subject' | 'tenant' | null

export interface FeatureDefinition {
  id: FeatureId
  summary: string
  requires: { all: readonly FeatureId[]; any: readonly FeatureId[] }
  tables: readonly string[]
  routes: readonly string[]
  env: readonly string[]
  tasks: readonly string[]
  liveState: string
  docs: string
  inbound: boolean
  providerGroup: ProviderGroup
  endpointScope: EndpointScope
}

export interface CoreDefinition {
  id: 'core'
  alwaysOn: true
  summary: string
  requires: { all: readonly []; any: readonly [] }
  tables: readonly string[]
  routes: readonly string[]
  env: readonly string[]
  tasks: readonly string[]
  liveState: string
  docs: string
  inbound: boolean
  providerGroup: null
  endpointScope: null
}
