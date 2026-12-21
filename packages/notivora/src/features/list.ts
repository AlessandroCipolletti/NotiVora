import { CONNECTION_ROUTES, UNSUPPORTED_FEATURE_IDS } from './ids.js'
import { CORE_FEATURE, FEATURES, FEATURE_IDS, FEATURE_PRESETS, resolveFeatureSelection, type FeatureId } from './registry.js'
import { FeatureSelectionError } from './selection.js'
import { hasConnectionFeature } from '../endpoints.js'
import { secretKeysFor } from '../runtime/providers.js'

export interface FeatureListEntry {
  id: FeatureId
  summary: string
  requires: { all: readonly FeatureId[]; any: readonly FeatureId[] }
  tables: readonly string[]
  routes: readonly string[]
  env: readonly string[]
  inbound: boolean
  providerGroup: 'email' | 'sms' | null
  docs: string
  selected: boolean
  runtimeConfigurable: true
  configRoutes: readonly string[]
  secretKeys: readonly string[]
  webhookPath: string | null
  tenantWebhookPath: string | null
}

export interface FeaturePresetEntry {
  id: string
  features: readonly FeatureId[]
  tables: number
  routes: number
}

export interface FeatureListReport {
  features: FeatureListEntry[]
  presets: FeaturePresetEntry[]
  core: {
    tables: readonly string[]
    routes: readonly string[]
    env: readonly string[]
  }
}

export function tablesFor(features: readonly FeatureId[]): string[] {
  const tables = [...CORE_FEATURE.tables]
  for (const id of features) tables.push(...FEATURES[id].tables)
  return [...new Set(tables)]
}

export function routesFor(features: readonly FeatureId[]): string[] {
  const routes: string[] = CORE_FEATURE.routes.filter((route) => route === 'GET /notivora/health')
  if (hasConnectionFeature(features)) routes.push(...CONNECTION_ROUTES)
  for (const id of features) routes.push(...FEATURES[id].routes)
  return [...new Set(routes)]
}

export function envFor(features: readonly FeatureId[]): string[] {
  const env = [...CORE_FEATURE.env]
  for (const id of features) env.push(...FEATURES[id].env)
  return [...new Set(env)]
}

function webhookPaths(id: FeatureId, inbound: boolean): { webhookPath: string | null; tenantWebhookPath: string | null } {
  if (!inbound) return { webhookPath: null, tenantWebhookPath: null }
  const install =
    id === 'resend'
      ? 'POST /notivora/webhooks/resend'
      : id === 'ses'
        ? 'POST /notivora/webhooks/ses'
        : id === 'twilio-sms' || id === 'twilio-whatsapp'
          ? 'POST /notivora/webhooks/twilio'
          : id === 'telegram'
            ? 'POST /notivora/webhooks/telegram'
            : id === 'vonage-sms'
              ? 'POST /notivora/webhooks/vonage'
              : id === 'slack'
                ? 'POST /notivora/webhooks/slack'
                : id === 'discord'
                  ? 'POST /notivora/webhooks/discord'
                  : null
  if (!install) return { webhookPath: null, tenantWebhookPath: null }
  return { webhookPath: install, tenantWebhookPath: `${install}/:tenantId` }
}

export function featureListReport(selection?: string | readonly string[] | null): FeatureListReport {
  let selected = new Set<FeatureId>()
  if (selection !== undefined && selection !== null && !(typeof selection === 'string' && selection.trim() === '')) {
    selected = new Set(resolveFeatureSelection(selection))
  }
  return {
    features: FEATURE_IDS.map((id) => {
      const feature = FEATURES[id]
      return {
        id,
        summary: feature.summary,
        requires: feature.requires,
        tables: feature.tables,
        routes: feature.routes,
        env: feature.env,
        inbound: feature.inbound,
        providerGroup: feature.providerGroup,
        docs: feature.docs,
        selected: selected.has(id),
        runtimeConfigurable: true,
        secretKeys: secretKeysFor(id),
        ...webhookPaths(id, feature.inbound),
        configRoutes: [
          'GET /notivora/config',
          'GET /notivora/config/tenants/:tenantId',
          'PUT /notivora/config/features',
          'PUT /notivora/config/available',
          'PUT /notivora/config/tenants/:tenantId/features',
          'PUT /notivora/config/secrets/:provider',
          'PUT /notivora/config/tenants/:tenantId/secrets/:provider',
          'DELETE /notivora/config/secrets/:provider',
          'DELETE /notivora/config/tenants/:tenantId/secrets/:provider',
        ],
      }
    }),
    presets: (Object.keys(FEATURE_PRESETS) as Array<keyof typeof FEATURE_PRESETS>).map((id) => {
      const features = FEATURE_PRESETS[id]
      return {
        id,
        features,
        tables: tablesFor(features).length,
        routes: routesFor(features).length,
      }
    }),
    core: {
      tables: CORE_FEATURE.tables,
      routes: CORE_FEATURE.routes.filter((route) => route === 'GET /notivora/health'),
      env: CORE_FEATURE.env,
    },
  }
}

export function formatFeatureList(report: FeatureListReport): string {
  const features = report.features
    .map((feature) => `${feature.selected ? '*' : ' '} ${feature.id} — ${feature.summary}`)
    .join('\n')
  const presets = report.presets.map((preset) => `${preset.id} — ${preset.features.join(', ')}`).join('\n')
  return `${features}\n\nPresets\n${presets}\n`
}

export function planEnable(current: string | readonly string[] | undefined, add: string): {
  features: FeatureId[]
  tables: string[]
  routes: string[]
  env: string[]
} {
  const before = current ? resolveFeatureSelection(current) : []
  const after = resolveFeatureSelection([...(typeof current === 'string' ? current.split(',') : current ?? []), add])
  const beforeSet = new Set(before)
  const added = after.filter((id) => !beforeSet.has(id))
  const tables = new Set<string>()
  const routes = new Set<string>()
  const env = new Set<string>()
  const existingTables = new Set(tablesFor(before))
  for (const id of added) {
    for (const table of FEATURES[id].tables) {
      if (!existingTables.has(table)) tables.add(table)
    }
    for (const route of FEATURES[id].routes) routes.add(route)
    for (const key of FEATURES[id].env) env.add(key)
  }
  return { features: after, tables: [...tables], routes: [...routes], env: [...env] }
}

export function planDisable(id: string): {
  disable: string
  dropsTables: false
  liveState: string
  note: string
} {
  if ((UNSUPPORTED_FEATURE_IDS as readonly string[]).includes(id)) {
    throw new FeatureSelectionError('UNSUPPORTED_FEATURE', `Feature "${id}" is unsupported.`)
  }
  if (!(FEATURE_IDS as readonly string[]).includes(id)) {
    throw new FeatureSelectionError('UNKNOWN_FEATURE', `Unknown feature "${id}".`)
  }
  return {
    disable: id,
    dropsTables: false,
    liveState: FEATURES[id as FeatureId].liveState,
    note: 'Disable does not drop tables.',
  }
}
