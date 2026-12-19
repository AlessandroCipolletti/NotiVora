import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const ENTRY_POINTS = ['server', 'http', 'types', 'testing', 'manifest', 'mcp']

const REQUIRED_LLMS_LINKS = [
  'skills/notivora/SKILL.md',
  'docs/agents/host-integration.md',
  'docs/limitations.md',
  'docs/agents/coexistence.md',
]

const REQUIRED_ADRS = [
  'adr/0000-package-name.md',
  'adr/0001-package-layout.md',
  'adr/0002-scope.md',
  'adr/0003-presets-and-tables.md',
  'adr/0004-dispatch.md',
  'adr/0005-identifiers.md',
  'adr/0006-audiences.md',
  'adr/0007-actions-and-replies.md',
  'adr/0008-providers.md',
  'adr/0009-threats.md',
  'adr/0010-templates.md',
  'adr/0011-agent-surface.md',
  'adr/0012-runtime-config.md',
]

const REQUIRED_LLMS_PHRASES = [
  'Headless notification SDK, no account, no control plane.',
  'AuthVora is identity',
  'Payvora is money',
  'Filevora is files',
  'GenVora is generation',
  'NotiVora is delivery',
  'Packages do not import each other.',
  'Nothing is tested yet',
  'features list --json',
  'inspect --json',
  'init --preset <name> --dry-run',
  'migrate',
  'doctor --json',
]

function canon(value) {
  if (Array.isArray(value)) return `[${value.map((item) => canon(item)).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canon(value[key])}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

function readJson(relativePath) {
  return JSON.parse(readFileSync(path.join(root, relativePath), 'utf8'))
}

function fail(message) {
  console.error(message)
  process.exit(1)
}

const capabilitiesPkg = readJson('packages/notivora/capabilities.json')
const capabilitiesDocs = readJson('docs/agents/capabilities.json')
if (canon(capabilitiesPkg) !== canon(capabilitiesDocs)) {
  fail(
    'capabilities.json mismatch: packages/notivora/capabilities.json and docs/agents/capabilities.json must stay identical.',
  )
}

if (capabilitiesPkg.name !== 'notivora') fail('capabilities name must be notivora.')
if (capabilitiesPkg.hostedControlPlane !== 'unsupported') {
  fail('hostedControlPlane must stay unsupported. NotiVora has no hosted control plane.')
}

for (const [featureId, feature] of Object.entries(capabilitiesPkg.features ?? {})) {
  if (feature?.tested === true) {
    fail(`${featureId} must not be marked tested in this scaffold.`)
  }
}

const integrationRoot = readJson('notivora.integration.json')
const integrationPkg = readJson('packages/notivora/notivora.integration.json')
if (canon(integrationRoot) !== canon(integrationPkg)) {
  fail('notivora.integration.json mismatch: the repo root copy and packages/notivora/notivora.integration.json must stay identical.')
}
if (integrationRoot.package_name !== 'notivora') fail('integration package_name must be notivora.')
if (canon(integrationRoot.imports) !== canon(ENTRY_POINTS.map((name) => `notivora/${name}`))) {
  fail(`integration imports must be ${ENTRY_POINTS.map((name) => `notivora/${name}`).join(', ')}.`)
}
if (!Array.isArray(integrationRoot.tested_features) || integrationRoot.tested_features.length !== 0) {
  fail('integration tested_features must be an empty list until a preset is tested.')
}

const llmsPath = path.join(root, 'llms.txt')
if (!existsSync(llmsPath)) fail('llms.txt is missing.')
const llms = readFileSync(llmsPath, 'utf8')
const llmsLines = llms.replace(/\n$/, '').split(/\r?\n/)
if (llmsLines.length > 80) fail(`llms.txt has ${llmsLines.length} lines; the limit is 80.`)
for (const link of REQUIRED_LLMS_LINKS) {
  if (!llms.includes(link)) fail(`llms.txt must link ${link}.`)
}
for (const phrase of REQUIRED_LLMS_PHRASES) {
  if (!llms.includes(phrase)) fail(`llms.txt must contain: ${phrase}`)
}

const pkgJson = readJson('packages/notivora/package.json')
if (pkgJson.name !== 'notivora') fail('package name must be notivora.')
if (pkgJson.bin?.notivora !== 'bin/notivora.js') fail('package bin.notivora must be bin/notivora.js.')

const exportNames = Object.keys(pkgJson.exports ?? {})
if (canon(exportNames) !== canon(ENTRY_POINTS.map((name) => `./${name}`))) {
  fail(`package exports must be exactly ${ENTRY_POINTS.map((name) => `./${name}`).join(', ')}.`)
}
for (const name of ENTRY_POINTS) {
  const entry = pkgJson.exports[`./${name}`]
  const js = `./dist/${name}/index.js`
  const dts = `./dist/${name}/index.d.ts`
  if (!entry || entry.types !== dts || entry.import !== js || entry.default !== js) {
    fail(`export ./${name} must resolve types to ${dts} and JavaScript to ${js}.`)
  }
}

for (const relativePath of REQUIRED_LLMS_LINKS) {
  if (!existsSync(path.join(root, relativePath))) fail(`required agent page is missing: ${relativePath}`)
}

if (!llms.includes('## ADRs')) fail('llms.txt must contain an ADRs heading.')
for (const relativePath of REQUIRED_ADRS) {
  const absolute = path.join(root, relativePath)
  if (!existsSync(absolute)) fail(`required ADR is missing: ${relativePath}`)
  const text = readFileSync(absolute, 'utf8')
  if (!/^## Status\n\nAccepted\./m.test(text)) fail(`${relativePath} must have status Accepted.`)
  if (!text.includes('## Context') || !text.includes('## Decision') || !text.includes('## Consequences')) {
    fail(`${relativePath} must contain Context, Decision, and Consequences.`)
  }
  if (!llms.includes(relativePath)) fail(`llms.txt must link ${relativePath}.`)
}
