import assert from 'node:assert/strict'
import test from 'node:test'
import {
  FEATURES,
  FEATURE_IDS,
  FEATURE_PRESETS,
  FeatureSelectionError,
  resolveAvailableSelection,
  resolveFeatureSelection,
} from '../dist/features/registry.js'

function codeOf(error: unknown): string | undefined {
  return error instanceof FeatureSelectionError ? error.code : undefined
}

test("'inbox' equals ['in-app']", () => {
  assert.deepEqual(resolveFeatureSelection('inbox'), ['in-app'])
})

test("'telegram' equals ['telegram'] and does not include an email id", () => {
  const selected = resolveFeatureSelection('telegram')
  assert.deepEqual(selected, ['telegram'])
  for (const emailId of ['smtp', 'resend', 'ses', 'brevo']) {
    assert.equal(selected.includes(emailId as (typeof selected)[number]), false)
  }
})

test('[] is empty and does not throw', () => {
  assert.deepEqual(resolveFeatureSelection([]), [])
})

test("'resend,smtp' throws PROVIDER_GROUP_CONFLICT", () => {
  assert.throws(() => resolveFeatureSelection('resend,smtp'), (error: unknown) => {
    assert.equal(codeOf(error), 'PROVIDER_GROUP_CONFLICT')
    return true
  })
})

test('available catalog may list two email providers', () => {
  const available = resolveAvailableSelection(['in-app', 'resend', 'smtp'])
  assert.equal(available.includes('resend'), true)
  assert.equal(available.includes('smtp'), true)
})

test("'transactional-email,brevo' throws PROVIDER_GROUP_CONFLICT", () => {
  assert.throws(() => resolveFeatureSelection('transactional-email,brevo'), (error: unknown) => {
    assert.equal(codeOf(error), 'PROVIDER_GROUP_CONFLICT')
    return true
  })
})

test("'twilio-sms,twilio-whatsapp' succeeds", () => {
  assert.deepEqual(resolveFeatureSelection('twilio-sms,twilio-whatsapp'), ['twilio-sms', 'twilio-whatsapp'])
})

test("'twilio-sms,vonage-sms' throws PROVIDER_GROUP_CONFLICT", () => {
  assert.throws(() => resolveFeatureSelection('twilio-sms,vonage-sms'), (error: unknown) => {
    assert.equal(codeOf(error), 'PROVIDER_GROUP_CONFLICT')
    return true
  })
})

test("'routing' throws FEATURE_DEPENDENCY_MISSING", () => {
  assert.throws(() => resolveFeatureSelection('routing'), (error: unknown) => {
    assert.equal(codeOf(error), 'FEATURE_DEPENDENCY_MISSING')
    return true
  })
})

test("'marketing' throws UNSUPPORTED_FEATURE", () => {
  assert.throws(() => resolveFeatureSelection('marketing'), (error: unknown) => {
    assert.equal(codeOf(error), 'UNSUPPORTED_FEATURE')
    return true
  })
})

test("'resnd' throws UNKNOWN_FEATURE and the message contains resend", () => {
  assert.throws(() => resolveFeatureSelection('resnd'), (error: unknown) => {
    assert.equal(codeOf(error), 'UNKNOWN_FEATURE')
    assert.match(String(error), /resend/)
    return true
  })
})

test("'all' excludes alternate providers and includes resend and twilio-sms", () => {
  const selected = resolveFeatureSelection('all')
  for (const excluded of ['smtp', 'ses', 'brevo', 'vonage-sms']) {
    assert.equal(selected.includes(excluded as (typeof selected)[number]), false)
  }
  assert.equal(selected.includes('resend'), true)
  assert.equal(selected.includes('twilio-sms'), true)
})

test("'inbox,resend' is legal", () => {
  assert.deepEqual(resolveFeatureSelection('inbox,resend'), ['in-app', 'resend'])
})

test('missing selection throws FEATURES_NOT_CONFIGURED', () => {
  assert.throws(() => resolveFeatureSelection(), (error: unknown) => {
    assert.equal(codeOf(error), 'FEATURES_NOT_CONFIGURED')
    return true
  })
})

test('unknown feature lists valid features and presets', () => {
  assert.throws(() => resolveFeatureSelection('not-a-feature'), (error: unknown) => {
    assert.equal(codeOf(error), 'UNKNOWN_FEATURE')
    assert.match(String(error), /Valid features:/)
    assert.match(String(error), /Valid presets:/)
    return true
  })
})

test('presets expand to the decided feature lists', () => {
  assert.deepEqual(resolveFeatureSelection('transactional-email'), [
    'in-app',
    'resend',
    'templates',
    'preferences',
  ])
  assert.deepEqual(resolveFeatureSelection('product'), [
    'in-app',
    'resend',
    'web-push',
    'templates',
    'preferences',
    'routing',
  ])
  assert.deepEqual([...FEATURE_PRESETS.workspace], [
    'in-app',
    'resend',
    'templates',
    'preferences',
    'web-push',
    'routing',
    'audiences',
  ])
  assert.equal(FEATURE_IDS.every((id) => FEATURES[id]?.id === id), true)
  assert.deepEqual(resolveFeatureSelection('interactive'), [
    'in-app',
    'resend',
    'web-push',
    'templates',
    'preferences',
    'routing',
    'audiences',
    'actions',
    'replies',
  ])
})

test('every feature definition has the registry fields', () => {
  const keys = [
    'id',
    'summary',
    'requires',
    'tables',
    'routes',
    'env',
    'tasks',
    'liveState',
    'docs',
    'inbound',
    'providerGroup',
    'endpointScope',
  ]
  for (const id of FEATURE_IDS) {
    const feature = FEATURES[id]
    for (const key of keys) assert.equal(key in feature, true)
  }
  assert.equal(FEATURES.resend.env.includes('NOTIVORA_REPLY_DOMAIN'), true)
  assert.equal(FEATURES.resend.env.includes('NOTIVORA_RESEND_WEBHOOK_SECRET'), true)
  assert.equal(FEATURES.resend.routes.includes('POST /notivora/webhooks/resend'), true)
  assert.equal(FEATURES.ses.env.includes('NOTIVORA_REPLY_DOMAIN'), true)
  assert.equal(FEATURES.routing.requires.any.includes('in-app'), true)
})
