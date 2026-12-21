import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { FEATURE_IDS } from '../dist/features/ids.js'
import { REQUIRED_PATHS, providerLiveMap, scenarios } from '../test-providers-dist/catalog.js'
import { writeReport } from '../test-providers-dist/report.js'
import { parseFlags, runSuite } from '../test-providers-dist/run.js'
import { assertAllowlistedDestination, invalidSecretReason, redact } from '../test-providers-dist/safety.js'

const FEATURES = new Set<string>(FEATURE_IDS)

test('provider live catalog lists every required path once', () => {
  const ids = scenarios.map((scenario) => scenario.id)
  assert.equal(new Set(ids).size, ids.length)
  assert.deepEqual([...ids].sort(), [...REQUIRED_PATHS].sort())
  for (const scenario of scenarios) {
    const hasSkip = typeof scenario.skipReason === 'string' && scenario.skipReason.trim() !== ''
    const hasRun = typeof scenario.run === 'function'
    assert.equal(hasSkip || hasRun, true, `${scenario.id} has neither a scenario nor a skip reason`)
    assert.equal(typeof scenario.provider, 'string')
    assert.equal(Array.isArray(scenario.features), true)
    assert.equal(scenario.tier === 'api' || scenario.tier === 'webhook', true)
    assert.equal(Array.isArray(scenario.requires), true)
    for (const feature of scenario.features) {
      assert.equal(FEATURES.has(feature), true, `${scenario.id} names unknown feature ${feature}`)
    }
  }
})

test('providerLive map is generated from the catalog and stays skipped', () => {
  const expected = providerLiveMap()
  const docs = JSON.parse(readFileSync(new URL('../../../docs/agents/capabilities.json', import.meta.url), 'utf8')) as {
    providerLiveSuite: string
    providerLive: Record<string, string>
    features: Record<string, { tested: boolean }>
  }
  const pkg = JSON.parse(readFileSync(new URL('../capabilities.json', import.meta.url), 'utf8')) as {
    providerLiveSuite: string
    providerLive: Record<string, string>
  }
  assert.equal(docs.providerLiveSuite, 'present')
  assert.equal(pkg.providerLiveSuite, 'present')
  assert.deepEqual(docs.providerLive, expected)
  assert.deepEqual(pkg.providerLive, expected)
  assert.equal(Object.values(expected).every((value) => value.startsWith('skipped: ')), true)
  assert.equal(docs.features.resend?.tested, true)
})

test('provider live catalog stays skipped and does not call a provider', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    throw new Error('catalog test must not open a network socket')
  }) as typeof fetch
  try {
    for (const scenario of scenarios) {
      assert.equal(typeof scenario.skipReason, 'string')
      assert.notEqual(scenario.skipReason?.trim(), '')
      await assert.rejects(() => scenario.run(), /live scenario run is not available in this step/)
    }
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('provider live suite skips every path with no secrets and writes a redacted report', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'notivora-provider-live-'))
  const report = join(dir, 'report.json')
  const lines: string[] = []
  const originalLog = console.log
  console.log = (message?: unknown) => {
    lines.push(String(message ?? ''))
  }
  try {
    const code = await runSuite({ providers: [], scenarios: [], report }, {})
    assert.equal(code, 0)
    assert.equal(lines.length, REQUIRED_PATHS.length)
    assert.equal(lines.every((line) => line.startsWith('skipped: ')), true)
    const json = JSON.parse(readFileSync(report, 'utf8')) as {
      entries: Array<{ id: string; status: string; durationMs: number; requestIds: string[] }>
    }
    assert.equal(json.entries.length, REQUIRED_PATHS.length)
    assert.equal(json.entries.every((entry) => entry.status === 'skipped'), true)
    assert.equal(json.entries.every((entry) => Array.isArray(entry.requestIds)), true)
    const markdown = readFileSync(join(dir, 'report.md'), 'utf8')
    assert.match(markdown, /duration|ms\)/)
    assert.equal(markdown.includes('re_'), false)
  } finally {
    console.log = originalLog
    rmSync(dir, { recursive: true, force: true })
  }
})

test('provider live suite skips one provider and refuses a present invalid secret', async () => {
  const lines: string[] = []
  const originalLog = console.log
  console.log = (message?: unknown) => {
    lines.push(String(message ?? ''))
  }
  try {
    const code = await runSuite({ providers: ['resend'], scenarios: [] }, {})
    assert.equal(code, 0)
    assert.deepEqual(
      lines.map((line) => line.split(' — ')[0]),
      [
        'skipped: resend-send-delivered',
        'skipped: resend-send-bounced',
        'skipped: resend-send-complained',
        'skipped: resend-inbound-signed',
      ],
    )
  } finally {
    console.log = originalLog
  }

  await assert.rejects(
    () =>
      runSuite(
        { providers: ['resend'], scenarios: [] },
        { NOTIVORA_RESEND_API_KEY: 'live_not_a_resend_key', NOTIVORA_EMAIL_FROM: 'suite@example.com' },
      ),
    /NOTIVORA_RESEND_API_KEY is present but invalid/,
  )
})

test('provider live safety helpers refuse bad destinations and redact secrets', () => {
  assert.throws(() => assertAllowlistedDestination('user@example.com', ['delivered+*@resend.dev']))
  assertAllowlistedDestination('delivered+abc@resend.dev', ['delivered+*@resend.dev'])
  assert.equal(invalidSecretReason({ NOTIVORA_PROVIDER_LIVE_SLACK_WEBHOOK_URL: 'https://example.com' }), 'NOTIVORA_PROVIDER_LIVE_SLACK_WEBHOOK_URL is present but invalid')
  assert.equal(redact('key re_secret_value', ['re_secret_value']), 'key [redacted]')
  assert.throws(() => parseFlags(['--provider']), /--provider needs a value/)
  const dir = mkdtempSync(join(tmpdir(), 'notivora-provider-report-'))
  try {
    writeReport(
      join(dir, 'out.json'),
      [{ id: 'resend-send-delivered', provider: 'resend', status: 'skipped', reason: 're_secret_value', durationMs: 1, requestIds: [] }],
      ['re_secret_value'],
    )
    const json = readFileSync(join(dir, 'out.json'), 'utf8')
    assert.equal(json.includes('re_secret_value'), false)
    assert.match(json, /\[redacted\]/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
