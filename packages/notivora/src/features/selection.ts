import {
  EMAIL_GROUP_IDS,
  FEATURE_IDS,
  SMS_GROUP_IDS,
  UNSUPPORTED_FEATURE_IDS,
  type FeatureId,
} from './ids.js'
import { FEATURES } from './catalog.js'
import { FEATURE_PRESETS, type FeaturePresetName } from './presets.js'

export type FeatureSelectionCode =
  | 'FEATURES_NOT_CONFIGURED'
  | 'UNKNOWN_FEATURE'
  | 'UNSUPPORTED_FEATURE'
  | 'FEATURE_DEPENDENCY_MISSING'
  | 'PROVIDER_GROUP_CONFLICT'

export class FeatureSelectionError extends Error {
  readonly code: FeatureSelectionCode

  constructor(code: FeatureSelectionCode, message: string) {
    super(message)
    this.name = 'FeatureSelectionError'
    this.code = code
  }
}

const PRESET_NAMES = Object.keys(FEATURE_PRESETS) as FeaturePresetName[]

function isPresetName(token: string): token is FeaturePresetName {
  return PRESET_NAMES.includes(token as FeaturePresetName)
}

function isFeatureId(token: string): token is FeatureId {
  return (FEATURE_IDS as readonly string[]).includes(token)
}

function isUnsupported(token: string): boolean {
  return (UNSUPPORTED_FEATURE_IDS as readonly string[]).includes(token)
}

function editDistance(left: string, right: string): number {
  const rows: number[][] = []
  for (let row = 0; row <= left.length; row += 1) {
    rows[row] = [row]
  }
  const first = rows[0]
  if (!first) return 0
  for (let column = 0; column <= right.length; column += 1) {
    first[column] = column
  }
  for (let row = 1; row <= left.length; row += 1) {
    const current = rows[row]
    const previous = rows[row - 1]
    if (!current || !previous) continue
    for (let column = 1; column <= right.length; column += 1) {
      const cost = left[row - 1] === right[column - 1] ? 0 : 1
      const insert = (current[column - 1] ?? 0) + 1
      const remove = (previous[column] ?? 0) + 1
      const replace = (previous[column - 1] ?? 0) + cost
      current[column] = Math.min(insert, remove, replace)
    }
  }
  return rows[left.length]?.[right.length] ?? left.length
}

function closestName(token: string): string | null {
  const candidates = [...FEATURE_IDS, ...PRESET_NAMES]
  let best: string | null = null
  let bestScore = 3
  for (const candidate of candidates) {
    const score = editDistance(token, candidate)
    if (score > 0 && score < bestScore) {
      best = candidate
      bestScore = score
    }
  }
  return best
}

function unknownFeature(token: string): FeatureSelectionError {
  const suggestion = closestName(token)
  const hint = suggestion ? ` Did you mean "${suggestion}"?` : ''
  return new FeatureSelectionError(
    'UNKNOWN_FEATURE',
    `Unknown feature "${token}".${hint} Valid features: ${FEATURE_IDS.join(', ')}. Valid presets: ${PRESET_NAMES.join(', ')}. Set NOTIVORA_FEATURES to a valid id or preset.`,
  )
}

function missingAnyRequirement(id: FeatureId, options: readonly FeatureId[]): FeatureSelectionError {
  const listed = options.map((option) => `"${option}"`).join(' or ')
  const first = options[0] ?? 'in-app'
  return new FeatureSelectionError(
    'FEATURE_DEPENDENCY_MISSING',
    `"${id}" requires ${listed}. Set NOTIVORA_FEATURES=…,${first},${id} or add '${first}' to features.`,
  )
}

function groupConflict(group: 'email' | 'sms', selected: readonly FeatureId[]): FeatureSelectionError {
  return new FeatureSelectionError(
    'PROVIDER_GROUP_CONFLICT',
    `Select at most one ${group} provider. Conflicting ids: ${selected.join(', ')}. Set NOTIVORA_FEATURES to one of those ids, not both.`,
  )
}

function tokensFrom(input: string | readonly string[]): string[] {
  const raw = typeof input === 'string' ? input.split(',') : input.flatMap((token) => token.split(','))
  return raw.map((token) => token.trim()).filter((token) => token.length > 0)
}

export function resolveFeatureSelection(
  input?: string | readonly string[] | null,
  options?: { allowProviderGroups?: boolean },
): FeatureId[] {
  if (input === undefined || input === null) {
    throw new FeatureSelectionError(
      'FEATURES_NOT_CONFIGURED',
      'Features are not configured. Set NOTIVORA_FEATURES to a preset or a comma-separated feature list.',
    )
  }
  if (typeof input === 'string' && input.trim() === '') {
    throw new FeatureSelectionError(
      'FEATURES_NOT_CONFIGURED',
      'Features are not configured. Set NOTIVORA_FEATURES to a preset or a comma-separated feature list.',
    )
  }

  const selected = new Set<FeatureId>()
  for (const token of tokensFrom(input)) {
    if (token === 'core') continue
    if (isPresetName(token)) {
      for (const id of FEATURE_PRESETS[token]) selected.add(id)
      continue
    }
    if (isUnsupported(token)) {
      throw new FeatureSelectionError(
        'UNSUPPORTED_FEATURE',
        `"${token}" is not a NotiVora feature. See docs/limitations.md. Set NOTIVORA_FEATURES to a supported id or preset.`,
      )
    }
    if (isFeatureId(token)) {
      selected.add(token)
      continue
    }
    throw unknownFeature(token)
  }

  const ids = FEATURE_IDS.filter((id) => selected.has(id))
  const email = ids.filter((id) => (EMAIL_GROUP_IDS as readonly string[]).includes(id))
  if (!options?.allowProviderGroups && email.length > 1) throw groupConflict('email', email)
  const sms = ids.filter((id) => (SMS_GROUP_IDS as readonly string[]).includes(id))
  if (!options?.allowProviderGroups && sms.length > 1) throw groupConflict('sms', sms)

  for (const id of ids) {
    const feature = FEATURES[id]
    for (const required of feature.requires.all) {
      if (!selected.has(required)) {
        throw new FeatureSelectionError(
          'FEATURE_DEPENDENCY_MISSING',
          `"${id}" requires "${required}". Set NOTIVORA_FEATURES=…,${required},${id} or add '${required}' to features.`,
        )
      }
    }
    if (feature.requires.any.length > 0 && !feature.requires.any.some((required) => selected.has(required))) {
      throw missingAnyRequirement(id, feature.requires.any)
    }
  }
  return ids
}

export function resolveAvailableSelection(input?: string | readonly string[] | null): FeatureId[] {
  return resolveFeatureSelection(input, { allowProviderGroups: true })
}
