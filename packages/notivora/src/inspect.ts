import { readFileSync } from 'node:fs'
import path from 'node:path'

export interface InspectReport {
  preset: 'transactional-email' | 'workspace' | 'inbox'
  why: string
  next: string[]
  bridges: string[]
  warning: string | null
}

function dependencyNames(pkg: Record<string, unknown>): Set<string> {
  const names = new Set<string>()
  for (const field of ['dependencies', 'devDependencies']) {
    const value = pkg[field]
    if (value && typeof value === 'object') {
      for (const name of Object.keys(value as Record<string, unknown>)) names.add(name)
    }
  }
  return names
}

export function inspectPackage(cwd: string): InspectReport {
  const file = path.join(cwd, 'package.json')
  let pkg: Record<string, unknown> = {}
  try {
    pkg = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
  } catch {
    pkg = {}
  }
  const names = dependencyNames(pkg)
  const bridges: string[] = []
  if (names.has('filevora') || names.has('genvora')) bridges.push('actorNotice')

  let preset: InspectReport['preset'] = 'inbox'
  let why = 'No authvora or payvora dependency. Suggest inbox.'
  let warning: string | null = null

  if (names.has('authvora')) {
    preset = 'transactional-email'
    why = 'package.json depends on authvora. Suggest transactional-email and createAuthvoraSendMail.'
    bridges.push('createAuthvoraSendMail', 'bindAuthvoraMemberRemoved')
  } else if (names.has('payvora')) {
    preset = 'workspace'
    why = 'package.json depends on payvora. Suggest workspace and payvoraOwnerNotice.'
    bridges.push('payvoraOwnerNotice')
  } else if (!names.has('filevora') && !names.has('genvora')) {
    warning = 'No product named in package.json. Suggest inbox, never all.'
  }

  if (names.has('payvora') && !bridges.includes('payvoraOwnerNotice')) {
    bridges.push('payvoraOwnerNotice')
  }

  return {
    preset,
    why,
    next: [`notivora init --preset ${preset} --dry-run`, 'notivora migrate', 'notivora doctor --json'],
    bridges,
    warning,
  }
}
