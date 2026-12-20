import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { FEATURE_IDS, FEATURES } from '../packages/notivora/dist/features/registry.js'
import { featureListReport } from '../packages/notivora/dist/features/list.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function listOrNone(values) {
  return values.length === 0 ? 'none' : values.map((value) => `\`${value}\``).join(', ')
}

function pathOrNone(value) {
  return value ? `\`${value}\`` : 'none'
}

function testedFlag(featureId) {
  const capabilities = JSON.parse(readFileSync(path.join(root, 'packages/notivora/capabilities.json'), 'utf8'))
  return capabilities.features?.[featureId]?.tested === true
}

export function renderFeatureConfigure(featureId) {
  const report = featureListReport()
  const feature = report.features.find((entry) => entry.id === featureId)
  if (!feature) throw new Error(`Unknown feature ${featureId}.`)
  return `## Configure

- Feature id: \`${feature.id}\`
- tested: ${testedFlag(feature.id)}
- Env keys: ${listOrNone(feature.env)}
- Secret field names: ${listOrNone(feature.secretKeys)}
- Enable with \`NOTIVORA_FEATURES\`.
- Enable for one workspace with \`config.setFeatures\`.
- Webhook path: ${pathOrNone(feature.webhookPath)}
- Workspace webhook path: ${pathOrNone(feature.tenantWebhookPath)}
- Do not add a second client for this provider.
`
}

export function applyFeatureConfigure(page, section) {
  const marker = '\n## Configure\n'
  const index = page.lastIndexOf(marker)
  const body = index === -1 ? page.trimEnd() : page.slice(0, index).trimEnd()
  return `${body}\n\n${section}`
}

export function featureDocsPath(featureId) {
  return path.join(root, FEATURES[featureId].docs)
}

export function writeFeatureConfigurePages() {
  for (const featureId of FEATURE_IDS) {
    const file = featureDocsPath(featureId)
    const page = readFileSync(file, 'utf8')
    writeFileSync(file, applyFeatureConfigure(page, renderFeatureConfigure(featureId)))
  }
}

export function assertFeatureConfigure(featureId, page) {
  const section = renderFeatureConfigure(featureId)
  if (!page.includes('## Configure')) {
    throw new Error(`${featureId} page is missing a Configure section.`)
  }
  if (!page.endsWith(section) && !page.endsWith(`${section}\n`)) {
    throw new Error(`${featureId} Configure section does not match features list --json.`)
  }
  const report = featureListReport()
  const feature = report.features.find((entry) => entry.id === featureId)
  if (!feature) throw new Error(`Unknown feature ${featureId}.`)
  for (const key of feature.env) {
    if (!page.includes(`\`${key}\``) && feature.env.length > 0) {
      throw new Error(`${featureId} Configure section is missing env ${key}.`)
    }
  }
  for (const key of feature.secretKeys) {
    if (!page.includes(`\`${key}\``)) {
      throw new Error(`${featureId} Configure section is missing secret ${key}.`)
    }
  }
  if (feature.webhookPath && !page.includes(feature.webhookPath)) {
    throw new Error(`${featureId} Configure section is missing webhook path ${feature.webhookPath}.`)
  }
  if (feature.tenantWebhookPath && !page.includes(feature.tenantWebhookPath)) {
    throw new Error(`${featureId} Configure section is missing workspace webhook path ${feature.tenantWebhookPath}.`)
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--check')) {
    for (const featureId of FEATURE_IDS) {
      const page = readFileSync(featureDocsPath(featureId), 'utf8')
      assertFeatureConfigure(featureId, page)
    }
  } else {
    writeFeatureConfigurePages()
  }
}
