import { NotivoraError } from './errors.js'
import { isSendChannel } from './send/channels.js'
import { SEND_CATEGORIES, type SendCategory, type SendChannel } from './send/types.js'

export const ROUTING_MODES = ['all', 'fallback'] as const
export type RoutingMode = (typeof ROUTING_MODES)[number]

export interface RoutingRule {
  mode: RoutingMode
  channels: SendChannel[]
}

export interface RoutingConfig {
  security?: RoutingRule
  transactional?: RoutingRule
  product?: RoutingRule
  byTemplate?: Record<string, RoutingRule>
}

function requireRule(rule: unknown, path: string): RoutingRule {
  if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
    throw new NotivoraError('INVALID_INPUT', `${path} must be a routing rule.`)
  }
  const value = rule as { mode?: unknown; channels?: unknown }
  if (value.mode !== 'all' && value.mode !== 'fallback') {
    throw new NotivoraError('INVALID_INPUT', `${path}.mode must be all or fallback.`)
  }
  if (!Array.isArray(value.channels) || value.channels.length === 0) {
    throw new NotivoraError('INVALID_INPUT', `${path}.channels must be a non-empty list.`)
  }
  const channels: SendChannel[] = []
  for (const channel of value.channels) {
    if (typeof channel !== 'string' || !isSendChannel(channel)) {
      throw new NotivoraError('INVALID_INPUT', `${path}.channels contains an unknown channel.`)
    }
    if (!channels.includes(channel)) channels.push(channel)
  }
  return { mode: value.mode, channels }
}

export function normalizeRoutingConfig(input: RoutingConfig | undefined): RoutingConfig | undefined {
  if (input === undefined) return undefined
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new NotivoraError('INVALID_INPUT', 'routing must be an object.')
  }
  const routing: RoutingConfig = {}
  for (const category of SEND_CATEGORIES) {
    if (input[category] !== undefined) routing[category] = requireRule(input[category], `routing.${category}`)
  }
  if (input.byTemplate !== undefined) {
    if (!input.byTemplate || typeof input.byTemplate !== 'object' || Array.isArray(input.byTemplate)) {
      throw new NotivoraError('INVALID_INPUT', 'routing.byTemplate must be an object.')
    }
    const byTemplate: Record<string, RoutingRule> = {}
    for (const [templateId, rule] of Object.entries(input.byTemplate)) {
      if (templateId.trim() === '') {
        throw new NotivoraError('INVALID_INPUT', 'routing.byTemplate keys must be template ids.')
      }
      byTemplate[templateId] = requireRule(rule, `routing.byTemplate.${templateId}`)
    }
    routing.byTemplate = byTemplate
  }
  return routing
}

export function resolveRoutingRule(options: {
  routing?: RoutingConfig
  category: SendCategory
  templateId?: string | null
}): RoutingRule | undefined {
  if (options.templateId && options.routing?.byTemplate?.[options.templateId]) {
    return options.routing.byTemplate[options.templateId]
  }
  return options.routing?.[options.category]
}
