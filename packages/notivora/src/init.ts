import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { CORE_FEATURE, FEATURES, FEATURE_PRESETS, resolveFeatureSelection } from './features/registry.js'
import { FeatureSelectionError } from './features/selection.js'
import { NotivoraError } from './errors.js'

export type InitRecipe = 'node' | 'express' | 'next'

export interface InitPlan {
  env: string
  module: string
  files: { env: string; module: string }
}

function envKeys(features: string | readonly string[]): string[] {
  const selected = resolveFeatureSelection(features)
  const keys = new Set<string>(CORE_FEATURE.env)
  for (const id of selected) {
    for (const key of FEATURES[id].env) keys.add(key)
  }
  return [...keys]
}

function hostDependsOnAuthvora(cwd: string): boolean {
  try {
    const pkg = JSON.parse(readFileSync(path.join(cwd, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
      devDependencies?: Record<string, string>
    }
    return Boolean(pkg.dependencies?.authvora || pkg.devDependencies?.authvora)
  } catch {
    return false
  }
}

function featuresLiteral(preset: string | undefined, features: string | undefined): string {
  if (preset) return `'${preset}'`
  return `'${features}'`
}

export function planInit(options: {
  cwd: string
  preset?: string
  features?: string
  recipe?: InitRecipe
}): InitPlan {
  if (!options.preset && !options.features) {
    throw new FeatureSelectionError(
      'FEATURES_NOT_CONFIGURED',
      `init requires --preset or --features. Valid presets: ${Object.keys(FEATURE_PRESETS).join(', ')}.`,
    )
  }
  const selection = options.preset ?? options.features ?? ''
  const selected = resolveFeatureSelection(selection)
  const recipe = options.recipe ?? 'node'
  const env = envKeys(selection)
    .map((key) => `${key}=`)
    .join('\n')
  const assignSendMail =
    hostDependsOnAuthvora(options.cwd) &&
    (selected.includes('resend') || selected.includes('smtp') || selected.includes('ses')) &&
    selected.includes('templates')
  const recipeNote =
    recipe === 'express'
      ? '// Mount the handler with the host Express app. This recipe is host wiring, not a second API.\n'
      : recipe === 'next'
        ? '// Mount the handler from a Next.js route. This recipe is host wiring, not a second API.\n'
        : '// Mount the handler on the host HTTP server.\n'
  const serverImport = assignSendMail
    ? "import { createNotivora, createAuthvoraSendMail } from 'notivora/server'"
    : "import { createNotivora } from 'notivora/server'"
  const sendMailExport = assignSendMail
    ? `
export const sendMail = createAuthvoraSendMail({
  notifications: notivora,
  publicBaseUrl: process.env.PUBLIC_BASE_URL ?? '',
  appName: process.env.APP_NAME ?? 'App',
})
`
    : ''
  const routingBlock = selected.includes('routing')
    ? `,
  routing: {
    security: { mode: 'all', channels: ['email', 'in_app'] },
    transactional: { mode: 'fallback', channels: ['email', 'in_app'] },
    product: { mode: 'all', channels: ['in_app', 'email', 'web_push'] },
  }`
    : ''
  const audiencesBlock = selected.includes('audiences')
    ? `,
  resolveTenantRecipients: async () => {
    throw new Error('Return tenant members from resolveTenantRecipients.')
  }`
    : ''
  const publicBaseUrlBlock = selected.includes('actions')
    ? `,
  publicBaseUrl: process.env.NOTIVORA_PUBLIC_BASE_URL ?? ''`
    : ''
  const onActionBlock = selected.includes('actions')
    ? `,
  onAction: async () => {
    throw new Error('Apply the action once. This callback must be idempotent.')
  }`
    : ''
  const onReplyBlock = selected.includes('replies')
    ? `,
  onReply: async () => {
    throw new Error('Handle the reply once. This callback must be idempotent.')
  }`
    : ''
  const module = `${recipeNote}${serverImport}
import { createNotivoraHandler } from 'notivora/http'

export const notivora = createNotivora({
  databaseUrl: process.env.NOTIVORA_DATABASE_URL ?? '',
  features: ${featuresLiteral(options.preset, options.features)}${routingBlock}${audiencesBlock}${publicBaseUrlBlock}${onActionBlock}${onReplyBlock},
})
${sendMailExport}
export const notivoraHandler = createNotivoraHandler({
  notifications: notivora,
  authenticate: async () => null, // Host maps its admin onto configureScope.
})
`
  return {
    env: `${env}\n`,
    module,
    files: { env: '.env.example', module: 'notivora.host.ts' },
  }
}

export function applyInit(options: {
  cwd: string
  preset?: string
  features?: string
  recipe?: InitRecipe
  force?: boolean
}): InitPlan {
  const plan = planInit(options)
  for (const relative of [plan.files.env, plan.files.module]) {
    const target = path.join(options.cwd, relative)
    if (existsSync(target) && !options.force) {
      throw new NotivoraError('INIT_EXISTS', `${relative} already exists. Re-run with --force to overwrite.`)
    }
  }
  writeFileSync(path.join(options.cwd, plan.files.env), plan.env)
  writeFileSync(path.join(options.cwd, plan.files.module), plan.module)
  return plan
}
