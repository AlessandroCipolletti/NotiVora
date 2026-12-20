import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { FEATURE_PRESETS, resolveFeatureSelection } from '../packages/notivora/dist/features/registry.js'
import { envFor, routesFor, tablesFor } from '../packages/notivora/dist/features/list.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const HOST_TABLES = ['notifications', 'deliveries', 'inbox_items', 'device_tokens', 'push_subscriptions']

const STOP_LIST = [
  'Do not add a host table for notifications, deliveries, inbox items, device tokens, or push subscriptions.',
  'Do not add a direct dependency on nodemailer, resend, the AWS SES client, twilio, vonage, or web-push in the host.',
  'Do not write provider webhook signature checks in the host.',
  'Do not build a settings UI inside this package.',
  'Do not publish the package.',
]

const GENERATED_PRESETS = ['product', 'workspace', 'interactive']

const ROUTING_POLICY = `routing: {
    security: { mode: 'all', channels: ['email', 'in_app'] },
    transactional: { mode: 'fallback', channels: ['email', 'in_app'] },
    product: { mode: 'all', channels: ['in_app', 'email', 'web_push'] },
  }`

function bullets(values) {
  return values.map((value) => `- \`${value}\``).join('\n')
}

function catalog(preset) {
  const features = resolveFeatureSelection(preset)
  return {
    features: FEATURE_PRESETS[preset],
    tables: tablesFor(features),
    routes: routesFor(features),
    env: envFor(features).map((key) => (key === 'NOTIVORA_FEATURES' ? `NOTIVORA_FEATURES=${preset}` : key)),
  }
}

export function assertPageMatchesRegistry(preset, page) {
  const lists = catalog(preset)
  for (const id of lists.features) {
    if (!page.includes(`- \`${id}\``)) throw new Error(`${preset} page is missing feature ${id}.`)
  }
  for (const table of lists.tables) {
    if (!page.includes(`- \`${table}\``)) throw new Error(`${preset} page is missing table ${table}.`)
  }
  for (const route of lists.routes) {
    if (!page.includes(`- \`${route}\``)) throw new Error(`${preset} page is missing route ${route}.`)
  }
  for (const key of lists.env) {
    if (!page.includes(`- \`${key}\``)) throw new Error(`${preset} page is missing env ${key}.`)
  }
}

function sendExample(preset) {
  if (preset === 'interactive') {
    return `Pass \`resolveTenantRecipients\`, a \`routing\` policy, \`onAction\`, and \`onReply\` on \`createNotivora\`. See [audiences](../audiences.md). See [actions](../actions.md). See [replies](../replies.md). A question to one person uses \`expectsReply\`. A button any owner may press uses \`actions\`. Do not loop \`send\` per member.

In-app replies work with this preset immediately. Email, SMS, Telegram, and WhatsApp replies need that extra feature and its webhook secret. This preset already includes Resend, so email replies work when \`NOTIVORA_RESEND_WEBHOOK_SECRET\` and \`NOTIVORA_REPLY_DOMAIN\` are set. \`expectsReply\` with an audience throws \`REPLY_REQUIRES_SINGLE_RECIPIENT\`. Selecting \`telegram\`, \`twilio-sms\`, \`twilio-whatsapp\`, or \`ses\` is optional.

\`\`\`ts
await notifications.send({
  idempotencyKey: 'invoice-approve:inv_1',
  actorSubjectId: 'user-owner',
  tenantId: 'acme',
  audience: { roles: ['owner'] },
  category: 'transactional',
  channels: ['in_app', 'email'],
  inline: { title: 'Approve invoice', body: 'Approve invoice inv_1.' },
  actions: [{ id: 'approve', label: 'Approve' }],
})
\`\`\`

\`\`\`ts
await notifications.send({
  idempotencyKey: 'confirm:file_1',
  to: { subjectId: 'user-1', email: 'a@example.com' },
  category: 'transactional',
  channels: ['in_app', 'email'],
  inline: { title: 'Confirm', body: 'Can you confirm file_1?' },
  expectsReply: true,
})
\`\`\``
  }
  if (preset === 'workspace') {
    return `Pass \`resolveTenantRecipients\` and a \`routing\` policy on \`createNotivora\`. See [audiences](../audiences.md). See [routing](../routing.md). Store a browser subscription with \`PUT /notivora/push-subscriptions\` before a \`web_push\` send. A missing subscription skips that channel with \`ADDRESS_MISSING\`.

\`\`\`ts
await notifications.send({
  idempotencyKey: 'file-ready:file_1',
  actorSubjectId: 'user-owner',
  tenantId: 'acme',
  audience: { roles: ['owner', 'member'], exceptActor: true },
  category: 'product',
  channels: ['in_app', 'email', 'web_push'],
  inline: { title: 'File ready', body: 'file_1 is ready.' },
})
\`\`\``
  }
  return `Pass a \`routing\` policy on \`createNotivora\`. See [routing](../routing.md). See [web push](../web-push.md). Store a browser subscription with \`PUT /notivora/push-subscriptions\` before a \`web_push\` send. A missing subscription skips that channel with \`ADDRESS_MISSING\`. Omitted \`channels\` follow the policy. Without a policy, send throws \`NO_ROUTE\`.

\`\`\`ts
await notifications.send({
  idempotencyKey: 'invoice-paid:inv_1',
  to: { subjectId: 'user-1', email: 'a@example.com' },
  category: 'product',
  channels: ['in_app', 'email', 'web_push'],
  inline: { title: 'Invoice paid', body: 'Invoice inv_1 is paid.' },
})
\`\`\``
}

function helperExample(preset) {
  if (preset === 'interactive') {
    return `\`\`\`ts
import { createNotivoraForTests } from 'notivora/testing'

const { notifications, handler } = await createNotivoraForTests({
  features: 'interactive',
  ${ROUTING_POLICY},
  resolveTenantRecipients: async () => [
    { subjectId: 'user-owner', role: 'owner', email: 'owner@example.com' },
    { subjectId: 'user-member-1', role: 'member', email: 'member1@example.com' },
  ],
  onAction: async ({ notificationId, actionId, subjectId }) => {
    void notificationId
    void actionId
    void subjectId
  },
  onReply: async ({ notificationId, subjectId, text }) => {
    void notificationId
    void subjectId
    void text
  },
})
\`\`\``
  }
  if (preset === 'workspace') {
    return `\`\`\`ts
import { createNotivoraForTests } from 'notivora/testing'

const { notifications, handler } = await createNotivoraForTests({
  features: 'workspace',
  ${ROUTING_POLICY},
  resolveTenantRecipients: async () => [
    { subjectId: 'user-owner', role: 'owner', email: 'owner@example.com' },
    { subjectId: 'user-member-1', role: 'member', email: 'member1@example.com' },
  ],
})
\`\`\``
  }
  return `\`\`\`ts
import { createNotivoraForTests } from 'notivora/testing'

const { notifications, handler } = await createNotivoraForTests({
  features: 'product',
  ${ROUTING_POLICY},
})
\`\`\``
}

export function renderPresetPage(preset) {
  const lists = catalog(preset)
  if (!lists.features) throw new Error(`Unknown preset ${preset}.`)
  const extra =
    preset === 'interactive'
      ? 'This preset adds `actions` and `replies` to `workspace`. Templates stay code objects from `defineTemplates`. A question to one person uses `expectsReply`. A button any owner may press uses `actions`. Do not loop `send` per member.'
      : preset === 'workspace'
        ? 'This preset adds `audiences` to `product`. Templates stay code objects from `defineTemplates`.'
        : 'This preset adds Resend mail, templates, preferences, web push, and routing to the inbox. Templates stay code objects from `defineTemplates`.'
  const stop =
    preset === 'interactive'
      ? [
          ...STOP_LIST,
          'Do not loop `send` per member. Use `audience` when `audiences` is selected.',
          'A question to one person uses `expectsReply`. A button any owner may press uses `actions`.',
        ]
      : preset === 'workspace'
        ? [...STOP_LIST, 'Do not loop `send` per member. Use `audience` when `audiences` is selected.']
        : STOP_LIST
  return `# Preset ${preset}

Status: \`tested\`.

${extra}

## Feature ids

${lists.features.map((id) => `- \`${id}\``).join('\n')}
- core (always on)

\`notivora features list --json\` is the catalog. Preset \`${preset}\` selects those ids. It reports ${lists.tables.length} tables and ${lists.routes.length} routes.

## Tables migrate creates

Migrate creates these tables:

${bullets(lists.tables)}

\`routing\` adds no table.${preset === 'workspace' || preset === 'interactive' ? ' `audiences` adds no table.' : ''}

## Host tables not to create

Do not create these host tables:

${bullets(HOST_TABLES)}

## Routes

${bullets(lists.routes)}

## Env

${bullets(lists.env)}

## Send

${sendExample(preset)}

## Tests

${helperExample(preset)}

Host tests use this helper. Do not mock a live Resend socket. The helper uses a fake \`fetch\`.

## Stop list

${stop.map((line) => `- ${line}`).join('\n')}

## Configure

\`${preset}\` is enabled by \`NOTIVORA_FEATURES=${preset}\`. An admin may later change a workspace through the runtime config API.${
    preset === 'interactive'
      ? ' Set `NOTIVORA_ACTION_SECRET` and `NOTIVORA_PUBLIC_BASE_URL`. Pass `onAction` and `onReply` on `createNotivora`.'
      : ''
  }
`
}

export function presetPagePath(preset) {
  return path.join(root, 'docs/agents/presets', `${preset}.md`)
}

export function writePresetPages() {
  for (const preset of GENERATED_PRESETS) {
    writeFileSync(presetPagePath(preset), renderPresetPage(preset))
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--check')) {
    for (const preset of GENERATED_PRESETS) {
      const page = readFileSync(presetPagePath(preset), 'utf8')
      assertPageMatchesRegistry(preset, page)
      if (page !== renderPresetPage(preset)) {
        throw new Error(`${preset} page does not match the registry generator.`)
      }
    }
  } else {
    writePresetPages()
  }
}
