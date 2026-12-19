import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { FEATURE_PRESETS, resolveFeatureSelection } from '../dist/features/registry.js'
import { envFor, routesFor, tablesFor } from '../dist/features/list.js'
import { planInit } from '../dist/init.js'
import { createNotivoraForTests } from '../dist/testing/index.js'
import { listNotivoraTables } from '../dist/storage/migrate.js'
import { openDriver } from '../dist/storage/driver.js'
import type { RoutingConfig } from '../dist/routing.js'
import type { TenantRecipient } from '../dist/types/index.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

const ROUTING: RoutingConfig = {
  security: { mode: 'all', channels: ['email', 'in_app'] },
  transactional: { mode: 'fallback', channels: ['email', 'in_app'] },
  product: { mode: 'all', channels: ['in_app', 'email', 'web_push'] },
}

function readCapabilities(relativePath: string): {
  features: Record<string, { tested?: boolean }>
  presets: Record<string, { tested?: boolean }>
} {
  return JSON.parse(readFileSync(path.join(root, relativePath), 'utf8')) as {
    features: Record<string, { tested?: boolean }>
    presets: Record<string, { tested?: boolean }>
  }
}

function browserSubscription(endpoint: string) {
  const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const publicJwk = pair.publicKey.export({ format: 'jwk' })
  const publicKey = Buffer.concat([
    Buffer.from([0x04]),
    Buffer.from(publicJwk.x ?? '', 'base64url'),
    Buffer.from(publicJwk.y ?? '', 'base64url'),
  ])
  return {
    endpoint,
    keys: {
      p256dh: publicKey.toString('base64url'),
      auth: randomBytes(16).toString('base64url'),
    },
  }
}

async function putSubscription(
  handler: (request: Request) => Promise<Response>,
  subjectId: string,
  endpoint: string,
) {
  const subscription = browserSubscription(endpoint)
  const created = await handler(
    new Request('http://notivora.local/notivora/push-subscriptions', {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        'x-subject-id': subjectId,
      },
      body: JSON.stringify({ endpoint: subscription.endpoint, keys: subscription.keys }),
    }),
  )
  assert.equal(created.status, 200)
}

const MEMBERS: TenantRecipient[] = [
  { subjectId: 'user-owner', role: 'owner', email: 'owner@example.com' },
  { subjectId: 'user-member-1', role: 'member', email: 'member1@example.com' },
  { subjectId: 'user-member-2', role: 'member', email: 'member2@example.com' },
]

test('a tested preset cannot contain an untested feature', () => {
  for (const relativePath of ['docs/agents/capabilities.json', 'packages/notivora/capabilities.json']) {
    const capabilities = readCapabilities(relativePath)
    for (const [preset, value] of Object.entries(capabilities.presets)) {
      if (value.tested !== true) continue
      const members = FEATURE_PRESETS[preset as keyof typeof FEATURE_PRESETS]
      assert.ok(members, `preset ${preset} is marked tested but is missing from the registry`)
      for (const member of members) {
        assert.equal(
          capabilities.features[member]?.tested,
          true,
          `preset ${preset} is marked tested while member ${member} is untested`,
        )
      }
    }
  }
})

test('product and workspace are tested only when every member is tested', () => {
  const capabilities = readCapabilities('docs/agents/capabilities.json')
  for (const preset of ['product', 'workspace'] as const) {
    for (const member of FEATURE_PRESETS[preset]) {
      assert.equal(capabilities.features[member]?.tested, true)
    }
    assert.equal(capabilities.presets[preset]?.tested, true)
  }
})

test('product and workspace pages list the same tables, routes, and env as the registry', async () => {
  for (const preset of ['product', 'workspace'] as const) {
    const page = readFileSync(path.join(root, 'docs/agents/presets', `${preset}.md`), 'utf8')
    const features = resolveFeatureSelection(preset)
    for (const table of tablesFor(features)) assert.equal(page.includes(`- \`${table}\``), true)
    for (const route of routesFor(features)) assert.equal(page.includes(`- \`${route}\``), true)
    for (const key of envFor(features)) {
      const listed = key === 'NOTIVORA_FEATURES' ? `NOTIVORA_FEATURES=${preset}` : key
      assert.equal(page.includes(`- \`${listed}\``), true)
    }
    const { databaseUrl } = await createNotivoraForTests({ features: preset })
    const driver = await openDriver(databaseUrl)
    try {
      assert.deepEqual(await listNotivoraTables(driver), [...tablesFor(features)].sort())
    } finally {
      await driver.close()
    }
  }
})

test('product send uses in-app, email, and web push', async () => {
  const { notifications, handler, resend, webPush } = await createNotivoraForTests({
    features: 'product',
    routing: ROUTING,
  })
  await putSubscription(handler, 'user-1', 'https://push.example/product-preset')
  const sent = await notifications.send({
    idempotencyKey: 'invoice-paid:inv_1',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'product',
    channels: ['in_app', 'email', 'web_push'],
    inline: { title: 'Invoice paid', body: 'Invoice inv_1 is paid.' },
  })
  assert.equal(sent.deliveries.length, 3)
  assert.deepEqual(
    sent.deliveries.map((delivery) => delivery.channel).sort(),
    ['email', 'in_app', 'web_push'],
  )
  assert.equal(sent.deliveries.every((delivery) => delivery.status === 'sent'), true)
  assert.equal(resend.requests.length, 1)
  assert.equal(webPush.requests.length, 1)
})

test('product send without channels follows the routing policy', async () => {
  const { notifications, handler, resend, webPush } = await createNotivoraForTests({
    features: 'product',
    routing: ROUTING,
  })
  await putSubscription(handler, 'user-1', 'https://push.example/product-policy')
  const sent = await notifications.send({
    idempotencyKey: 'invoice-paid:policy',
    to: { subjectId: 'user-1', email: 'a@example.com' },
    category: 'product',
    inline: { title: 'Invoice paid', body: 'Invoice inv_1 is paid.' },
  })
  assert.deepEqual(
    sent.deliveries.map((delivery) => delivery.channel).sort(),
    ['email', 'in_app', 'web_push'],
  )
  assert.equal(resend.requests.length, 1)
  assert.equal(webPush.requests.length, 1)
})

test('workspace send fans out to owners and members and skips the actor', async () => {
  const { notifications, handler, resend, webPush } = await createNotivoraForTests({
    features: 'workspace',
    routing: ROUTING,
    resolveTenantRecipients: async () => MEMBERS,
  })
  await putSubscription(handler, 'user-member-1', 'https://push.example/member-1')
  await putSubscription(handler, 'user-member-2', 'https://push.example/member-2')
  const sent = await notifications.send({
    idempotencyKey: 'file-ready:file_1',
    actorSubjectId: 'user-owner',
    tenantId: 'acme',
    audience: { roles: ['owner', 'member'], exceptActor: true },
    category: 'product',
    channels: ['in_app', 'email', 'web_push'],
    inline: { title: 'File ready', body: 'file_1 is ready.' },
  })
  assert.equal(sent.deliveries.some((delivery) => delivery.subjectId === 'user-owner'), false)
  assert.deepEqual(
    [...new Set(sent.deliveries.map((delivery) => delivery.subjectId))].sort(),
    ['user-member-1', 'user-member-2'],
  )
  assert.equal(sent.deliveries.filter((delivery) => delivery.channel === 'in_app').length, 2)
  assert.equal(sent.deliveries.filter((delivery) => delivery.channel === 'email' && delivery.status === 'sent').length, 2)
  assert.equal(sent.deliveries.filter((delivery) => delivery.channel === 'web_push' && delivery.status === 'sent').length, 2)
  assert.equal(resend.requests.length, 2)
  assert.equal(webPush.requests.length, 2)
})

test('init for product writes a routing policy and init for workspace writes the member hook', () => {
  const product = planInit({ cwd: root, preset: 'product' })
  assert.equal(product.module.includes("features: 'product'"), true)
  assert.equal(product.module.includes("channels: ['in_app', 'email', 'web_push']"), true)
  assert.equal(product.module.includes('resolveTenantRecipients'), false)
  const workspace = planInit({ cwd: root, preset: 'workspace' })
  assert.equal(workspace.module.includes("features: 'workspace'"), true)
  assert.equal(workspace.module.includes('resolveTenantRecipients'), true)
  assert.equal(workspace.module.includes("channels: ['in_app', 'email', 'web_push']"), true)
  assert.equal(workspace.module.includes('async () => []'), false)
  assert.equal(workspace.module.includes('Return tenant members from resolveTenantRecipients.'), true)
})
