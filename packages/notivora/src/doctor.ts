import { resolveFeatureSelection } from './features/registry.js'
import { openDriver } from './storage/driver.js'

export interface DoctorReport {
  ok: boolean
  database: 'up' | 'down'
  databaseConfigured: boolean
  features: string[]
  next: string[]
}

export async function runDoctor(options: {
  databaseUrl?: string
  features?: string | readonly string[]
}): Promise<DoctorReport> {
  const databaseUrl = options.databaseUrl ?? process.env.NOTIVORA_DATABASE_URL
  const featuresInput = options.features ?? process.env.NOTIVORA_FEATURES
  const features = resolveFeatureSelection(featuresInput)
  const next = ['notivora migrate', 'notivora doctor --json']
  if (!databaseUrl) {
    return {
      ok: false,
      database: 'down',
      databaseConfigured: false,
      features,
      next: ['Set NOTIVORA_DATABASE_URL', ...next],
    }
  }
  try {
    const driver = await openDriver(databaseUrl)
    try {
      await driver.get('SELECT 1 AS ok')
    } finally {
      await driver.close()
    }
    return {
      ok: true,
      database: 'up',
      databaseConfigured: true,
      features,
      next,
    }
  } catch {
    return {
      ok: false,
      database: 'down',
      databaseConfigured: true,
      features,
      next,
    }
  }
}
