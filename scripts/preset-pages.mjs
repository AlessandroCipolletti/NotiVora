import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { FEATURE_PRESETS, resolveFeatureSelection } from '../packages/notivora/dist/features/registry.js'
import { envFor, routesFor, tablesFor } from '../packages/notivora/dist/features/list.js'
import { applyFeatureConfigure, renderFeatureConfigure } from './feature-configure.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const HOST_TABLES = ['notifications', 'deliveries', 'inbox_items', 'device_tokens', 'push_subscriptions']

const STOP_LIST = [
  'Do not add a host table for notifications, deliveries, inbox items, device tokens, or push subscriptions.',
  'Do not add a direct dependency on nodemailer, resend, the AWS SES client, twilio, vonage, or web-push in the host.',
  'Do not write provider webhook signature checks in the host.',
  'Do not build a settings UI inside this package.',
  'Do not publish the package.',
]

export const GENERATED_PRESETS = ['inbox', 'transactional-email', 'product', 'workspace', 'interactive', 'all']

const TESTED_PRESETS = new Set(['inbox', 'transactional-email', 'product', 'workspace', 'interactive'])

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

function extraText(preset) {
  if (preset === 'inbox') {
    return 'This is a complete install. An agent can stop here and ship in-app notifications only.'
  }
  if (preset === 'transactional-email') {
    return 'This preset adds Resend mail, templates, and preferences to the inbox.'
  }
  if (preset === 'interactive') {
    return 'This preset adds `actions` and `replies` to `workspace`. Templates stay code objects from `defineTemplates`. A question to one person uses `expectsReply`. A button any owner may press uses `actions`. Do not loop `send` per member.'
  }
  if (preset === 'workspace') {
    return 'This preset adds `audiences` to `product`. Templates stay code objects from `defineTemplates`.'
  }
  if (preset === 'all') {
    return 'Preset `all` is present and not tested. It is not the suggested install. At most one email provider and at most one SMS provider for the install. This preset selects Resend and Twilio SMS, and it leaves SMTP, SES, Brevo, and Vonage SMS unselected.'
  }
  return 'This preset adds Resend mail, templates, preferences, web push, and routing to the inbox. Templates stay code objects from `defineTemplates`.'
}

function sendExample(preset) {
  if (preset === 'inbox') {
    return `\`\`\`ts
await notifications.send({
  idempotencyKey: 'invoice-paid:inv_1',
  to: { subjectId: 'user-1' },
  category: 'product',
  channels: ['in_app'],
  inline: { title: 'Invoice paid', body: 'Thanks' },
})
\`\`\`

An \`in_app\` delivery is \`sent\` immediately unless \`sendAt\` is in the future. The inbox lists only \`sent\` rows. \`read_at\` stays null until the subject marks it read.`
  }
  if (preset === 'transactional-email') {
    return `\`\`\`ts
await notifications.send({
  idempotencyKey: 'invoice-paid:inv_1',
  to: { subjectId: 'user-1', email: 'a@example.com' },
  category: 'transactional',
  channels: ['email'],
  template: 'invoice-paid',
  data: { invoiceId: 'inv_1' },
})
\`\`\`

A host that already uses AuthVora assigns \`sendMail\` with \`createAuthvoraSendMail\`. See [AuthVora coexistence](../coexistence-authvora.md). AuthVora still issues the token. NotiVora only delivers.`
  }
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
  if (preset === 'all') {
    return `Pass a \`routing\` policy, \`resolveTenantRecipients\`, \`onAction\`, and \`onReply\` on \`createNotivora\`. Do not treat this page as a tested install.

\`\`\`ts
await notifications.send({
  idempotencyKey: 'invoice-paid:inv_1',
  to: { subjectId: 'user-1', email: 'a@example.com' },
  category: 'product',
  channels: ['in_app', 'email'],
  inline: { title: 'Invoice paid', body: 'Invoice inv_1 is paid.' },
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
  if (preset === 'inbox') {
    return `\`\`\`ts
import { createNotivoraForTests } from 'notivora/testing'

const { notifications, handler, capture } = await createNotivoraForTests({ features: 'inbox' })
\`\`\`

Host tests use this helper. Do not mock \`fetch\`. The helper uses in-memory SQLite, calls \`migrate()\`, and needs no network and no env secrets. The handler reads \`x-subject-id\`.`
  }
  if (preset === 'transactional-email') {
    return `\`\`\`ts
import { createNotivoraForTests } from 'notivora/testing'

const { notifications, handler, capture, resend } = await createNotivoraForTests({
  features: 'transactional-email',
})
\`\`\`

Host tests use this helper. Do not mock a live Resend socket. The helper uses a fake \`fetch\`.`
  }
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
\`\`\`

Host tests use this helper. Do not mock a live Resend socket. The helper uses a fake \`fetch\`.`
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
\`\`\`

Host tests use this helper. Do not mock a live Resend socket. The helper uses a fake \`fetch\`.`
  }
  if (preset === 'all') {
    return `\`\`\`ts
import { createNotivoraForTests } from 'notivora/testing'

const { notifications, handler } = await createNotivoraForTests({
  features: 'all',
})
\`\`\`

Host tests use this helper. Preset \`all\` is present and not tested.`
  }
  return `\`\`\`ts
import { createNotivoraForTests } from 'notivora/testing'

const { notifications, handler } = await createNotivoraForTests({
  features: 'product',
  ${ROUTING_POLICY},
})
\`\`\`

Host tests use this helper. Do not mock a live Resend socket. The helper uses a fake \`fetch\`.`
}

function bridgesText(preset) {
  if (preset === 'inbox') {
    return 'This preset needs no sibling bridge. A host may still call `send` from its own code.'
  }
  if (preset === 'transactional-email') {
    return 'A host that already uses AuthVora may assign `sendMail` with `createAuthvoraSendMail`. AuthVora works without NotiVora. See [AuthVora coexistence](../coexistence-authvora.md).'
  }
  if (preset === 'workspace' || preset === 'interactive') {
    return 'A host that already uses Payvora may map an owner notice with `payvoraOwnerNotice`. A host that already uses Filevora or GenVora may map a finished job with `actorNotice`. Those libraries work without NotiVora. See [coexistence](../coexistence.md).'
  }
  return 'A host that already uses a sibling library may pass a notice helper from `notivora/types`. Sibling libraries work without NotiVora. See [coexistence](../coexistence.md).'
}

function stopList(preset) {
  if (preset === 'inbox') return [...STOP_LIST, 'Do not add an email provider for this preset.']
  if (preset === 'transactional-email') return [...STOP_LIST, 'Do not import `authvora` from NotiVora.']
  if (preset === 'interactive') {
    return [
      ...STOP_LIST,
      'Do not loop `send` per member. Use `audience` when `audiences` is selected.',
      'A question to one person uses `expectsReply`. A button any owner may press uses `actions`.',
    ]
  }
  if (preset === 'workspace') {
    return [...STOP_LIST, 'Do not loop `send` per member. Use `audience` when `audiences` is selected.']
  }
  return STOP_LIST
}

function tableNotes(preset, lists) {
  const notes = []
  if (preset === 'inbox') notes.push('`notivora_preferences` is not created.')
  if (lists.features.includes('routing')) notes.push('`routing` adds no table.')
  if (lists.features.includes('audiences')) notes.push('`audiences` adds no table.')
  return notes.length > 0 ? `\n\n${notes.join(' ')}` : ''
}

function routeNotes(preset) {
  if (preset === 'inbox') return '\n\nHealth does not require authenticate. Inbox routes use the host `authenticate` callback.'
  return ''
}

export function renderPresetPage(preset) {
  const lists = catalog(preset)
  if (!lists.features) throw new Error(`Unknown preset ${preset}.`)
  const tested = TESTED_PRESETS.has(preset)
  const page = `# Preset ${preset}

Status: \`${tested ? 'tested' : 'untested'}\`.

${extraText(preset)}

## Feature ids

${lists.features.map((id) => `- \`${id}\``).join('\n')}
- core (always on)

\`notivora features list --json\` is the catalog. Preset \`${preset}\` selects those ids. It reports ${lists.tables.length} tables and ${lists.routes.length} routes.

## Tables migrate creates

Migrate creates these tables:

${bullets(lists.tables)}${tableNotes(preset, lists)}

## Host tables not to create

Do not create these host tables:

${bullets(HOST_TABLES)}

## Routes

${bullets(lists.routes)}${routeNotes(preset)}

## Env

${bullets(lists.env)}

## Send

${sendExample(preset)}

## Tests

${helperExample(preset)}

## Bridges

${bridgesText(preset)}

## Stop list

${stopList(preset).map((line) => `- ${line}`).join('\n')}

## Configure

\`${preset}\` is enabled by \`NOTIVORA_FEATURES=${preset}\`. An admin may later change the install through the runtime config API.${
    preset === 'interactive'
      ? ' Set `NOTIVORA_ACTION_SECRET` and `NOTIVORA_PUBLIC_BASE_URL`. Pass `onAction` and `onReply` on `createNotivora`.'
      : ''
  }
`
  if (preset === 'inbox') return applyFeatureConfigure(page, renderFeatureConfigure('in-app'))
  return page
}

export function presetPagePath(preset) {
  return path.join(root, 'docs/agents/presets', `${preset}.md`)
}

export function renderPresetIndex() {
  const capabilities = JSON.parse(readFileSync(path.join(root, 'packages/notivora/capabilities.json'), 'utf8'))
  const lines = GENERATED_PRESETS.map((preset) => {
    const tested = capabilities.presets?.[preset]?.tested === true
    return `- [\`${preset}\`](${preset}.md) — ${tested ? 'tested' : 'present and not tested'}`
  })
  return `# Preset pages

These pages are generated from the feature registry. \`all\` is not the suggested install.

${lines.join('\n')}
`
}

export function presetIndexPath() {
  return path.join(root, 'docs/agents/presets/README.md')
}

export function writePresetPages() {
  for (const preset of GENERATED_PRESETS) {
    writeFileSync(presetPagePath(preset), renderPresetPage(preset))
  }
  writeFileSync(presetIndexPath(), renderPresetIndex())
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
    const index = readFileSync(presetIndexPath(), 'utf8')
    if (index !== renderPresetIndex()) {
      throw new Error('preset index does not match the registry generator.')
    }
  } else {
    writePresetPages()
  }
}
