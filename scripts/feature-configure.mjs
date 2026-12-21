import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { FEATURE_IDS, FEATURES } from '../packages/notivora/dist/features/registry.js'
import { featureListReport } from '../packages/notivora/dist/features/list.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SEE_ALSO =
  'Env keys, secrets, and webhook paths are in [configure](configure.md) and `notivora features list --json`.'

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

export function configureDocsPath() {
  return path.join(root, 'docs/agents/configure.md')
}

export function renderConfigurePage() {
  const report = featureListReport()
  const rows = report.features.map((feature) => {
    return `| \`${feature.id}\` | ${testedFlag(feature.id)} | ${listOrNone(feature.env)} | ${listOrNone(feature.secretKeys)} | ${pathOrNone(feature.webhookPath)} | ${pathOrNone(feature.tenantWebhookPath)} |`
  })
  return `# Configure

Enable a feature with \`NOTIVORA_FEATURES\` or \`config.setFeatures\`. Credentials resolve from the install secret, then the environment. Never print a secret. \`notivora features list --json\` is the machine catalog. This page is the same data for a human reader.

| Feature | tested | Env keys | Secret field names | Webhook path | Workspace webhook path |
| --- | --- | --- | --- | --- | --- |
${rows.join('\n')}
`
}

export function featureDocsPath(featureId) {
  return path.join(root, FEATURES[featureId].docs)
}

function stripConfigure(page) {
  const marker = '\n## Configure\n'
  const index = page.lastIndexOf(marker)
  const body = index === -1 ? page.trimEnd() : page.slice(0, index).trimEnd()
  return body.replace(/\n+Env keys, secrets, and webhook paths are in \[configure\]\(configure\.md\) and `notivora features list --json`\.\s*$/, '')
}

export function applyFeatureSeeAlso(page) {
  return `${stripConfigure(page)}\n\n${SEE_ALSO}\n`
}

export function writeFeatureConfigurePages() {
  writeFileSync(configureDocsPath(), renderConfigurePage())
  for (const featureId of FEATURE_IDS) {
    const file = featureDocsPath(featureId)
    if (file.endsWith(`${path.sep}presets${path.sep}inbox.md`)) continue
    const page = readFileSync(file, 'utf8')
    writeFileSync(file, applyFeatureSeeAlso(page))
  }
}

export function assertFeatureConfigure(featureId, page) {
  const catalog = readFileSync(configureDocsPath(), 'utf8')
  if (catalog !== renderConfigurePage()) {
    throw new Error('docs/agents/configure.md must match the registry generator.')
  }
  const report = featureListReport()
  const feature = report.features.find((entry) => entry.id === featureId)
  if (!feature) throw new Error(`Unknown feature ${featureId}.`)
  if (!catalog.includes(`| \`${feature.id}\` |`)) {
    throw new Error(`configure.md is missing feature ${featureId}.`)
  }
  for (const key of feature.env) {
    if (!catalog.includes(`\`${key}\``)) {
      throw new Error(`configure.md is missing env ${key} for ${featureId}.`)
    }
  }
  for (const key of feature.secretKeys) {
    if (!catalog.includes(`\`${key}\``)) {
      throw new Error(`configure.md is missing secret ${key} for ${featureId}.`)
    }
  }
  if (feature.webhookPath && !catalog.includes(feature.webhookPath)) {
    throw new Error(`configure.md is missing webhook path ${feature.webhookPath}.`)
  }
  if (feature.tenantWebhookPath && !catalog.includes(feature.tenantWebhookPath)) {
    throw new Error(`configure.md is missing workspace webhook path ${feature.tenantWebhookPath}.`)
  }
  if (featureId === 'in-app') return
  if (page.includes('Do not add a second client for this provider.')) {
    throw new Error(`${featureId} page still repeats the shared Configure block.`)
  }
  if (!page.includes(SEE_ALSO)) {
    throw new Error(`${featureId} page must point to configure.md.`)
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--check')) {
    const catalog = readFileSync(configureDocsPath(), 'utf8')
    if (catalog !== renderConfigurePage()) {
      throw new Error('docs/agents/configure.md must match the registry generator.')
    }
    for (const featureId of FEATURE_IDS) {
      const page = readFileSync(featureDocsPath(featureId), 'utf8')
      assertFeatureConfigure(featureId, page)
    }
  } else {
    writeFeatureConfigurePages()
  }
}
