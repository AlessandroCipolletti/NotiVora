import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { FEATURE_IDS, FEATURE_PRESETS, FEATURES } from '../packages/notivora/dist/features/registry.js'
import { featureListReport } from '../packages/notivora/dist/features/list.js'
import { renderConfigurePage } from './feature-configure.mjs'
import { GENERATED_PRESETS } from './preset-pages.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function testedPreset(preset) {
  const capabilities = JSON.parse(readFileSync(path.join(root, 'packages/notivora/capabilities.json'), 'utf8'))
  return capabilities.presets?.[preset]?.tested === true
}

export function llmsFullPath() {
  return path.join(root, 'llms-full.txt')
}

function rewriteHref(href, fromDir) {
  if (/^(https?:|mailto:|#)/.test(href) || href.startsWith('/')) return href
  const hashIndex = href.indexOf('#')
  const pathPart = hashIndex === -1 ? href : href.slice(0, hashIndex)
  const hash = hashIndex === -1 ? '' : href.slice(hashIndex)
  if (!pathPart) return href
  return `${path.posix.normalize(path.posix.join(fromDir, pathPart))}${hash}`
}

function transformPage(markdown, fromDir) {
  let inFence = false
  return markdown
    .split('\n')
    .map((line) => {
      if (line.startsWith('```')) inFence = !inFence
      if (inFence) return line
      const demoted = line.replace(/^(#{1,5}) /, '#$1 ')
      return demoted.replace(/\]\(([^)]+)\)/g, (_all, href) => `](${rewriteHref(href, fromDir)})`)
    })
    .join('\n')
    .trim()
}

function inlinePage(relativePath) {
  const markdown = readFileSync(path.join(root, relativePath), 'utf8')
  const fromDir = path.posix.dirname(relativePath)
  return `Source: ${relativePath}\n\n${transformPage(markdown, fromDir)}`
}

function featurePages() {
  const seen = new Set(GENERATED_PRESETS.map((preset) => `docs/agents/presets/${preset}.md`))
  const pages = []
  for (const featureId of FEATURE_IDS) {
    const relativePath = FEATURES[featureId].docs
    if (seen.has(relativePath)) continue
    seen.add(relativePath)
    pages.push(inlinePage(relativePath))
  }
  return pages.join('\n\n')
}

export function renderLlmsFull() {
  const report = featureListReport()
  const presets = Object.keys(FEATURE_PRESETS)
    .map((preset) => `- \`${preset}\`: ${FEATURE_PRESETS[preset].join(', ')} (${testedPreset(preset) ? 'tested' : 'present and not tested'})`)
    .join('\n')
  const catalog = renderConfigurePage()
    .split('\n')
    .filter((line) => line.startsWith('|'))
    .join('\n')
  const presetPages = GENERATED_PRESETS.map((preset) => inlinePage(`docs/agents/presets/${preset}.md`)).join('\n\n')
  return `# NotiVora full index

Self-hosted notifications. No NotiVora account and no hosted control plane.

NotiVora is delivery. The host owns users, events, and message content, then calls \`send\`.

This file is the self-contained agent digest. Setup, send rules, the configure catalog, and the unique text of the agent pages are below. \`llms.txt\` stays the short index.

The parent project sets one environment API key per provider. Feature selection is install-wide. The host owns events and each workspace's on or off choice, then calls \`send\`. A personal install may omit \`tenantId\`. A workspace inbox callback sees only that tenant.

\`tested\` is the fake suite. \`providerLive\` is the real API path. Read both in \`docs/agents/capabilities.json\`. A skipped live path is not a fake-suite failure. A skipped GitHub job is not a passed live call.

## Setup

1. \`notivora inspect --json\`
2. \`notivora init --preset <name> --dry-run\`
3. \`notivora features list --json\`
4. \`notivora migrate\`
5. \`notivora doctor --json\`

\`createNotivora({ databaseUrl, features })\` does not migrate. \`autoMigrate\` defaults to false. Call \`migrate()\` yourself, including after an upgrade. Mount \`createNotivoraHandler({ notifications, authenticate, prefix })\`. Default prefix is \`/notivora\`. Call \`notifications.close()\` on shutdown. Postgres, MySQL, a SQLite file, and a named in-memory URL reuse one driver per database URL. A forgotten \`close()\` does not pin the process on an idle pool.

\`authenticate(request)\` returns \`{ subjectId, tenantId?, role?, configureScope? }\` or \`null\`. \`null\` is 401 \`UNAUTHENTICATED\`. The body cannot choose \`subjectId\` or \`tenantId\`.

## Send

\`send\` requires \`idempotencyKey\`. A replay returns the original notification and does not send again. Pass \`to\` for one person or \`audience\` for a tenant fan-out. Fan-out uses \`audience\` when \`audiences\` is selected. Templates are code objects from \`defineTemplates\`. Preferences opt out \`transactional\` and \`product\`. \`security\` stays locked. An \`in_app\` delivery is \`sent\` immediately unless \`sendAt\` is in the future. \`dispatch()\` and \`notivora dispatch\` claim at most 100 due rows, retry at 1m, 5m, 30m, then 2h, and return. Host cron runs the command again. Overlapping workers are safe. Dispatch claims a row, then releases the database connection before the provider send. After a provider accepts a send, dispatch stores \`accepted_at\` and \`provider_message_id\` when the provider returned one, then marks \`sent\`. A stale \`sending\` row with \`accepted_at\` or \`provider_message_id\` is marked \`sent\`. A stale \`sending\` row with neither value returns to \`queued\` after 15 minutes. A hung send times out after 60 seconds.

At most one email provider (\`smtp\`, \`resend\`, \`ses\`, \`brevo\`) and at most one SMS provider (\`twilio-sms\`, \`vonage-sms\`). Zero of either is valid. \`twilio-whatsapp\` is not an SMS alias.

## Presets

${presets}

## Feature catalog

${catalog}

Selected features in this catalog: ${report.features.map((feature) => feature.id).join(', ')}.

## Skill

${inlinePage('skills/notivora/SKILL.md')}

## Host integration

${inlinePage('docs/agents/host-integration.md')}

## Configure

${inlinePage('docs/agents/configure.md')}

## Preset pages

${presetPages}

## Feature pages

${featurePages()}

## Connections

${inlinePage('docs/agents/connections.md')}

## Runtime config

${inlinePage('docs/agents/runtime-config.md')}

## Deployment modes

${inlinePage('docs/agents/deployment-modes.md')}

## Doctor

${inlinePage('docs/agents/doctor.md')}

## Errors

${inlinePage('docs/agents/errors.md')}

${inlinePage('docs/reference/errors.md')}

## CLI

${inlinePage('docs/reference/cli.md')}

## Limitations

${inlinePage('docs/limitations.md')}

## Provider live suite

${inlinePage('docs/agents/provider-live-suite.md')}

## Identity mail

${inlinePage('docs/agents/identity-mail.md')}

## Host notices

${inlinePage('docs/agents/host-notices.md')}

## Host boundary

NotiVora stores notifications, deliveries, inbox items, device tokens, and push subscriptions. The host may add its own tables, routes, and UI.
Notification delivery goes through NotiVora. The host may still call a provider for work outside that delivery.
Fan-out uses \`audience\` when \`audiences\` is selected.
Read \`tested\` in \`capabilities.json\`. The host app does not mark a feature tested.
A skipped \`providerLive\` path is not production delivery, and WhatsApp live send stays unclaimed.
`
}

export function writeLlmsFull() {
  writeFileSync(llmsFullPath(), renderLlmsFull())
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--check')) {
    const current = readFileSync(llmsFullPath(), 'utf8')
    if (current !== renderLlmsFull()) {
      throw new Error('llms-full.txt must match the registry generator.')
    }
  } else {
    writeLlmsFull()
  }
}
