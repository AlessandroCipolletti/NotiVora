import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  IDENTITY_MAIL_TYPES,
  createIdentitySendMail,
  toRecipient,
  type IdentityMail,
} from '../dist/server/index.js'
import { createIdentitySendMail as createIdentitySendMailFromTypes } from '../dist/types/index.js'
import { createNotivoraForTests } from '../dist/testing/index.js'
import { openDriver } from '../dist/storage/driver.js'

const fixtureDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/identity-mail')
const fixtures = readdirSync(fixtureDir)
  .filter((name) => name.endsWith('.json'))
  .sort()

const ACTION_SNIPPETS: Record<string, string | undefined> = {
  email_verification: 'https://app.example/verify-email?token=verify-token-1',
  password_reset: 'https://app.example/reset-password?token=reset-token-1',
  email_change: 'https://app.example/confirm-email-change?token=change-token-1',
  tenant_invite: 'https://app.example/invites/invite-token-1',
}

function loadFixture(name: string): IdentityMail {
  return JSON.parse(readFileSync(path.join(fixtureDir, name), 'utf8')) as IdentityMail
}

async function notificationCategory(databaseUrl: string): Promise<string | undefined> {
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ category: string }>('SELECT category FROM notivora_notifications')
    return row?.category
  } finally {
    await driver.close()
  }
}

test('the fixture directory has one file per identity mail type', () => {
  assert.equal(fixtures.length, IDENTITY_MAIL_TYPES.length)
  assert.deepEqual(
    fixtures.map((file) => file.replace(/\.json$/, '')),
    [...IDENTITY_MAIL_TYPES].sort(),
  )
})

for (const file of fixtures) {
  test(`fixture ${file} sends one captured email`, async () => {
    const message = loadFixture(file)
    const { notifications, capture, resend, databaseUrl } = await createNotivoraForTests({
      features: 'transactional-email',
    })
    const sendMail = createIdentitySendMail({
      notifications,
      publicBaseUrl: 'https://app.example',
      appName: 'Example',
    })
    await sendMail(message)
    assert.equal(capture.messages.length, 1)
    assert.equal(capture.messages[0]?.channel, 'email')
    assert.equal(capture.messages[0]?.to.subjectId, message.to)
    assert.equal(capture.messages[0]?.to.email, message.to)
    assert.equal(resend.requests.length, 1)
    assert.equal((capture.messages[0]?.body ?? '').includes('{{'), false)
    assert.equal((capture.messages[0]?.title ?? '').includes('{{'), false)
    const action = ACTION_SNIPPETS[message.type]
    if (action) assert.equal((capture.messages[0]?.body ?? '').includes(action), true)
    else assert.equal((capture.messages[0]?.body ?? '').includes('https://app.example/'), false)
    if (message.type !== 'tenant_invite') {
      assert.equal(capture.messages[0]?.headers, undefined)
    } else {
      assert.equal(typeof capture.messages[0]?.headers?.['List-Unsubscribe'], 'string')
    }
    const category = await notificationCategory(databaseUrl)
    assert.equal(category, message.type === 'tenant_invite' ? 'transactional' : 'security')
  })
}

test('replay of email_verification with the same token does not send again', async () => {
  const { notifications, resend } = await createNotivoraForTests({ features: 'transactional-email' })
  const sendMail = createIdentitySendMail({
    notifications,
    publicBaseUrl: 'https://app.example',
    appName: 'Example',
  })
  const message = loadFixture('email_verification.json')
  await sendMail(message)
  await sendMail(message)
  assert.equal(resend.requests.length, 1)
})

test('email_change_notice has no unsubscribe header', async () => {
  const { notifications, capture, resend } = await createNotivoraForTests({
    features: 'transactional-email',
  })
  const sendMail = createIdentitySendMail({
    notifications,
    publicBaseUrl: 'https://app.example',
    appName: 'Example',
  })
  await sendMail(loadFixture('email_change_notice.json'))
  assert.equal(capture.messages[0]?.headers, undefined)
  assert.equal(resend.requests[0]?.body.headers, undefined)
})

test('email_verified replay without a token does not send again', async () => {
  const { notifications, resend } = await createNotivoraForTests({ features: 'transactional-email' })
  const sendMail = createIdentitySendMail({
    notifications,
    publicBaseUrl: 'https://app.example',
    appName: 'Example',
  })
  const message = loadFixture('email_verified.json')
  await sendMail(message)
  await sendMail(message)
  assert.equal(resend.requests.length, 1)
})

test('subjectIdFor overrides the default email subject id', async () => {
  const { notifications, capture } = await createNotivoraForTests({ features: 'transactional-email' })
  const sendMail = createIdentitySendMail({
    notifications,
    publicBaseUrl: 'https://app.example',
    appName: 'Example',
    subjectIdFor: () => 'user-1',
  })
  await sendMail(loadFixture('email_verification.json'))
  assert.equal(capture.messages[0]?.to.subjectId, 'user-1')
  assert.equal(capture.messages[0]?.to.email, 'ada@example.com')
})

test('actionPathFor overrides the default action path', async () => {
  const { notifications, capture } = await createNotivoraForTests({ features: 'transactional-email' })
  const sendMail = createIdentitySendMail({
    notifications,
    publicBaseUrl: 'https://app.example',
    appName: 'Example',
    actionPathFor: (type, token) => `/account/${type}?token=${encodeURIComponent(token)}`,
  })
  await sendMail(loadFixture('email_verification.json'))
  assert.equal(
    (capture.messages[0]?.body ?? '').includes('https://app.example/account/email_verification?token=verify-token-1'),
    true,
  )
})

test('unknown identity mail type throws INVALID_INPUT', async () => {
  const { notifications } = await createNotivoraForTests({ features: 'transactional-email' })
  const sendMail = createIdentitySendMail({
    notifications,
    publicBaseUrl: 'https://app.example',
    appName: 'Example',
  })
  await assert.rejects(
    () =>
      sendMail({
        type: 'not-a-mail-type' as IdentityMail['type'],
        to: 'ada@example.com',
        locale: 'en',
        data: { firstName: 'Ada', lastName: 'Lovelace' },
      }),
    (error: unknown) =>
      error instanceof Error &&
      'code' in error &&
      error.code === 'INVALID_INPUT' &&
      error.message === 'Identity mail type is unknown.',
  )
})

test('identity mail stores an identity idempotency key', async () => {
  const { notifications, databaseUrl } = await createNotivoraForTests({ features: 'transactional-email' })
  const sendMail = createIdentitySendMail({
    notifications,
    publicBaseUrl: 'https://app.example',
    appName: 'Example',
  })
  await sendMail(loadFixture('email_verification.json'))
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ idempotency_key: string }>('SELECT idempotency_key FROM notivora_notifications')
    assert.equal(row?.idempotency_key.startsWith('identity:email_verification:'), true)
  } finally {
    await driver.close()
  }
})

test('toRecipient maps id to subjectId', () => {
  assert.deepEqual(toRecipient({ id: 'user-1', email: 'ada@example.com', phone: '+15555550100' }), {
    subjectId: 'user-1',
    email: 'ada@example.com',
    phone: '+15555550100',
  })
})

test('notivora/types exports createIdentitySendMail', () => {
  assert.equal(typeof createIdentitySendMailFromTypes, 'function')
})

test('sendMail delivers through SMTP when smtp is the email provider', async () => {
  const { notifications, smtp } = await createNotivoraForTests({
    features: ['in-app', 'smtp', 'templates', 'preferences'],
  })
  const sendMail = createIdentitySendMail({
    notifications,
    publicBaseUrl: 'https://app.example',
    appName: 'Example',
  })
  await sendMail(loadFixture('email_verification.json'))
  assert.equal(smtp.messages.length, 1)
  assert.equal((smtp.messages[0]?.data ?? '').includes('verify-email?token=verify-token-1'), true)
})

test('sendMail with Brevo throws TEMPLATE_DATA_INVALID because the built-in copy is inline', async () => {
  const { notifications, brevo } = await createNotivoraForTests({
    features: ['in-app', 'brevo', 'templates', 'preferences'],
  })
  const sendMail = createIdentitySendMail({
    notifications,
    publicBaseUrl: 'https://app.example',
    appName: 'Example',
  })
  await assert.rejects(
    () => sendMail(loadFixture('email_verification.json')),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'TEMPLATE_DATA_INVALID',
  )
  assert.equal(brevo.requests.length, 0)
})

test('the notivora package depends only on its own drivers, peers, and test tools', () => {
  const pkg = JSON.parse(
    readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../package.json'), 'utf8'),
  ) as {
    dependencies?: Record<string, string>
    optionalDependencies?: Record<string, string>
    peerDependencies?: Record<string, string>
    devDependencies?: Record<string, string>
  }
  const allowed = new Set([
    'better-sqlite3',
    'mysql2',
    'pg',
    '@aws-sdk/client-sesv2',
    '@modelcontextprotocol/server',
    '@types/node',
    'typescript',
  ])
  const names = [
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.optionalDependencies ?? {}),
    ...Object.keys(pkg.peerDependencies ?? {}),
    ...Object.keys(pkg.devDependencies ?? {}),
  ]
  for (const name of names) assert.equal(allowed.has(name), true)
})
