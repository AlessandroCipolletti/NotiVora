import { readManifest } from '../manifest/index.js'
import { featureListReport, formatFeatureList, planDisable, planEnable } from '../features/list.js'
import { resolveFeatureSelection } from '../features/registry.js'
import { FeatureSelectionError } from '../features/selection.js'
import { inspectPackage } from '../inspect.js'
import { applyInit, planInit, type InitRecipe } from '../init.js'
import { runDoctor } from '../doctor.js'
import { migrate, migrateStatus } from '../storage/migrate.js'
import { createNotivora } from '../server/create.js'
import { isNotivoraError, NotivoraError } from '../errors.js'
import { mcpCli } from '../mcp/cli.js'
import { closeAllSharedDrivers } from '../storage/shared.js'

const HELP = `Usage: notivora <command> [--json]

Self-hosted notification SDK. No NotiVora account and no hosted control plane.

Commands:
  inspect     Suggest the inbox preset and host helpers
  init        Plan or write host files for a preset
  doctor      Check configuration
  manifest    Print the capability manifest
  features    List, plan, or apply a feature change
  migrate     Create tables for the selected features
  dispatch    Claim at most 100 due deliveries and exit
  mcp         Diagnostic tools only. Does not send a notification

Options:
  --help      Show this help and exit 0
  --json      Print JSON
  --cwd dir   Directory for inspect and init
`

interface Parsed {
  flags: Set<string>
  options: Record<string, string>
  positionals: string[]
}

function parseArgs(args: string[]): Parsed {
  const flags = new Set<string>()
  const options: Record<string, string> = {}
  const positionals: string[] = []
  const valueFlags = new Set(['--cwd', '--preset', '--features', '--recipe'])
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? ''
    if (!arg.startsWith('-')) {
      positionals.push(arg)
      continue
    }
    if (valueFlags.has(arg)) {
      const value = args[index + 1]
      if (!value || value.startsWith('-')) throw new Error(`${arg} requires a value.`)
      options[arg] = value
      index += 1
      continue
    }
    flags.add(arg)
  }
  return { flags, options, positionals }
}

function print(value: unknown, json: boolean): void {
  if (json || typeof value !== 'string') process.stdout.write(`${JSON.stringify(value, null, 2)}\n`)
  else process.stdout.write(value.endsWith('\n') ? value : `${value}\n`)
}

function currentFeatures(parsed: Parsed): string | undefined {
  return parsed.options['--features'] ?? process.env.NOTIVORA_FEATURES
}

function recipeOf(value: string | undefined): InitRecipe {
  if (!value) return 'node'
  if (value === 'node' || value === 'express' || value === 'next') return value
  throw new NotivoraError('INVALID_RECIPE', 'recipe must be node, express, or next.')
}

export async function main(argv: string[]): Promise<number> {
  const args = argv.slice(2)
  if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
    process.stdout.write(HELP)
    return 0
  }
  const parsed = parseArgs(args)
  const json = parsed.flags.has('--json')
  const cwd = parsed.options['--cwd'] ?? process.cwd()
  const command = parsed.positionals[0]

  try {
    if (command === 'inspect') {
      print(inspectPackage(cwd), true)
      return 0
    }
    if (command === 'manifest') {
      print(readManifest(), true)
      return 0
    }
    if (command === 'features' && parsed.positionals[1] === 'list') {
      const report = featureListReport(process.env.NOTIVORA_FEATURES)
      if (json) print(report, true)
      else process.stdout.write(formatFeatureList(report))
      return 0
    }
    if (command === 'features' && parsed.positionals[1] === 'enable') {
      const id = parsed.positionals[2]
      if (!id) throw new Error('features enable requires a feature id.')
      const plan = planEnable(currentFeatures(parsed), id)
      if (parsed.flags.has('--apply')) {
        const databaseUrl = process.env.NOTIVORA_DATABASE_URL
        if (!databaseUrl) {
          throw new NotivoraError('DATABASE_URL_MISSING', 'NOTIVORA_DATABASE_URL is missing.')
        }
        await migrate({ databaseUrl, features: plan.features })
        print(
          {
            ...plan,
            applied: true,
            envLine: `NOTIVORA_FEATURES=${plan.features.join(',')}`,
            dropsTables: false,
          },
          true,
        )
        return 0
      }
      print(plan, true)
      return 0
    }
    if (command === 'features' && parsed.positionals[1] === 'disable') {
      if (parsed.flags.has('--apply')) {
        throw new NotivoraError('DISABLE_APPLY_REJECTED', 'features disable --apply is rejected. Disable does not drop tables.')
      }
      const id = parsed.positionals[2]
      if (!id) throw new Error('features disable requires a feature id.')
      print(planDisable(id), true)
      return 0
    }
    if (command === 'init') {
      const preset = parsed.options['--preset']
      const features = parsed.options['--features']
      const recipe = recipeOf(parsed.options['--recipe'])
      if (parsed.flags.has('--apply')) {
        const plan = applyInit({ cwd, preset, features, recipe, force: parsed.flags.has('--force') })
        print(json ? plan : `Wrote ${plan.files.env} and ${plan.files.module}`, json)
        return 0
      }
      const plan = planInit({ cwd, preset, features, recipe })
      if (json) print(plan, true)
      else process.stdout.write(`${plan.env}\n${plan.module}`)
      return 0
    }
    if (command === 'doctor') {
      const report = await runDoctor({
        databaseUrl: process.env.NOTIVORA_DATABASE_URL,
        features: process.env.NOTIVORA_FEATURES,
      })
      print(report, true)
      return report.ok ? 0 : 1
    }
    if (command === 'migrate' && parsed.positionals[1] === 'status') {
      const features = currentFeatures(parsed)
      const databaseUrl = process.env.NOTIVORA_DATABASE_URL
      if (!databaseUrl) throw new Error('NOTIVORA_DATABASE_URL is missing.')
      print(await migrateStatus({ databaseUrl, features: features ?? '' }), true)
      return 0
    }
    if (command === 'migrate') {
      const features = currentFeatures(parsed)
      const databaseUrl = process.env.NOTIVORA_DATABASE_URL
      if (!databaseUrl) throw new Error('NOTIVORA_DATABASE_URL is missing.')
      resolveFeatureSelection(features)
      print(await migrate({ databaseUrl, features: features ?? '' }), true)
      return 0
    }
    if (command === 'mcp') {
      return mcpCli({ json, env: process.env })
    }
    if (command === 'dispatch') {
      const databaseUrl = process.env.NOTIVORA_DATABASE_URL
      if (!databaseUrl) {
        throw new NotivoraError('DATABASE_URL_MISSING', 'NOTIVORA_DATABASE_URL is missing.')
      }
      const features = process.env.NOTIVORA_FEATURES
      const client = features
        ? createNotivora({ databaseUrl, features })
        : createNotivora({ databaseUrl, features: 'inbox' })
      try {
        const result = await client.dispatch()
        print(json ? result : `dispatched ${result.claimed}`, json)
        return 0
      } finally {
        await client.close()
      }
    }
    process.stderr.write(`Unknown command: ${command}\n`)
    process.stderr.write(HELP)
    return 1
  } catch (error) {
    const code = error instanceof FeatureSelectionError || isNotivoraError(error) ? error.code : 'ERROR'
    const message = error instanceof Error ? error.message : String(error)
    if (json) print({ ok: false, code, message }, true)
    else process.stderr.write(`${code}: ${message}\n`)
    return 1
  } finally {
    await closeAllSharedDrivers()
  }
}
