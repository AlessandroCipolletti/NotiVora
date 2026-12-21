import { sesPeerInstalled } from '../dist/channels/ses.js'
import { scenarios, type Scenario } from './catalog.js'
import { ScenarioError, ScenarioSkip } from './errors.js'
import { writeReport, type ReportEntry } from './report.js'
import {
  collectSecrets,
  invalidSecretReason,
  missingRequires,
  redact,
} from './safety.js'

export interface SuiteFlags {
  providers: string[]
  scenarios: string[]
  report?: string
}

export function parseFlags(argv: string[]): SuiteFlags {
  const flags: SuiteFlags = { providers: [], scenarios: [] }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? ''
    const value = argv[index + 1]
    if (arg === '--provider' || arg === '--scenario' || arg === '--report') {
      if (!value || value.startsWith('--')) {
        throw new Error(`${arg} needs a value`)
      }
      index += 1
      if (arg === '--provider') flags.providers.push(value)
      if (arg === '--scenario') flags.scenarios.push(value)
      if (arg === '--report') flags.report = value
      continue
    }
    throw new Error(`Unknown argument ${arg}`)
  }
  return flags
}

function selected(scenario: Scenario, flags: SuiteFlags): boolean {
  if (flags.providers.length > 0 && !flags.providers.includes(scenario.provider)) return false
  if (flags.scenarios.length > 0 && !flags.scenarios.includes(scenario.id)) return false
  return true
}

export async function runSuite(flags: SuiteFlags, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const unknownProviders = flags.providers.filter((id) => !scenarios.some((scenario) => scenario.provider === id))
  if (unknownProviders.length > 0) {
    throw new Error(`Unknown provider ${unknownProviders.join(', ')}`)
  }
  const unknownScenarios = flags.scenarios.filter((id) => !scenarios.some((scenario) => scenario.id === id))
  if (unknownScenarios.length > 0) {
    throw new Error(`Unknown scenario ${unknownScenarios.join(', ')}`)
  }

  const chosen = scenarios.filter((scenario) => selected(scenario, flags))
  if (chosen.length === 0) {
    throw new Error('No scenarios match the filters')
  }

  const secrets = collectSecrets(env)
  const invalid = invalidSecretReason(env, chosen.flatMap((scenario) => scenario.requires))
  if (invalid) {
    throw new Error(invalid)
  }

  const entries: ReportEntry[] = []
  for (const scenario of chosen) {
    const started = Date.now()
    if (scenario.skipReason) {
      const reason = redact(scenario.skipReason, secrets)
      console.log(`skipped: ${scenario.id} — ${reason}`)
      entries.push({
        id: scenario.id,
        provider: scenario.provider,
        status: 'skipped',
        reason,
        durationMs: Date.now() - started,
        requestIds: [],
      })
      continue
    }

    const missing = missingRequires(scenario.requires, env)
    if (missing.length > 0) {
      const reason = redact(`${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not set`, secrets)
      console.log(`skipped: ${scenario.id} — ${reason}`)
      entries.push({
        id: scenario.id,
        provider: scenario.provider,
        status: 'skipped',
        reason,
        durationMs: Date.now() - started,
        requestIds: [],
      })
      continue
    }

    if (scenario.provider === 'ses' && !(await sesPeerInstalled())) {
      const reason = '@aws-sdk/client-sesv2 is not installed'
      console.log(`skipped: ${scenario.id} — ${reason}`)
      entries.push({
        id: scenario.id,
        provider: scenario.provider,
        status: 'skipped',
        reason,
        durationMs: Date.now() - started,
        requestIds: [],
      })
      continue
    }

    try {
      const result = await withSuiteEnv(env, () => scenario.run(env))
      entries.push({
        id: scenario.id,
        provider: scenario.provider,
        status: 'passed',
        durationMs: Date.now() - started,
        requestIds: result.requestIds,
        ...(result.parity ? { parity: result.parity } : {}),
      })
      console.log(`passed: ${scenario.id}`)
    } catch (error) {
      if (error instanceof ScenarioSkip) {
        const reason = redact(error.message, secrets)
        console.log(`skipped: ${scenario.id} — ${reason}`)
        entries.push({
          id: scenario.id,
          provider: scenario.provider,
          status: 'skipped',
          reason,
          durationMs: Date.now() - started,
          requestIds: [],
        })
        continue
      }
      const message = redact(error instanceof Error ? error.message : 'scenario failed', secrets)
      const failed = error instanceof ScenarioError ? error : undefined
      entries.push({
        id: scenario.id,
        provider: scenario.provider,
        status: 'failed',
        reason: message,
        durationMs: Date.now() - started,
        requestIds: failed?.requestIds ?? [],
        ...(failed?.parity ? { parity: failed.parity } : {}),
      })
      console.error(`failed: ${scenario.id} — ${message}`)
    }
  }

  if (flags.report) writeReport(flags.report, entries, secrets)

  if (entries.some((entry) => entry.status === 'failed')) return 1
  return 0
}

async function withSuiteEnv<T>(env: NodeJS.ProcessEnv, run: () => Promise<T>): Promise<T> {
  if (env === process.env) return run()
  const previous = new Map<string, string | undefined>()
  for (const [key, value] of Object.entries(env)) {
    previous.set(key, process.env[key])
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  try {
    return await run()
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}
