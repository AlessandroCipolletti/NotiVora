import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const ENTRY_POINTS = ['server', 'http', 'types', 'testing', 'manifest', 'mcp']

const REQUIRED_LLMS_LINKS = [
  'skills/notivora/SKILL.md',
  'docs/agents/host-integration.md',
  'docs/agents/configure.md',
  'docs/limitations.md',
  'docs/agents/identity-mail.md',
  'docs/agents/host-notices.md',
  'docs/agents/presets/inbox.md',
  'docs/agents/presets/transactional-email.md',
  'docs/agents/presets/product.md',
  'docs/agents/presets/workspace.md',
  'docs/agents/presets/interactive.md',
  'docs/agents/provider-live-suite.md',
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
  'adr/0013-deployment-modes.md',
  'adr/0014-install-env-keys.md',
  'adr/0015-provider-live-suite.md',
  'adr/0016-provider-live-recorded.md',
  'adr/0017-shared-database-driver.md',
  'adr/0018-sqlite-shared-connection.md',
  'adr/0019-standalone-host-hooks.md',
  'adr/0020-bounded-cluster-dispatch.md',
  'adr/0021-postgres-mysql-dialects.md',
  'adr/0022-driver-lifecycle-and-reclaim.md',
  'adr/0023-dispatch-unlock-and-accepted-at.md',
]

const REQUIRED_LLMS_PHRASES = [
  'Self-hosted notifications.',
  'No NotiVora account and no hosted control plane.',
  'Subject id is the host user id.',
  'Tenant id is the host tenant id.',
  'The host maps its own ids onto those fields.',
  'NotiVora is delivery.',
  'The host owns users, events, and message content, then calls `send`.',
  'Presets inbox, transactional-email, product, workspace, and interactive are tested',
  '`all` is not the suggested install.',
  'At most one email provider and at most one SMS provider for the install.',
  'Zero of either is valid.',
  'docs/agents/runtime-config.md',
  'docs/agents/deployment-modes.md',
  'features list --json',
  'inspect --json',
  'init --preset <name> --dry-run',
  'migrate',
  'doctor --json',
  'The host may add its own tables, routes, and UI.',
  'The host may still call a provider for work outside that delivery.',
  'Fan-out uses `audience` when `audiences` is selected.',
  'The host app does not mark a feature tested.',
  '`tested` is the fake suite. `providerLive` is the real API path.',
  'A skipped live path is not a fake-suite failure.',
  'A skipped GitHub job is not a passed live call.',
]

const TESTED_ALLOWLIST = {
  'in-app': 'packages/notivora/test/in-app.test.ts',
  templates: 'packages/notivora/test/templates.test.ts',
  preferences: 'packages/notivora/test/preferences.test.ts',
  resend: 'packages/notivora/test/resend.test.ts',
  smtp: 'packages/notivora/test/smtp.test.ts',
  brevo: 'packages/notivora/test/brevo.test.ts',
  ses: 'packages/notivora/test/ses.test.ts',
  routing: 'packages/notivora/test/routing.test.ts',
  audiences: 'packages/notivora/test/audiences.test.ts',
  'twilio-sms': 'packages/notivora/test/twilio-sms.test.ts',
  'twilio-whatsapp': 'packages/notivora/test/whatsapp.test.ts',
  'vonage-sms': 'packages/notivora/test/vonage-sms.test.ts',
  telegram: 'packages/notivora/test/telegram.test.ts',
  slack: 'packages/notivora/test/slack.test.ts',
  discord: 'packages/notivora/test/discord.test.ts',
  actions: 'packages/notivora/test/actions.test.ts',
  'web-push': 'packages/notivora/test/web-push.test.ts',
  replies: 'packages/notivora/test/replies.test.ts',
}

const TESTED_FEATURES = ['in-app', 'templates', 'preferences', 'resend', 'smtp', 'brevo', 'ses', 'routing', 'audiences', 'twilio-sms', 'twilio-whatsapp', 'vonage-sms', 'telegram', 'slack', 'discord', 'actions', 'web-push', 'replies']

const REQUIRED_REPLACES = [
  'notifications',
  'deliveries',
  'inbox_items',
  'device_tokens',
  'push_subscriptions',
]

const REQUIRED_PRESET_PAGE_PHRASES = [
  'in-app',
  'notivora_preferences',
  'inbox_items',
  'GET /notivora/health',
  'GET /notivora/inbox',
  'POST /notivora/inbox/:deliveryId/read',
  'POST /notivora/inbox/read-all',
  'NOTIVORA_DATABASE_URL',
  'NOTIVORA_FEATURES=inbox',
  'createNotivoraForTests({ features: \'inbox\' })',
  'Preset `inbox` is in-app only. Choose another preset to add email.',
  '## Configure',
]

const UNTESTED_PRESETS = ['all']
const TESTED_PRESETS = ['inbox', 'transactional-email', 'product', 'workspace', 'interactive']

const REQUIRED_TRANSACTIONAL_PAGE_PHRASES = [
  'transactional-email',
  'notivora_preferences',
  'NOTIVORA_RESEND_API_KEY',
  'NOTIVORA_EMAIL_FROM',
  'createIdentitySendMail',
  'createNotivoraForTests',
  'Notification mail for this preset goes through NotiVora. The host may still send other mail outside that path.',
  '## Configure',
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

const inApp = capabilitiesPkg.features?.['in-app']
if (inApp?.status !== 'present' || inApp?.tested !== true) {
  fail('feature in-app must be present and tested.')
}
const templatesFeature = capabilitiesPkg.features?.templates
if (templatesFeature?.status !== 'present' || templatesFeature?.tested !== true) {
  fail('feature templates must be present and tested.')
}
if (!existsSync(path.join(root, 'docs/agents/templates.md'))) {
  fail('docs/agents/templates.md is missing.')
}
const templatesPage = readFileSync(path.join(root, 'docs/agents/templates.md'), 'utf8')
for (const phrase of ['defineTemplates', 'TEMPLATE_UNKNOWN', 'TEMPLATE_DATA_INVALID', 'send({ template, data })']) {
  if (!templatesPage.includes(phrase)) fail(`templates page must contain: ${phrase}`)
}
const preferencesFeature = capabilitiesPkg.features?.preferences
if (preferencesFeature?.status !== 'present' || preferencesFeature?.tested !== true) {
  fail('feature preferences must be present and tested.')
}
if (!existsSync(path.join(root, 'docs/agents/preferences.md'))) {
  fail('docs/agents/preferences.md is missing.')
}
const resendFeature = capabilitiesPkg.features?.resend
if (resendFeature?.status !== 'present' || resendFeature?.tested !== true) {
  fail('feature resend must be present and tested.')
}
if (!existsSync(path.join(root, 'docs/agents/resend.md'))) {
  fail('docs/agents/resend.md is missing.')
}
const smtpFeature = capabilitiesPkg.features?.smtp
if (smtpFeature?.status !== 'present' || smtpFeature?.tested !== true) {
  fail('feature smtp must be present and tested.')
}
if (!existsSync(path.join(root, 'docs/agents/smtp.md'))) {
  fail('docs/agents/smtp.md is missing.')
}
const smtpPage = readFileSync(path.join(root, 'docs/agents/smtp.md'), 'utf8')
if (!smtpPage.includes('send-only')) {
  fail('smtp page must say it is send-only.')
}
if (!smtpPage.includes('They never connect to a real server.')) {
  fail('smtp page must keep the fake-suite server sentence.')
}
const brevoFeature = capabilitiesPkg.features?.brevo
if (brevoFeature?.status !== 'present' || brevoFeature?.tested !== true) {
  fail('feature brevo must be present and tested.')
}
if (!existsSync(path.join(root, 'docs/agents/brevo.md'))) {
  fail('docs/agents/brevo.md is missing.')
}
const brevoPage = readFileSync(path.join(root, 'docs/agents/brevo.md'), 'utf8')
for (const phrase of ['templateId', 'params', 'htmlContent', 'TEMPLATE_DATA_INVALID', 'send-only']) {
  if (!brevoPage.includes(phrase)) fail(`brevo page must contain: ${phrase}`)
}
const sesFeature = capabilitiesPkg.features?.ses
if (sesFeature?.status !== 'present' || sesFeature?.tested !== true) {
  fail('feature ses must be present and tested.')
}
if (!existsSync(path.join(root, 'docs/agents/ses.md'))) {
  fail('docs/agents/ses.md is missing.')
}
const sesPage = readFileSync(path.join(root, 'docs/agents/ses.md'), 'utf8')
for (const phrase of [
  '@aws-sdk/client-sesv2',
  'PEER_MISSING',
  'sesConfigured',
  'sesPeerInstalled',
  'PROVIDER_GROUP_CONFLICT',
  'POST /notivora/webhooks/ses',
  'INBOUND_SIGNATURE_INVALID',
  'sns.<region>.amazonaws.com',
  'NOTIVORA_REPLY_DOMAIN',
]) {
  if (!sesPage.includes(phrase)) fail(`ses page must contain: ${phrase}`)
}
const routingFeature = capabilitiesPkg.features?.routing
if (routingFeature?.status !== 'present' || routingFeature?.tested !== true) {
  fail('feature routing must be present and tested.')
}
if (!existsSync(path.join(root, 'docs/agents/routing.md'))) {
  fail('docs/agents/routing.md is missing.')
}
const audiencesFeature = capabilitiesPkg.features?.audiences
if (audiencesFeature?.status !== 'present' || audiencesFeature?.tested !== true) {
  fail('feature audiences must be present and tested.')
}
if (!existsSync(path.join(root, 'docs/agents/audiences.md'))) {
  fail('docs/agents/audiences.md is missing.')
}
const twilioFeature = capabilitiesPkg.features?.['twilio-sms']
if (twilioFeature?.status !== 'present' || twilioFeature?.tested !== true) {
  fail('feature twilio-sms must be present and tested.')
}
if (!existsSync(path.join(root, 'docs/agents/twilio-sms.md'))) {
  fail('docs/agents/twilio-sms.md is missing.')
}
const twilioPage = readFileSync(path.join(root, 'docs/agents/twilio-sms.md'), 'utf8')
for (const phrase of [
  'NOTIVORA_TWILIO_AUTH_TOKEN',
  'twilioConfigured',
  'ADDRESS_MISSING',
  'Messages.json',
  'X-Twilio-Signature',
  'INBOUND_SIGNATURE_INVALID',
  'whatsapp:',
  'blank phone',
  'cannot override `From`',
]) {
  if (!twilioPage.includes(phrase)) fail(`twilio-sms page must contain: ${phrase}`)
}
const whatsappFeature = capabilitiesPkg.features?.['twilio-whatsapp']
if (whatsappFeature?.status !== 'present' || whatsappFeature?.tested !== true) {
  fail('feature twilio-whatsapp must be present and tested.')
}
if (!existsSync(path.join(root, 'docs/agents/whatsapp.md'))) {
  fail('docs/agents/whatsapp.md is missing.')
}
const whatsappPage = readFileSync(path.join(root, 'docs/agents/whatsapp.md'), 'utf8')
for (const phrase of [
  'NOTIVORA_TWILIO_WHATSAPP_FROM',
  'whatsappConfigured',
  'WHATSAPP_TEMPLATE_REQUIRED',
  'session_expires_at',
  'media.fetch',
  'UNSUPPORTED_FEATURE',
  'ADDRESS_MISSING',
  'There is no WhatsApp live-send scenario',
  'sandbox needs a phone join, a 3-day session, and approved templates',
]) {
  if (!whatsappPage.includes(phrase)) fail(`whatsapp page must contain: ${phrase}`)
}
const vonageFeature = capabilitiesPkg.features?.['vonage-sms']
if (vonageFeature?.status !== 'present' || vonageFeature?.tested !== true) {
  fail('feature vonage-sms must be present and tested.')
}
if (!existsSync(path.join(root, 'docs/agents/vonage-sms.md'))) {
  fail('docs/agents/vonage-sms.md is missing.')
}
const vonagePage = readFileSync(path.join(root, 'docs/agents/vonage-sms.md'), 'utf8')
for (const phrase of [
  'NOTIVORA_VONAGE_API_SECRET',
  'vonageConfigured',
  'ADDRESS_MISSING',
  'sms/json',
  'INBOUND_SIGNATURE_INVALID',
  'POST /notivora/webhooks/vonage',
  'PROVIDER_GROUP_CONFLICT',
  'Vonage WhatsApp is unsupported',
  'cannot override `From`',
  'type` to `unicode`',
  'without a leading `+`',
]) {
  if (!vonagePage.includes(phrase)) fail(`vonage-sms page must contain: ${phrase}`)
}
const telegramFeature = capabilitiesPkg.features?.telegram
if (telegramFeature?.status !== 'present' || telegramFeature?.tested !== true) {
  fail('feature telegram must be present and tested.')
}
if (!existsSync(path.join(root, 'docs/agents/telegram.md'))) {
  fail('docs/agents/telegram.md is missing.')
}
const telegramPage = readFileSync(path.join(root, 'docs/agents/telegram.md'), 'utf8')
for (const phrase of [
  'NOTIVORA_TELEGRAM_BOT_TOKEN',
  'NOTIVORA_TELEGRAM_BOT_USERNAME',
  'telegramConfigured',
  'ADDRESS_MISSING',
  'sendMessage',
  'Never ask for a phone number',
  'X-Telegram-Bot-Api-Secret-Token',
  'SHA-256',
  'provider_thread',
  'file_id',
]) {
  if (!telegramPage.includes(phrase)) fail(`telegram page must contain: ${phrase}`)
}
const slackFeature = capabilitiesPkg.features?.slack
if (slackFeature?.status !== 'present' || slackFeature?.tested !== true) {
  fail('feature slack must be present and tested.')
}
if (!existsSync(path.join(root, 'docs/agents/slack.md'))) {
  fail('docs/agents/slack.md is missing.')
}
const slackPage = readFileSync(path.join(root, 'docs/agents/slack.md'), 'utf8')
for (const phrase of [
  'ADDRESS_MISSING',
  'NOTIVORA_SLACK_SIGNING_SECRET',
  'https://hooks.slack.com/...',
  'POST /notivora/webhooks/slack',
  'INBOUND_SIGNATURE_INVALID',
  '{ text }',
]) {
  if (!slackPage.includes(phrase)) fail(`slack page must contain: ${phrase}`)
}
const discordFeature = capabilitiesPkg.features?.discord
if (discordFeature?.status !== 'present' || discordFeature?.tested !== true) {
  fail('feature discord must be present and tested.')
}
if (!existsSync(path.join(root, 'docs/agents/discord.md'))) {
  fail('docs/agents/discord.md is missing.')
}
const discordPage = readFileSync(path.join(root, 'docs/agents/discord.md'), 'utf8')
for (const phrase of [
  'ADDRESS_MISSING',
  'NOTIVORA_DISCORD_PUBLIC_KEY',
  'https://discord.com/api/webhooks/...',
  'POST /notivora/webhooks/discord',
  'INBOUND_SIGNATURE_INVALID',
  '{ content }',
  'no bot token',
]) {
  if (!discordPage.includes(phrase)) fail(`discord page must contain: ${phrase}`)
}
const actionsFeature = capabilitiesPkg.features?.actions
if (actionsFeature?.status !== 'present' || actionsFeature?.tested !== true) {
  fail('feature actions must be present and tested.')
}
if (!existsSync(path.join(root, 'docs/agents/actions.md'))) {
  fail('docs/agents/actions.md is missing.')
}
const actionsPage = readFileSync(path.join(root, 'docs/agents/actions.md'), 'utf8')
for (const phrase of [
  'FEATURE_NOT_ENABLED',
  'ACTION_NOT_FOUND',
  'ACTION_EXPIRED',
  'ACTION_ALREADY_TAKEN',
  'NOTIVORA_ACTION_SECRET',
  'NOTIVORA_PUBLIC_BASE_URL',
  'SHA-256',
  'onAction',
  'idempotent',
]) {
  if (!actionsPage.includes(phrase)) fail(`actions page must contain: ${phrase}`)
}
const repliesFeature = capabilitiesPkg.features?.replies
if (repliesFeature?.status !== 'present' || repliesFeature?.tested !== true) {
  fail('feature replies must be present and tested.')
}
if (!existsSync(path.join(root, 'docs/agents/replies.md'))) {
  fail('docs/agents/replies.md is missing.')
}
const repliesPage = readFileSync(path.join(root, 'docs/agents/replies.md'), 'utf8')
for (const phrase of [
  'expectsReply',
  'FEATURE_NOT_ENABLED',
  'REPLY_REQUIRES_SINGLE_RECIPIENT',
  'REPLY_WINDOW_EXPIRED',
  '8192',
  'onReply',
  'in_app',
  'provider_thread',
  'reply_address',
  'ambiguous',
  'NOTIVORA_REPLY_DOMAIN',
  'INBOUND_CHANNEL_MISSING',
]) {
  if (!repliesPage.includes(phrase)) fail(`replies page must contain: ${phrase}`)
}
const webPushFeature = capabilitiesPkg.features?.['web-push']
if (webPushFeature?.status !== 'present' || webPushFeature?.tested !== true) {
  fail('feature web-push must be present and tested.')
}
if (!existsSync(path.join(root, 'docs/agents/web-push.md'))) {
  fail('docs/agents/web-push.md is missing.')
}
const webPushPage = readFileSync(path.join(root, 'docs/agents/web-push.md'), 'utf8')
for (const phrase of [
  'Notification.requestPermission',
  'does not ship that page',
  'ADDRESS_MISSING',
  'vapidConfigured',
  'NOTIVORA_VAPID_PRIVATE_KEY',
  '{ title, body }',
  'PUT /notivora/push-subscriptions',
]) {
  if (!webPushPage.includes(phrase)) fail(`web-push page must contain: ${phrase}`)
}
const audiencesPage = readFileSync(path.join(root, 'docs/agents/audiences.md'), 'utf8')
for (const phrase of [
  'resolveTenantRecipients',
  'RECIPIENT_RESOLVER_MISSING',
  'AUDIENCE_TOO_LARGE',
  'AUDIENCE_AND_TO',
  'revokeUndelivered',
  'exceptActor',
  'Fan-out uses `audience`.',
]) {
  if (!audiencesPage.includes(phrase)) fail(`audiences page must contain: ${phrase}`)
}
const routingPage = readFileSync(path.join(root, 'docs/agents/routing.md'), 'utf8')
for (const phrase of ['byTemplate', 'NO_ROUTE', "mode: 'fallback'", 'Leave the rest uncreated']) {
  if (!routingPage.includes(phrase)) fail(`routing page must contain: ${phrase}`)
}
if (!existsSync(path.join(root, 'docs/agents/presets/product.md'))) {
  fail('docs/agents/presets/product.md is missing.')
}
const productPage = readFileSync(path.join(root, 'docs/agents/presets/product.md'), 'utf8')
if (!productPage.includes('Status: `tested`') || !productPage.includes('web-push')) {
  fail('product preset page must be tested and name web-push.')
}
if (!existsSync(path.join(root, 'docs/agents/presets/workspace.md'))) {
  fail('docs/agents/presets/workspace.md is missing.')
}
const workspacePage = readFileSync(path.join(root, 'docs/agents/presets/workspace.md'), 'utf8')
if (!workspacePage.includes('Status: `tested`') || !workspacePage.includes('exceptActor: true')) {
  fail('workspace preset page must be tested and show exceptActor: true.')
}
if (!productPage.includes("channels: ['in_app', 'email', 'web_push']")) {
  fail('product preset page must include a send with in-app, email, and web push.')
}
if (!productPage.includes('PUT /notivora/push-subscriptions') || !productPage.includes('NO_ROUTE')) {
  fail('product preset page must mention the push subscription route and NO_ROUTE.')
}
if (!workspacePage.includes('resolveTenantRecipients')) {
  fail('workspace preset page must pass resolveTenantRecipients.')
}
if (!existsSync(path.join(root, 'docs/agents/presets/interactive.md'))) {
  fail('docs/agents/presets/interactive.md is missing.')
}
const interactivePage = readFileSync(path.join(root, 'docs/agents/presets/interactive.md'), 'utf8')
for (const phrase of [
  'Status: `tested`',
  'notivora_actions',
  'notivora_reply_windows',
  'notivora_inbound_messages',
  'GET /notivora/actions/:token',
  'POST /notivora/actions/:token',
  'POST /notivora/inbox/:deliveryId/reply',
  'NOTIVORA_ACTION_SECRET',
  'NOTIVORA_PUBLIC_BASE_URL',
  "actions: [{ id: 'approve', label: 'Approve' }]",
  'expectsReply: true',
  'A question to one person uses `expectsReply`',
  'A button any owner may press uses `actions`',
  'Fan-out uses `audience` when `audiences` is selected.',
  'In-app replies work with this preset immediately',
  'Email, SMS, Telegram, and WhatsApp replies need that extra feature and its webhook secret',
  'REPLY_REQUIRES_SINGLE_RECIPIENT',
  'Selecting `telegram`, `twilio-sms`, `twilio-whatsapp`, or `ses` is optional',
]) {
  if (!interactivePage.includes(phrase)) fail(`interactive preset page must contain: ${phrase}`)
}
const preferencesPage = readFileSync(path.join(root, 'docs/agents/preferences.md'), 'utf8')
for (const phrase of [
  'PREFERENCE_LOCKED',
  'UNSUBSCRIBE_INVALID',
  'NOTIVORA_UNSUBSCRIBE_SECRET',
  'POST /notivora/unsubscribe/:token',
]) {
  if (!preferencesPage.includes(phrase)) fail(`preferences page must contain: ${phrase}`)
}

for (const [featureId, feature] of Object.entries(capabilitiesPkg.features ?? {})) {
  if (feature?.tested === true) {
    if (!TESTED_FEATURES.includes(featureId)) fail(`${featureId} must not be marked tested.`)
    const allowlisted = TESTED_ALLOWLIST[featureId]
    if (!allowlisted) fail(`${featureId} is marked tested without an allowlisted test file.`)
    if (!existsSync(path.join(root, allowlisted))) {
      fail(`${featureId} is marked tested but ${allowlisted} is missing.`)
    }
  }
}

for (const preset of TESTED_PRESETS) {
  if (capabilitiesPkg.presets?.[preset]?.tested !== true) {
    fail(`preset ${preset} must be recorded as tested.`)
  }
}
for (const preset of UNTESTED_PRESETS) {
  if (capabilitiesPkg.presets?.[preset]?.tested === true) {
    fail(`preset ${preset} must stay untested.`)
  }
}
{
  const { FEATURE_PRESETS } = await import('../packages/notivora/dist/features/registry.js')
  for (const [preset, value] of Object.entries(capabilitiesPkg.presets ?? {})) {
    if (value?.tested !== true) continue
    const members = FEATURE_PRESETS[preset]
    if (!members) fail(`preset ${preset} is marked tested but is missing from the registry.`)
    for (const member of members) {
      if (capabilitiesPkg.features?.[member]?.tested !== true) {
        fail(`preset ${preset} is marked tested while member ${member} is untested.`)
      }
    }
  }
}
{
  const { readFileSync: readPage } = await import('node:fs')
  const { renderPresetPage, presetPagePath, GENERATED_PRESETS, assertPageMatchesRegistry, renderPresetIndex, presetIndexPath } =
    await import('./preset-pages.mjs')
  for (const preset of GENERATED_PRESETS) {
    const page = readPage(presetPagePath(preset), 'utf8')
    try {
      assertPageMatchesRegistry(preset, page)
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error))
    }
    if (page !== renderPresetPage(preset)) {
      fail(`${preset} preset page must match the registry generator.`)
    }
  }
  if (!existsSync(presetIndexPath())) fail('docs/agents/presets/README.md is missing.')
  if (readPage(presetIndexPath(), 'utf8') !== renderPresetIndex()) {
    fail('preset index must match the registry generator.')
  }
}
{
  const { FEATURE_IDS } = await import('../packages/notivora/dist/features/registry.js')
  const { featureListReport } = await import('../packages/notivora/dist/features/list.js')
  const { FEATURES } = await import('../packages/notivora/dist/features/registry.js')
  const { assertFeatureConfigure, featureDocsPath } = await import('./feature-configure.mjs')
  const report = featureListReport()
  for (const featureId of FEATURE_IDS) {
    const docs = FEATURES[featureId].docs
    if (!existsSync(path.join(root, docs))) fail(`${docs} is missing.`)
    const page = readFileSync(featureDocsPath(featureId), 'utf8')
    try {
      assertFeatureConfigure(featureId, page)
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error))
    }
    const feature = report.features.find((entry) => entry.id === featureId)
    if (!feature) fail(`features list is missing ${featureId}.`)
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
if (!Array.isArray(integrationRoot.tested_features) || !integrationRoot.tested_features.includes('in-app')) {
  fail('integration tested_features must include in-app.')
}
if (!integrationRoot.tested_features.includes('templates')) {
  fail('integration tested_features must include templates.')
}
if (!integrationRoot.tested_features.includes('preferences')) {
  fail('integration tested_features must include preferences.')
}
if (!integrationRoot.tested_features.includes('resend')) {
  fail('integration tested_features must include resend.')
}
if (!integrationRoot.tested_features.includes('smtp')) {
  fail('integration tested_features must include smtp.')
}
if (!integrationRoot.tested_features.includes('brevo')) {
  fail('integration tested_features must include brevo.')
}
if (!integrationRoot.tested_features.includes('ses')) {
  fail('integration tested_features must include ses.')
}
if (!integrationRoot.tested_features.includes('routing')) {
  fail('integration tested_features must include routing.')
}
if (!integrationRoot.tested_features.includes('audiences')) {
  fail('integration tested_features must include audiences.')
}
if (!integrationRoot.tested_features.includes('twilio-sms')) {
  fail('integration tested_features must include twilio-sms.')
}
if (!integrationRoot.tested_features.includes('twilio-whatsapp')) {
  fail('integration tested_features must include twilio-whatsapp.')
}
if (!integrationRoot.tested_features.includes('vonage-sms')) {
  fail('integration tested_features must include vonage-sms.')
}
if (!integrationRoot.tested_features.includes('telegram')) {
  fail('integration tested_features must include telegram.')
}
if (!integrationRoot.tested_features.includes('slack')) {
  fail('integration tested_features must include slack.')
}
if (!integrationRoot.tested_features.includes('discord')) {
  fail('integration tested_features must include discord.')
}
if (!integrationRoot.tested_features.includes('actions')) {
  fail('integration tested_features must include actions.')
}
if (!integrationRoot.tested_features.includes('web-push')) {
  fail('integration tested_features must include web-push.')
}
if (!integrationRoot.tested_features.includes('replies')) {
  fail('integration tested_features must include replies.')
}
if (
  integrationRoot.tested_features.some(
    (id) =>
      id !== 'in-app' &&
      id !== 'templates' &&
      id !== 'preferences' &&
      id !== 'resend' &&
      id !== 'smtp' &&
      id !== 'brevo' &&
      id !== 'ses' &&
      id !== 'routing' &&
      id !== 'audiences' &&
      id !== 'twilio-sms' &&
      id !== 'twilio-whatsapp' &&
      id !== 'vonage-sms' &&
      id !== 'telegram' &&
      id !== 'slack' &&
      id !== 'discord' &&
      id !== 'actions' &&
      id !== 'web-push' &&
      id !== 'replies',
  )
) {
  fail(
    'integration tested_features must not include a feature other than in-app, templates, preferences, resend, smtp, brevo, ses, routing, audiences, twilio-sms, twilio-whatsapp, vonage-sms, telegram, slack, discord, actions, web-push, or replies.',
  )
}
if (!integrationRoot.tested_presets?.includes('transactional-email')) {
  fail('integration tested_presets must include transactional-email.')
}
if (!integrationRoot.tested_presets?.includes('product')) {
  fail('integration tested_presets must include product.')
}
if (!integrationRoot.tested_presets?.includes('workspace')) {
  fail('integration tested_presets must include workspace.')
}
if (!integrationRoot.tested_presets?.includes('interactive')) {
  fail('integration tested_presets must include interactive.')
}
if (!integrationRoot.presets?.inbox) fail('integration file must include preset inbox.')
if (!Array.isArray(integrationRoot.presets.inbox.routes) || integrationRoot.presets.inbox.routes.length === 0) {
  fail('integration preset inbox must list its routes.')
}
if (!Array.isArray(integrationRoot.presets.inbox.env) || integrationRoot.presets.inbox.env.length === 0) {
  fail('integration preset inbox must list its env.')
}
if (!Array.isArray(integrationRoot.replaces)) {
  fail('integration file must include replaces entries for a host inbox table.')
}
for (const name of REQUIRED_REPLACES) {
  if (!integrationRoot.replaces.includes(name)) fail(`integration replaces must include ${name}.`)
}
if (!Array.isArray(integrationRoot.recipes) || !integrationRoot.recipes.includes('inbox-send')) {
  fail('integration recipes must include inbox-send.')
}
if (!integrationRoot.recipes.includes('resend-send')) {
  fail('integration recipes must include resend-send.')
}
if (!integrationRoot.recipes.includes('resend-bounce')) {
  fail('integration recipes must include resend-bounce.')
}
if (!integrationRoot.recipes.includes('identity-send-mail')) {
  fail('integration recipes must include identity-send-mail.')
}
if (!integrationRoot.recipes.includes('smtp-send')) {
  fail('integration recipes must include smtp-send.')
}
if (!integrationRoot.recipes.includes('brevo-template-send')) {
  fail('integration recipes must include brevo-template-send.')
}
if (!integrationRoot.recipes.includes('ses-send')) {
  fail('integration recipes must include ses-send.')
}
if (!integrationRoot.recipes.includes('reply-in-app')) {
  fail('integration recipes must include reply-in-app.')
}
if (!integrationRoot.recipes.includes('reply-resend-fake')) {
  fail('integration recipes must include reply-resend-fake.')
}
if (!integrationRoot.recipes.includes('reply-twilio-fake')) {
  fail('integration recipes must include reply-twilio-fake.')
}
if (!integrationRoot.recipes.includes('reply-telegram-fake')) {
  fail('integration recipes must include reply-telegram-fake.')
}
if (!integrationRoot.recipes.includes('workspace-fanout')) {
  fail('integration recipes must include workspace-fanout.')
}
if (!integrationRoot.recipes.includes('owner-notice')) {
  fail('integration recipes must include owner-notice.')
}
if (!integrationRoot.recipes.includes('actor-notice')) {
  fail('integration recipes must include actor-notice.')
}
if (!integrationRoot.recipes.includes('twilio-sms-send')) {
  fail('integration recipes must include twilio-sms-send.')
}
if (!integrationRoot.recipes.includes('whatsapp-session')) {
  fail('integration recipes must include whatsapp-session.')
}
if (!integrationRoot.recipes.includes('ses-inbound-fake')) {
  fail('integration recipes must include ses-inbound-fake.')
}
if (!integrationRoot.recipes.includes('vonage-sms-send')) {
  fail('integration recipes must include vonage-sms-send.')
}
if (!integrationRoot.recipes.includes('telegram-bind')) {
  fail('integration recipes must include telegram-bind.')
}
if (!integrationRoot.recipes.includes('slack-send')) {
  fail('integration recipes must include slack-send.')
}
if (!integrationRoot.recipes.includes('discord-send')) {
  fail('integration recipes must include discord-send.')
}
if (!integrationRoot.recipes.includes('action-link')) {
  fail('integration recipes must include action-link.')
}
if (!integrationRoot.recipes.includes('web-push-send')) {
  fail('integration recipes must include web-push-send.')
}
if (!integrationRoot.recipes.includes('product-send')) {
  fail('integration recipes must include product-send.')
}
if (!integrationRoot.recipes.includes('workspace-preset')) {
  fail('integration recipes must include workspace-preset.')
}
if (!integrationRoot.recipes.includes('interactive-preset')) {
  fail('integration recipes must include interactive-preset.')
}
if (!integrationRoot.recipes.includes('personal-send')) {
  fail('integration recipes must include personal-send.')
}
if (!integrationRoot.recipes.includes('platform-workspace-send')) {
  fail('integration recipes must include platform-workspace-send.')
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

const skillPath = path.join(root, 'skills/notivora/SKILL.md')
if (!existsSync(skillPath)) fail('skills/notivora/SKILL.md is missing.')
const skill = readFileSync(skillPath, 'utf8')
if (!skill.includes('An in-app inbox') || !skill.includes('`inbox`') || !skill.includes('tested')) {
  fail('the skill must name inbox as tested.')
}
if (!skill.includes('transactional-email') || !skill.includes('tested')) {
  fail('the skill must name transactional-email as tested.')
}
if (!skill.includes('`product`') || !skill.includes('`workspace`') || !skill.includes('`interactive`')) {
  fail('the skill must name product, workspace, and interactive.')
}
if (!skill.includes('Features marked tested in capabilities.json are tested')) {
  fail('the skill must say that features marked tested in capabilities.json are tested.')
}
if (!skill.includes('providerLive') || !skill.includes('createNotivoraForTests')) {
  fail('the skill must tell an agent to read providerLive and to keep host tests on createNotivoraForTests.')
}
if (!skill.includes('Do not claim production delivery, WhatsApp live send, or a skipped provider path')) {
  fail('the skill must not claim production delivery, WhatsApp live send, or a skipped provider path.')
}
if (!skill.includes('A `providerLive` value that starts with `skipped` is not live coverage')) {
  fail('the skill must say that a skipped providerLive value is not live coverage.')
}
if (!skill.includes('## Present and not tested')) {
  fail('the skill must keep untested combinations under Present and not tested.')
}
if (!skill.includes('## Configure')) {
  fail('the skill must contain a Configure section.')
}
for (const phrase of ['createIdentitySendMail', 'bindMemberRemoved', 'ownerNotice', 'actorNotice']) {
  if (!skill.includes(phrase)) fail(`the skill must name host helper ${phrase}.`)
}
for (const phrase of [
  'config.setFeatures',
  'config.setSecret',
  'configureScope',
  'The host maps its admin check to `configureScope`.',
  'docs/agents/runtime-config.md',
  'docs/agents/deployment-modes.md',
  'The host may build that page. NotiVora does not ship it.',
]) {
  if (!skill.includes(phrase)) fail(`the skill Configure section must contain: ${phrase}`)
}
if (skill.includes('| `all` | tested |')) {
  fail('the skill must not list preset all as tested.')
}
if (/resend[^\n]*tested|tested[^\n]*resend/i.test(skill)) {
  fail('the skill must not name Resend as tested.')
}
if (!existsSync(path.join(root, 'docs/agents/identity-mail.md'))) {
  fail('docs/agents/identity-mail.md is missing.')
}
const identityMailPage = readFileSync(path.join(root, 'docs/agents/identity-mail.md'), 'utf8')
for (const phrase of [
  'createIdentitySendMail',
  'email_verification',
  'tenant_invite',
  'The host owns tokens and action pages',
  'NotiVora only delivers',
  'toRecipient',
  'actionPathFor',
  'identity:<type>:<sha256>',
]) {
  if (!identityMailPage.includes(phrase)) fail(`identity-mail page must contain: ${phrase}`)
}
if (!existsSync(path.join(root, 'docs/agents/host-notices.md'))) {
  fail('docs/agents/host-notices.md is missing.')
}
const hostNoticesPage = readFileSync(path.join(root, 'docs/agents/host-notices.md'), 'utf8')
for (const phrase of [
  'ownerNotice',
  'actorNotice',
  'bindMemberRemoved',
  'invoice-paid',
  'payment-failed',
  'trial-ending',
  'file-ready',
  'generation-ready',
  'They pass `to`',
  'founder',
  'audiences',
  'actorSubjectId',
]) {
  if (!hostNoticesPage.includes(phrase)) fail(`host-notices page must contain: ${phrase}`)
}

const presetPagePath = path.join(root, 'docs/agents/presets/inbox.md')
if (!existsSync(presetPagePath)) fail('docs/agents/presets/inbox.md is missing.')
const presetPage = readFileSync(presetPagePath, 'utf8')
for (const phrase of REQUIRED_PRESET_PAGE_PHRASES) {
  if (!presetPage.includes(phrase)) fail(`inbox preset page must contain: ${phrase}`)
}

const transactionalPagePath = path.join(root, 'docs/agents/presets/transactional-email.md')
if (!existsSync(transactionalPagePath)) fail('docs/agents/presets/transactional-email.md is missing.')
const transactionalPage = readFileSync(transactionalPagePath, 'utf8')
for (const phrase of REQUIRED_TRANSACTIONAL_PAGE_PHRASES) {
  if (!transactionalPage.includes(phrase)) fail(`transactional-email preset page must contain: ${phrase}`)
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

if (!existsSync(path.join(root, 'docs/agents/runtime-config.md'))) {
  fail('docs/agents/runtime-config.md is missing.')
}
const runtimeConfig = readFileSync(path.join(root, 'docs/agents/runtime-config.md'), 'utf8')
for (const phrase of [
  'config.setFeatures',
  'config.setSecret',
  'configured: true',
  'configureScope',
  'install secret, then the environment',
  'POST /notivora/webhooks/resend/:tenantId',
  'POST /notivora/webhooks/ses/:tenantId',
  'POST /notivora/webhooks/twilio/:tenantId',
  'POST /notivora/webhooks/telegram/:tenantId',
  'POST /notivora/webhooks/vonage/:tenantId',
  'POST /notivora/webhooks/slack/:tenantId',
  'POST /notivora/webhooks/discord/:tenantId',
  'The host may build one that calls this API.',
]) {
  if (!runtimeConfig.includes(phrase)) fail(`runtime-config.md must contain: ${phrase}`)
}
if (/re_[A-Za-z0-9]{8,}|sk_live_|replace-with-host-secret|Bearer [A-Za-z0-9._-]{12,}/.test(runtimeConfig)) {
  fail('runtime-config.md must name no secret value.')
}
if (!llms.includes('docs/agents/runtime-config.md')) {
  const llmsFullPath = path.join(root, 'llms-full.txt')
  if (!skill.includes('docs/agents/runtime-config.md') || !existsSync(llmsFullPath)) {
    fail('runtime-config.md must appear in llms.txt, or in both the skill and llms-full.txt.')
  }
  const llmsFull = readFileSync(llmsFullPath, 'utf8')
  if (!llmsFull.includes('docs/agents/runtime-config.md')) {
    fail('llms-full.txt must contain docs/agents/runtime-config.md when llms.txt omits it.')
  }
}

if (!existsSync(path.join(root, 'docs/limitations.md'))) fail('docs/limitations.md is missing.')
const limitations = readFileSync(path.join(root, 'docs/limitations.md'), 'utf8')
for (const phrase of [
  'hosted control plane',
  'settings UI',
  'runtime config API is in scope and is admin-only',
  'Marketing mail',
  'digests',
  'quiet hours',
  'APNs',
  'FCM',
  'Vonage WhatsApp',
  'Direct Meta WhatsApp',
  'Redis',
  'Per-user Slack OAuth',
  'Live progress streams',
  'Classic inbox is in scope and is the `inbox` preset.',
  'Verified with a live provider API',
  'Still unverified',
]) {
  if (!limitations.includes(phrase)) fail(`limitations.md must contain: ${phrase}`)
}

if (!existsSync(path.join(root, 'docs/agents/errors.md'))) fail('docs/agents/errors.md is missing.')
const errorsPage = readFileSync(path.join(root, 'docs/agents/errors.md'), 'utf8')
for (const code of [
  'FEATURES_NOT_CONFIGURED',
  'PROVIDER_GROUP_CONFLICT',
  'FEATURE_NOT_ENABLED',
  'FEATURE_NOT_AVAILABLE',
  'TEMPLATE_UNKNOWN',
  'PREFERENCE_LOCKED',
  'SUPPRESSED',
  'AUDIENCE_TOO_LARGE',
  'REPLY_REQUIRES_SINGLE_RECIPIENT',
  'ACTION_EXPIRED',
  'ACTION_ALREADY_TAKEN',
  'INBOUND_SIGNATURE_INVALID',
  'WHATSAPP_TEMPLATE_REQUIRED',
  'PEER_MISSING',
  'DATABASE_URL_MISSING',
  'CONFIG_SECRET_MISSING',
  'FORBIDDEN',
  'PROVIDER_NOT_CONFIGURED',
  'MCP_PEER_MISSING',
]) {
  if (!errorsPage.includes(code)) fail(`errors.md must list ${code}.`)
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

if (!existsSync(path.join(root, 'docs/agents/configure.md'))) fail('docs/agents/configure.md is missing.')
if (!existsSync(path.join(root, 'llms-full.txt'))) fail('llms-full.txt is missing.')
const llmsFull = readFileSync(path.join(root, 'llms-full.txt'), 'utf8')
{
  const { renderLlmsFull } = await import('./llms-full.mjs')
  if (llmsFull !== renderLlmsFull()) fail('llms-full.txt must match the registry generator.')
}
if (!llmsFull.includes('docs/agents/configure.md')) fail('llms-full.txt must link docs/agents/configure.md.')
if (!llmsFull.includes('This file is the self-contained agent digest.')) {
  fail('llms-full.txt must say that it is the self-contained agent digest.')
}
if (llmsFull.split(/\r?\n/).length < 400) {
  fail('llms-full.txt must include the agent page text, not only links.')
}
for (const relativePath of [
  'docs/agents/doctor.md',
  'docs/reference/cli.md',
  'docs/reference/errors.md',
  'docs/agents/host-integration.md',
  'skills/notivora/SKILL.md',
  'docs/agents/smtp.md',
  'docs/agents/resend.md',
  'docs/agents/whatsapp.md',
  'docs/agents/replies.md',
  'docs/agents/identity-mail.md',
  'docs/agents/host-notices.md',
]) {
  if (!existsSync(path.join(root, relativePath))) fail(`${relativePath} is missing.`)
  if (!llmsFull.includes(relativePath)) fail(`llms-full.txt must link ${relativePath}.`)
}
for (const phrase of [
  'WHATSAPP_TEMPLATE_REQUIRED',
  'PROVIDER_GROUP_CONFLICT',
  'Fan-out uses `audience` when `audiences` is selected.',
  'createNotivoraForTests',
  'notifications.close()',
]) {
  if (!llmsFull.includes(phrase)) fail(`llms-full.txt must contain: ${phrase}`)
}
for (const preset of TESTED_PRESETS) {
  const page = readFileSync(path.join(root, 'docs/agents/presets', `${preset}.md`), 'utf8')
  if (!page.includes('## Host helpers')) fail(`${preset} preset page must contain a Host helpers section.`)
}
if (!Array.isArray(pkgJson.files) || !pkgJson.files.includes('llms.txt')) {
  fail('the npm package must ship llms.txt.')
}

if (!existsSync(path.join(root, 'docs/agents/provider-live-suite.md'))) {
  fail('docs/agents/provider-live-suite.md is missing.')
}
if (capabilitiesPkg.providerLiveSuite !== 'present' && capabilitiesPkg.providerLiveSuite !== 'tested') {
  fail('providerLiveSuite must be present or tested.')
}
if (!existsSync(path.join(root, 'packages/notivora/test-providers-dist/catalog.js'))) {
  fail('packages/notivora/test-providers-dist/catalog.js is missing. Run typecheck first.')
}
const catalog = await import('../packages/notivora/test-providers-dist/catalog.js')
const phase1Landed =
  Array.isArray(catalog.PHASE1_PATHS) &&
  catalog.PHASE1_PATHS.every((id) => {
    const row = catalog.scenarios.find((scenario) => scenario.id === id)
    return row && !row.skipReason && typeof row.run === 'function'
  })
if (capabilitiesPkg.providerLiveSuite === 'tested' && !phase1Landed) {
  fail('providerLiveSuite stays present until every phase 1 catalog row has a scenario.')
}
if (phase1Landed && capabilitiesPkg.providerLiveSuite !== 'tested') {
  fail('providerLiveSuite must be tested once every phase 1 catalog row has a scenario.')
}
const expectedLive = catalog.providerLiveMap()
if (!capabilitiesPkg.providerLive || typeof capabilitiesPkg.providerLive !== 'object') {
  fail('capabilities.json must contain providerLive.')
}
const liveKeys = Object.keys(capabilitiesPkg.providerLive)
if (liveKeys.length !== catalog.scenarios.length) {
  fail('providerLive must list every catalog path and no extra path.')
}
for (const row of catalog.scenarios) {
  const id = row.id
  const claim = capabilitiesPkg.providerLive[id]
  if (typeof claim !== 'string' || claim.trim() === '') {
    fail(`providerLive is missing ${id}.`)
  }
  if (claim !== expectedLive[id]) {
    fail(`providerLive.${id} must match the catalog claim.`)
  }
  if (claim === 'tested') {
    if (row.skipReason || row.liveRecorded !== true) {
      fail(`providerLive.${id} must stay skipped until a real run is recorded.`)
    }
    if (!limitations.includes('Verified with a live provider API')) {
      fail('limitations.md must keep the verified live heading.')
    }
    continue
  }
  if (!claim.startsWith('skipped: ')) {
    fail(`providerLive.${id} must be skipped: <reason> or tested after a real run.`)
  }
  if (!limitations.includes(id) && !limitations.includes(`\`${id}\``)) {
    fail(`limitations.md must list unverified path ${id}.`)
  }
}
const limitationsVerified = limitations.split('## Still unverified')[0] ?? ''
const limitationsUnverified = limitations.split('## Still unverified')[1] ?? ''
if (!limitationsUnverified) {
  fail('limitations.md must keep a Still unverified section.')
}
const allLiveSkipped = catalog.scenarios.every((row) => expectedLive[row.id] !== 'tested')
if (allLiveSkipped && !limitationsVerified.includes('None yet')) {
  fail('limitations.md must say no live provider API path is verified yet.')
}
for (const row of catalog.scenarios) {
  const id = row.id
  if (expectedLive[id] === 'tested') {
    if (!limitationsVerified.includes(id) && !limitationsVerified.includes(`\`${id}\``)) {
      fail(`limitations.md must list verified path ${id}.`)
    }
    continue
  }
  if (!limitationsUnverified.includes(id) && !limitationsUnverified.includes(`\`${id}\``)) {
    fail(`limitations.md Still unverified must list ${id}.`)
  }
  if (limitationsVerified.includes(`\`${id}\``)) {
    fail(`limitations.md must not list skipped path ${id} as verified.`)
  }
}
if (
  capabilitiesPkg.providerLive['resend-inbound-signed'] === 'tested' &&
  !limitations.includes('Verified with a live provider API')
) {
  fail('Resend inbound can be tested only after a real signed webhook run.')
}
if (
  capabilitiesPkg.providerLive['ses-sns-signed'] === 'tested' &&
  !limitations.includes('Verified with a live provider API')
) {
  fail('SES SNS can be tested only after a real signed bounce run.')
}
if (
  capabilitiesPkg.providerLive['twilio-sms-live-delivery'] === 'tested' ||
  capabilitiesPkg.providerLive['twilio-whatsapp'] === 'tested' ||
  capabilitiesPkg.providerLive['production-inbox-or-phone'] === 'tested'
) {
  fail('Twilio live handset delivery, WhatsApp, and production inboxes stay unclaimed.')
}
if (!limitations.includes('sandbox needs a phone join, a 3-day session, and approved templates')) {
  fail('limitations.md must keep the WhatsApp sandbox skip reason.')
}
if (!limitations.includes('needs a real handset and a public webhook')) {
  fail('limitations.md must keep the Twilio live SMS delivery skip reason.')
}
if (!limitations.includes('never claimed')) {
  fail('limitations.md must keep production inboxes unclaimed.')
}
const liveSuitePage = readFileSync(path.join(root, 'docs/agents/provider-live-suite.md'), 'utf8')
if (!liveSuitePage.includes('providerLive') || !liveSuitePage.includes('tested')) {
  fail('the live-suite page must distinguish tested from providerLive.')
}
if (!liveSuitePage.includes('ADR 0016')) {
  fail('the live-suite page must name ADR 0016.')
}
if (!liveSuitePage.includes('A missing secret skips that provider job')) {
  fail('the live-suite page must say a missing secret skips that provider job.')
}
if (!liveSuitePage.includes('brevo-sandbox-template-send') || !liveSuitePage.includes('JSON `headers`')) {
  fail('the live-suite page must say the Brevo sandbox drop is posted in the JSON headers object.')
}
if (!liveSuitePage.includes('slack-incoming-webhook-send') || !liveSuitePage.includes('HTTP 200')) {
  fail('the live-suite page must say the Slack scenario asserts HTTP 200 ok.')
}
if (!liveSuitePage.includes('discord-webhook-send') || !liveSuitePage.includes('wait=true')) {
  fail('the live-suite page must say the Discord scenario posts with wait=true.')
}
if (!liveSuitePage.includes('smtp-capture-send') || !liveSuitePage.includes('STARTTLS')) {
  fail('the live-suite page must say the SMTP scenario proves STARTTLS or the URL scheme.')
}
if (!liveSuitePage.includes('must advertise STARTTLS')) {
  fail('the live-suite page must say a capture server on smtp:// must advertise STARTTLS.')
}
if (!liveSuitePage.includes('vonage-sms-verified-send') || !liveSuitePage.includes('rest.nexmo.com/sms/json')) {
  fail('the live-suite page must say the Vonage scenario posts to the SMS JSON API.')
}
if (!liveSuitePage.includes('telegram-getme-and-send') || !liveSuitePage.includes('getMe')) {
  fail('the live-suite page must say the Telegram scenario calls getMe.')
}
if (!liveSuitePage.includes('Inbound `/start` and replies stay unclaimed')) {
  fail('the live-suite page must leave Telegram inbound unclaimed.')
}
if (!liveSuitePage.includes('web-push-stored-subscription') || !liveSuitePage.includes('subscription expired')) {
  fail('the live-suite page must say the Web Push scenario skips an expired subscription.')
}
if (!liveSuitePage.includes('resend-inbound-signed') || !liveSuitePage.includes('email.received')) {
  fail('the live-suite page must say the Resend inbound scenario waits for a real email.received webhook.')
}
if (!liveSuitePage.includes('locally signed fixture')) {
  fail('the live-suite page must say a locally signed fixture is not a live claim.')
}
if (!liveSuitePage.includes('port 8787') || !liveSuitePage.includes('HTTPS origin')) {
  fail('the live-suite page must say the Resend inbound public URL is an HTTPS origin that reaches this suite process.')
}
if (!liveSuitePage.includes('ses-sns-signed') || !liveSuitePage.includes('sns.<region>.amazonaws.com')) {
  fail('the live-suite page must say the SES SNS scenario verifies a real bounce notification.')
}
if (!liveSuitePage.includes('3 minutes')) {
  fail('the live-suite page must say the SES SNS bounce wait can last 3 minutes.')
}
if (!liveSuitePage.includes('snsVerifier: () => true')) {
  fail('the live-suite page must say snsVerifier: () => true is not a live claim.')
}
if (!liveSuitePage.includes('fcm.googleapis.com') || !liveSuitePage.includes('android.googleapis.com')) {
  fail('the live-suite page must name the allowlisted Web Push hosts.')
}
if (!liveSuitePage.includes('providerLiveSuite') || !liveSuitePage.includes('That suite claim is not a live call')) {
  fail('the live-suite page must say providerLiveSuite tested is not a live call.')
}
if (!liveSuitePage.includes('Phase 2 paths:')) {
  fail('the live-suite page must list phase 2 paths separately from phase 1.')
}
if (!liveSuitePage.includes('There is no WhatsApp live-send scenario')) {
  fail('the live-suite page must say there is no WhatsApp live-send scenario.')
}
if (!liveSuitePage.includes('Test credentials cannot stand in')) {
  fail('the live-suite page must say Twilio test credentials cannot stand in for live handset delivery.')
}
if (!liveSuitePage.includes('Slack inbound stays unclaimed')) {
  fail('the live-suite page must leave Slack inbound unclaimed.')
}
if (!llmsFull.includes('docs/agents/provider-live-suite.md')) {
  fail('llms-full.txt must link docs/agents/provider-live-suite.md.')
}
if (!llmsFull.includes('`tested` is the fake suite')) {
  fail('llms-full.txt must say that tested is the fake suite.')
}
if (!llmsFull.includes('A skipped GitHub job is not a passed live call')) {
  fail('llms-full.txt must say that a skipped GitHub job is not a passed live call.')
}
const providerPages = [
  'docs/agents/resend.md',
  'docs/agents/ses.md',
  'docs/agents/brevo.md',
  'docs/agents/twilio-sms.md',
  'docs/agents/slack.md',
  'docs/agents/discord.md',
  'docs/agents/smtp.md',
  'docs/agents/vonage-sms.md',
  'docs/agents/telegram.md',
  'docs/agents/whatsapp.md',
  'docs/agents/web-push.md',
]
for (const relativePath of providerPages) {
  const page = readFileSync(path.join(root, relativePath), 'utf8')
  if (!page.includes('providerLive')) fail(`${relativePath} must mention providerLive.`)
  if (relativePath === 'docs/agents/resend.md') {
    if (!page.includes('never open a socket')) fail('resend page must keep the fake-suite socket sentence.')
    if (!page.includes('delivered+<run>@resend.dev') || !page.includes('last_event')) {
      fail('resend page must say what the live suite proves.')
    }
    if (!page.includes('opened') || !page.includes('clicked')) {
      fail('resend page must say a delivered poll accepts a later opened or clicked event.')
    }
    if (!page.includes('Svix')) fail('resend page must leave Svix webhook delivery unclaimed.')
    if (!page.includes('email.received') || !page.includes('locally signed fixture')) {
      fail('resend page must say the inbound live path verifies a real signed webhook.')
    }
    if (
      capabilitiesPkg.providerLive['resend-send-delivered'] !== 'tested' &&
      !page.includes('Outbound `providerLive` stays `skipped`')
    ) {
      fail('resend page must say outbound providerLive stays skipped until a real run exists.')
    }
    if (capabilitiesPkg.providerLive['resend-inbound-signed'] !== 'tested' && !page.includes('Inbound `providerLive` stays `skipped`')) {
      fail('resend page must say inbound providerLive stays skipped until a real signed webhook run exists.')
    }
  } else if (relativePath === 'docs/agents/twilio-sms.md') {
    if (!page.includes('never open a socket')) fail('twilio-sms page must keep the fake-suite socket sentence.')
    if (!page.includes('+15005550006') || !page.includes('+15005550001')) {
      fail('twilio-sms page must say what the live suite proves.')
    }
    if (!page.includes('NOTIVORA_PROVIDER_LIVE_TWILIO_TEST') || !page.includes('21211')) {
      fail('twilio-sms page must require the Twilio test flag and the documented invalid-to error.')
    }
    if (!page.includes('WhatsApp') || !page.includes('real SMS')) {
      fail('twilio-sms page must leave a real SMS and WhatsApp unclaimed.')
    }
    if (!page.includes('twilio-sms-live-delivery') || !page.includes('needs a real handset and a public webhook')) {
      fail('twilio-sms page must keep live handset delivery skipped with the catalog reason.')
    }
    if (!page.includes('Test credentials cannot stand in')) {
      fail('twilio-sms page must say test credentials cannot stand in for live handset delivery.')
    }
    if (capabilitiesPkg.providerLive['twilio-sms-test-credentials-success'] !== 'tested' && !page.includes('`skipped`')) {
      fail('twilio-sms page must say providerLive stays skipped until a real run exists.')
    }
  } else if (relativePath === 'docs/agents/brevo.md') {
    if (!page.includes('never open a socket')) fail('brevo page must keep the fake-suite socket sentence.')
    if (!page.includes('X-Sib-Sandbox') || !page.includes('notivora-live+<run>@example.com')) {
      fail('brevo page must say what the live suite proves.')
    }
    if (!page.includes('JSON `headers`')) {
      fail('brevo page must say the sandbox drop is also posted in the JSON headers object.')
    }
    if (!page.includes('does not deliver') || !page.includes('inbound')) {
      fail('brevo page must leave delivery and inbound unclaimed.')
    }
    if (capabilitiesPkg.providerLive['brevo-sandbox-template-send'] !== 'tested' && !page.includes('`skipped`')) {
      fail('brevo page must say providerLive stays skipped until a real run exists.')
    }
  } else if (relativePath === 'docs/agents/slack.md') {
    if (!page.includes('never open a socket')) fail('slack page must keep the fake-suite socket sentence.')
    if (!page.includes('https://hooks.slack.com/services/') || !page.includes('HTTP 200')) {
      fail('slack page must say what the live suite proves.')
    }
    if (!page.includes('omit the webhook URL') && !page.includes('omits the webhook URL')) {
      fail('slack page must say the webhook URL stays out of list JSON, doctor, reports, and logs.')
    }
    if (!page.includes('replies') || !page.includes('action buttons')) {
      fail('slack page must leave Slack replies and action buttons unclaimed.')
    }
    if (capabilitiesPkg.providerLive['slack-incoming-webhook-send'] !== 'tested' && !page.includes('`skipped`')) {
      fail('slack page must say providerLive stays skipped until a real run exists.')
    }
  } else if (relativePath === 'docs/agents/discord.md') {
    if (!page.includes('never open a socket')) fail('discord page must keep the fake-suite socket sentence.')
    if (!page.includes('wait=true') || !page.includes('message id') || !page.includes('HTTP 200')) {
      fail('discord page must say what the live suite proves.')
    }
    if (!page.includes('omit the webhook URL') && !page.includes('omits the webhook URL')) {
      fail('discord page must say the webhook URL stays out of list JSON, doctor, reports, and logs.')
    }
    if (!page.includes('replies') || !page.includes('action buttons')) {
      fail('discord page must leave Discord replies and action buttons unclaimed.')
    }
    if (capabilitiesPkg.providerLive['discord-webhook-send'] !== 'tested' && !page.includes('`skipped`')) {
      fail('discord page must say providerLive stays skipped until a real run exists.')
    }
  } else if (relativePath === 'docs/agents/web-push.md') {
    if (!page.includes('never open a socket')) fail('web-push page must keep the fake-suite socket sentence.')
    if (!page.includes('{ title, body }') || !page.includes('HTTP 2xx') || !page.includes('pushSubscriptions.put')) {
      fail('web-push page must say what the live suite proves.')
    }
    if (!page.includes('subscription expired')) {
      fail('web-push page must say a gone subscription skips with subscription expired.')
    }
    if (!page.includes('omit the VAPID private key') && !page.includes('omits the VAPID private key')) {
      fail('web-push page must say the VAPID private key and subscription auth secret stay out of list JSON, doctor, reports, and logs.')
    }
    if (!page.includes('fcm.googleapis.com') || !page.includes('android.googleapis.com')) {
      fail('web-push page must name the allowlisted push service hosts.')
    }
    if (!page.includes('the endpoint')) {
      fail('web-push page must say the endpoint stays out of list JSON, doctor, reports, and logs.')
    }
    if (capabilitiesPkg.providerLive['web-push-stored-subscription'] !== 'tested' && !page.includes('`skipped`')) {
      fail('web-push page must say providerLive stays skipped until a real run exists.')
    }
  } else if (relativePath === 'docs/agents/telegram.md') {
    if (!page.includes('never open a socket')) fail('telegram page must keep the fake-suite socket sentence.')
    if (!page.includes('getMe') || !page.includes('sendMessage') || !page.includes('known chat')) {
      fail('telegram page must say what the live suite proves.')
    }
    if (!page.includes('omit the bot token') && !page.includes('omits the bot token')) {
      fail('telegram page must say the bot token stays out of doctor JSON, reports, and logs.')
    }
    if (!page.includes('omits the full chat id') && !page.includes('omit the full chat id')) {
      fail('telegram page must say list JSON omits the full chat id.')
    }
    if (!page.includes('inbound') || !page.includes('/start') || !page.includes('replies')) {
      fail('telegram page must leave inbound /start and replies unclaimed.')
    }
    if (capabilitiesPkg.providerLive['telegram-getme-and-send'] !== 'tested' && !page.includes('`skipped`')) {
      fail('telegram page must say providerLive stays skipped until a real run exists.')
    }
  } else if (relativePath === 'docs/agents/vonage-sms.md') {
    if (!page.includes('never open a socket')) fail('vonage-sms page must keep the fake-suite socket sentence.')
    if (!page.includes('rest.nexmo.com/sms/json') || !page.includes('verified')) {
      fail('vonage-sms page must say what the live suite proves.')
    }
    if (!page.includes('omit the API secret') && !page.includes('omits the API secret')) {
      fail('vonage-sms page must say the API secret stays out of doctor JSON, reports, and logs.')
    }
    if (!page.includes('delivery receipts') || !page.includes('inbound')) {
      fail('vonage-sms page must leave delivery receipts and inbound SMS unclaimed.')
    }
    if (capabilitiesPkg.providerLive['vonage-sms-verified-send'] !== 'tested' && !page.includes('`skipped`')) {
      fail('vonage-sms page must say providerLive stays skipped until a real run exists.')
    }
  } else if (relativePath === 'docs/agents/smtp.md') {
    if (!page.includes('They never connect to a real server.')) fail('smtp page must keep the fake-suite server sentence.')
    if (!page.includes('STARTTLS') || !page.includes('smtps') || !page.includes('AUTH')) {
      fail('smtp page must say what the live suite proves.')
    }
    if (!page.includes('must advertise STARTTLS')) {
      fail('smtp page must say a capture server on smtp:// must advertise STARTTLS.')
    }
    if (!page.includes('omit the SMTP URL') && !page.includes('omits the SMTP URL')) {
      fail('smtp page must say the SMTP URL stays out of doctor JSON, reports, and logs.')
    }
    if (!page.includes('bounce') || !page.includes('inbound')) {
      fail('smtp page must leave bounce handling and SMTP inbound unclaimed.')
    }
    if (capabilitiesPkg.providerLive['smtp-capture-send'] !== 'tested' && !page.includes('`skipped`')) {
      fail('smtp page must say providerLive stays skipped until a real run exists.')
    }
  } else if (relativePath === 'docs/agents/ses.md') {
    if (!page.includes('never call AWS')) fail('ses page must keep the fake-suite AWS sentence.')
    if (!page.includes('success@simulator.amazonses.com') || !page.includes('bounce@simulator.amazonses.com')) {
      fail('ses page must say what the live suite proves.')
    }
    if (!page.includes('SNS')) fail('ses page must leave SNS webhook delivery unclaimed.')
    if (!page.includes('sns.<region>.amazonaws.com') || !page.includes('snsVerifier: () => true')) {
      fail('ses page must say the SNS live path uses the real verifier.')
    }
    if (!page.includes('3 minutes')) {
      fail('ses page must say the SNS bounce wait can last 3 minutes.')
    }
    if (
      capabilitiesPkg.providerLive['ses-simulator-success'] !== 'tested' &&
      !page.includes('Simulator `providerLive` stays `skipped`')
    ) {
      fail('ses page must say simulator providerLive stays skipped until a real run exists.')
    }
    if (capabilitiesPkg.providerLive['ses-sns-signed'] !== 'tested' && !page.includes('SNS `providerLive` stays `skipped`')) {
      fail('ses page must say SNS providerLive stays skipped until a real signed bounce run exists.')
    }
  } else if (!page.includes('`skipped`')) {
    fail(`${relativePath} must say providerLive stays skipped until a later run exists.`)
  }
  if (/live-tested/i.test(page)) {
    fail(`${relativePath} must not claim a live path that the catalog marks skipped.`)
  }
}
if (!capabilitiesPkg.notes?.some((note) => note.includes('A skipped GitHub job is not a passed live call'))) {
  fail('capabilities notes must say that a skipped GitHub job is not a passed live call.')
}
const cliPage = readFileSync(path.join(root, 'docs/reference/cli.md'), 'utf8')
if (!cliPage.includes('providerLive')) fail('docs/reference/cli.md must mention providerLive.')
const workflowPath = path.join(root, '.github/workflows/provider-live.yml')
if (!existsSync(workflowPath)) fail('.github/workflows/provider-live.yml is missing.')
const workflow = readFileSync(workflowPath, 'utf8')
if (workflow.includes('pull_request')) fail('provider-live.yml must not run on pull requests.')
if (!workflow.includes('environment: provider-live')) fail('provider-live.yml must use the provider-live environment.')
if (!workflow.includes('secrets-gate:')) fail('provider-live.yml must gate provider jobs on configured secrets.')
if (!workflow.includes('needs: secrets-gate')) fail('provider-live.yml must skip a provider job when that provider secrets are missing.')
if (!workflow.includes("needs.secrets-gate.outputs.resend == 'true'")) {
  fail('provider-live.yml must skip the Resend job when Resend secrets are missing.')
}
if (workflow.includes('pnpm add')) fail('provider-live.yml must not mutate the lockfile with pnpm add.')
if (!workflow.includes('--provider resend')) fail('provider-live.yml must pass --provider resend.')
if (!workflow.includes('--provider ses')) fail('provider-live.yml must pass --provider ses.')
if (!workflow.includes('--provider twilio-sms')) fail('provider-live.yml must pass --provider twilio-sms.')
if (!workflow.includes('--provider brevo')) fail('provider-live.yml must pass --provider brevo.')
if (!workflow.includes('--provider slack')) fail('provider-live.yml must pass --provider slack.')
if (!workflow.includes('--provider discord')) fail('provider-live.yml must pass --provider discord.')
if (!workflow.includes('--provider smtp')) fail('provider-live.yml must pass --provider smtp.')
if (!workflow.includes('--provider vonage-sms')) fail('provider-live.yml must pass --provider vonage-sms.')
if (!workflow.includes('--provider telegram')) fail('provider-live.yml must pass --provider telegram.')
if (!workflow.includes('--provider web-push')) fail('provider-live.yml must pass --provider web-push.')
if (!workflow.includes('@aws-sdk/client-sesv2')) fail('provider-live.yml must install the optional SES peer.')
for (const phrase of [
  'resend-send-delivered',
  'resend-send-bounced',
  'resend-send-complained',
  'ses-simulator-success',
  'ses-simulator-bounce',
  'twilio-sms-test-credentials-success',
  'twilio-sms-test-credentials-invalid-to',
  'brevo-sandbox-template-send',
  'slack-incoming-webhook-send',
  'discord-webhook-send',
]) {
  if (!workflow.includes(phrase)) fail(`provider-live.yml must pin phase 1 scenario ${phrase}.`)
}
if (!workflow.includes('smtp-capture-send')) fail('provider-live.yml must pin smtp-capture-send.')
if (!workflow.includes('vonage-sms-verified-send')) fail('provider-live.yml must pin vonage-sms-verified-send.')
if (!workflow.includes('telegram-getme-and-send')) fail('provider-live.yml must pin telegram-getme-and-send.')
if (!workflow.includes('web-push-stored-subscription')) fail('provider-live.yml must pin web-push-stored-subscription.')
if (!workflow.includes('android\\.googleapis\\.com')) fail('provider-live.yml must refuse an Android Web Push endpoint in the job summary.')
if (!workflow.includes('resend-inbound-signed')) fail('provider-live.yml must pin resend-inbound-signed.')
if (!workflow.includes('ses-sns-signed')) fail('provider-live.yml must pin ses-sns-signed.')
if (
  workflow.includes('twilio-sms-live-delivery') ||
  workflow.includes('twilio-whatsapp') ||
  workflow.includes('production-inbox-or-phone')
) {
  fail('provider-live.yml must not run never-claimed paths.')
}
const readme = readFileSync(path.join(root, 'README.md'), 'utf8')
if (!readme.includes('A skipped job is not a live claim') || !readme.includes('providerLive')) {
  fail('README.md must say a skipped job is not a live claim and tell the reader to read providerLive.')
}
if (/every provider was live-tested/i.test(readme) || /every provider was live-tested/i.test(skill) || /every provider was live-tested/i.test(llms)) {
  fail('shared agent docs must not say every provider was live-tested.')
}
const hostIntegration = readFileSync(path.join(root, 'docs/agents/host-integration.md'), 'utf8')
if (!hostIntegration.includes('createNotivoraForTests') || !hostIntegration.includes('not a host test requirement')) {
  fail('host-integration.md must keep host tests on createNotivoraForTests and leave the live suite to the maintainer.')
}
if (!hostIntegration.includes('providerLive')) {
  fail('host-integration.md must tell the host to read providerLive before claiming a live path.')
}
const agentsPage = readFileSync(path.join(root, 'AGENTS.md'), 'utf8')
if (!agentsPage.includes('providerLive') || !agentsPage.includes('WhatsApp live send')) {
  fail('AGENTS.md must distinguish providerLive and keep WhatsApp live send skipped.')
}
if (existsSync(path.join(root, 'packages/notivora/test-providers/scenarios/whatsapp.ts'))) {
  fail('there must be no WhatsApp live-send scenario.')
}

const FAMILY_NAMES = [
  'AuthVora',
  'Payvora',
  'Filevora',
  'GenVora',
  'authvora',
  'payvora',
  'filevora',
  'genvora',
  'createAuthvoraSendMail',
  'payvoraOwnerNotice',
  'bindAuthvoraMemberRemoved',
  'toNotivoraRecipient',
]

function walkScan(relativeDir, files) {
  const absolute = path.join(root, relativeDir)
  if (!existsSync(absolute)) return
  for (const name of readdirSync(absolute)) {
    if (name === 'node_modules' || name === 'dist' || name === '.git') continue
    const relative = path.join(relativeDir, name)
    const info = statSync(path.join(root, relative))
    if (info.isDirectory()) walkScan(relative, files)
    else files.push(relative)
  }
}

const scanFiles = [
  'README.md',
  'AGENTS.md',
  'skills/notivora/SKILL.md',
  'llms.txt',
  'llms-full.txt',
  'notivora.integration.json',
  'packages/notivora/README.md',
  'packages/notivora/llms.txt',
  'packages/notivora/notivora.integration.json',
  'adr/0019-standalone-host-hooks.md',
  'scripts/recipes.mjs',
  'scripts/preset-pages.mjs',
  'scripts/llms-full.mjs',
  'docs/agents/capabilities.json',
  'packages/notivora/capabilities.json',
  '.env.example',
]
walkScan('packages/notivora/src', scanFiles)
walkScan('packages/notivora/test', scanFiles)
walkScan('packages/notivora/dist', scanFiles)
walkScan('scripts/recipes', scanFiles)
walkScan('docs', scanFiles)
walkScan('examples', scanFiles)
for (const relative of scanFiles) {
  if (!existsSync(path.join(root, relative))) continue
  const text = readFileSync(path.join(root, relative), 'utf8')
  for (const name of FAMILY_NAMES) {
    if (text.includes(name)) fail(`${relative} must not name ${name}.`)
  }
}

const HOST_BOUNDARY_FILES = [
  'README.md',
  'skills/notivora/SKILL.md',
  'llms.txt',
  'llms-full.txt',
  'packages/notivora/README.md',
  'packages/notivora/llms.txt',
  'scripts/preset-pages.mjs',
  'scripts/llms-full.mjs',
]
walkScan('docs/agents', HOST_BOUNDARY_FILES)
walkScan('docs/reference', HOST_BOUNDARY_FILES)
if (existsSync(path.join(root, 'docs/limitations.md'))) HOST_BOUNDARY_FILES.push('docs/limitations.md')
const OLD_HOST_STOP_PHRASES = [
  '## Stop list',
  '### Stop list',
  'Host tables not to create',
  'Do not create these host tables',
  'Do not create notification tables.',
  'Do not call a provider from the host.',
  'Do not loop `send` for members.',
  'Do not loop `send` per member',
  'Do not add a host table for notifications',
  'Do not add a direct dependency on nodemailer',
  'Do not write provider webhook signature checks in the host.',
  'Do not build a settings UI inside this package.',
  'Do not publish the package.',
  'Do not add an email provider for this preset.',
  'Do not add a second mailer beside NotiVora.',
  'Do not add the `resend` npm package',
  'Do not add a Brevo SDK',
  'Do not add the `twilio` npm package',
  'Do not add the `vonage` npm package',
  'Do not build that page inside NotiVora.',
  'Do not mark a feature tested in the host app.',
]
for (const relative of HOST_BOUNDARY_FILES) {
  if (!existsSync(path.join(root, relative))) continue
  const text = readFileSync(path.join(root, relative), 'utf8')
  for (const phrase of OLD_HOST_STOP_PHRASES) {
    if (text.includes(phrase)) fail(`${relative} still uses the old host stop-list phrase: ${phrase}`)
  }
}
if (!readFileSync(path.join(root, 'skills/notivora/SKILL.md'), 'utf8').includes('## Host boundary')) {
  fail('the skill must contain a Host boundary section.')
}
if (!readFileSync(path.join(root, 'docs/agents/host-integration.md'), 'utf8').includes('The host may add its own tables, routes, and UI beside NotiVora delivery.')) {
  fail('host-integration.md must say the host may add its own tables, routes, and UI.')
}
