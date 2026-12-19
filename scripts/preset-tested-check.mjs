import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { FEATURE_PRESETS } from '../packages/notivora/dist/features/registry.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function readJson(relativePath) {
  return JSON.parse(readFileSync(path.join(root, relativePath), 'utf8'))
}

export function untestedMembers(preset, capabilities) {
  const members = FEATURE_PRESETS[preset]
  if (!members) throw new Error(`Unknown preset ${preset}.`)
  return members.filter((id) => capabilities.features?.[id]?.tested !== true)
}

export function assertPresetMembersTested(preset, capabilities) {
  const missing = untestedMembers(preset, capabilities)
  if (missing.length > 0) {
    throw new Error(
      `preset ${preset} cannot be marked tested while these members are untested: ${missing.join(', ')}.`,
    )
  }
}

export function assertTestedPresetsHaveTestedMembers(capabilities) {
  for (const [preset, value] of Object.entries(capabilities.presets ?? {})) {
    if (value?.tested === true) assertPresetMembersTested(preset, capabilities)
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const distRegistry = path.join(root, 'packages/notivora/dist/features/registry.js')
  if (!existsSync(distRegistry)) {
    console.error('packages/notivora/dist is missing. Run pnpm build first.')
    process.exit(1)
  }

  const capabilities = readJson('docs/agents/capabilities.json')
  const requested = process.argv.slice(2)
  if (requested.length === 0) {
    try {
      assertTestedPresetsHaveTestedMembers(capabilities)
    } catch (error) {
      console.error(error instanceof Error ? error.message : error)
      process.exit(1)
    }
  } else {
    for (const preset of requested) {
      try {
        assertPresetMembersTested(preset, capabilities)
        console.log(`preset ${preset} members are tested.`)
      } catch (error) {
        console.error(error instanceof Error ? error.message : error)
        process.exit(1)
      }
    }
  }
}
