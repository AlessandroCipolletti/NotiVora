import type { ScenarioParity } from './catalog.js'

export class ScenarioError extends Error {
  requestIds: string[]
  parity?: ScenarioParity

  constructor(message: string, extras?: { requestIds?: string[]; parity?: ScenarioParity }) {
    super(message)
    this.name = 'ScenarioError'
    this.requestIds = extras?.requestIds ?? []
    this.parity = extras?.parity
  }
}
