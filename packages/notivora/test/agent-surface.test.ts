import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { FEATURE_IDS, FEATURE_PRESETS } from '../dist/features/registry.js'
import { featureListReport } from '../dist/features/list.js'
import {
  callMcpTool,
  MCP_TOOL_DESCRIPTIONS,
  MCP_TOOL_NAMES,
} from '../dist/mcp/index.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '../bin/notivora.js')
const srcRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src')

type FeatureListJson = {
  features: Array<{
    id: string
    selected: boolean
    tables: string[]
    env: string[]
    secretKeys: string[]
    webhookPath: string | null
    tenantWebhookPath: string | null
    docs: string
  }>
  presets: Array<{ id: string; tables: number; routes: number }>
  core: { tables: string[]; env: string[] }
}

function featuresListJson(preset: string): FeatureListJson {
  const result = spawnSync(process.execPath, [cli, 'features', 'list', '--json'], {
    encoding: 'utf8',
    env: { ...process.env, NOTIVORA_FEATURES: preset },
  })
  assert.equal(result.status, 0, result.stderr)
  return JSON.parse(result.stdout) as FeatureListJson
}

function walkTs(dir: string, files: string[] = []): string[] {
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, name.name)
    if (name.isDirectory()) walkTs(full, files)
    else if (name.name.endsWith('.ts')) files.push(full)
  }
  return files
}

test('every preset page documents the registry tables and env keys from features list --json', () => {
  for (const preset of Object.keys(FEATURE_PRESETS)) {
    const page = readFileSync(path.join(root, 'docs/agents/presets', `${preset}.md`), 'utf8')
    const report = featuresListJson(preset)
    const selected = report.features.filter((feature) => feature.selected)
    const tables = [...new Set([...report.core.tables, ...selected.flatMap((feature) => feature.tables)])]
    const env = [...new Set([...report.core.env, ...selected.flatMap((feature) => feature.env)])].map((key) =>
      key === 'NOTIVORA_FEATURES' ? `NOTIVORA_FEATURES=${preset}` : key,
    )
    for (const table of tables) {
      assert.equal(page.includes(`\`${table}\``), true, `${preset} page is missing table ${table}`)
    }
    for (const key of env) {
      assert.equal(page.includes(`\`${key}\``), true, `${preset} page is missing env ${key}`)
    }
    assert.equal(report.presets.find((entry) => entry.id === preset)?.tables, tables.length)
  }
})

test('configure.md is the single catalog for env keys, secrets, and webhook paths', () => {
  const report = featuresListJson('inbox')
  const catalog = readFileSync(path.join(root, 'docs/agents/configure.md'), 'utf8')
  for (const feature of report.features) {
    assert.equal(catalog.includes(`| \`${feature.id}\` |`), true, `configure.md is missing ${feature.id}`)
    for (const key of feature.env) {
      assert.equal(catalog.includes(`\`${key}\``), true, `configure.md is missing env ${key}`)
    }
    for (const key of feature.secretKeys) {
      assert.equal(catalog.includes(`\`${key}\``), true, `configure.md is missing secret ${key}`)
    }
    if (feature.webhookPath) assert.equal(catalog.includes(feature.webhookPath), true)
    if (feature.tenantWebhookPath) assert.equal(catalog.includes(feature.tenantWebhookPath), true)
    if (feature.id === 'in-app') continue
    const docs = readFileSync(path.join(root, feature.docs), 'utf8')
    assert.equal(docs.includes('Do not add a second client for this provider.'), false, `${feature.id} still repeats Configure`)
    assert.equal(
      docs.includes('Env keys, secrets, and webhook paths are in [configure](configure.md)'),
      true,
      `${feature.id} must point to configure.md`,
    )
  }
  assert.equal(FEATURE_IDS.length, report.features.length)
})

test('llms-full.txt includes unique feature behavior, not only links', () => {
  const full = readFileSync(path.join(root, 'llms-full.txt'), 'utf8')
  assert.equal(full.includes('This file is the self-contained agent digest.'), true)
  assert.equal(full.split(/\r?\n/).length > 400, true)
  assert.equal(full.includes('WHATSAPP_TEMPLATE_REQUIRED'), true)
  assert.equal(full.includes('PROVIDER_GROUP_CONFLICT'), true)
  assert.equal(full.includes('Feature `smtp` sends email through a host mail server.'), true)
  assert.equal(full.includes('Do not add a second client for this provider.'), false)
})

test('errors.md lists every code the package throws', () => {
  const errors = readFileSync(path.join(root, 'docs/agents/errors.md'), 'utf8')
  const codes = new Set<string>()
  for (const file of walkTs(srcRoot)) {
    const text = readFileSync(file, 'utf8')
    for (const match of text.matchAll(/(?:NotivoraError|FeatureSelectionError|StorageError)\(\s*'([A-Z][A-Z0-9_]+)'/g)) {
      codes.add(match[1] ?? '')
    }
  }
  for (const code of codes) {
    assert.equal(errors.includes(code), true, `errors.md is missing ${code}`)
  }
})

test('mcp tools are diagnostic and omit a planted secret', async () => {
  assert.deepEqual([...MCP_TOOL_NAMES], ['manifest_lookup', 'doctor', 'feature_lookup'])
  assert.equal(MCP_TOOL_NAMES.includes('send' as never), false)
  for (const description of Object.values(MCP_TOOL_DESCRIPTIONS)) {
    assert.equal(/database url|api key|webhook secret/i.test(description), false)
  }
  const planted = 'planted-mcp-secret-value'
  const env = { ...process.env, NOTIVORA_RESEND_API_KEY: planted }
  const doctor = await callMcpTool(
    'doctor',
    {},
    {
      env,
      doctor: async () => ({ ok: true, leaked: planted, resendConfigured: true }),
    },
  )
  const manifest = await callMcpTool('manifest_lookup', {}, { env })
  assert.equal(JSON.stringify(manifest).includes('providerLive'), true)
  const features = await callMcpTool('feature_lookup', { featureId: 'resend' }, { env })
  for (const result of [doctor, manifest, features]) {
    const serialized = JSON.stringify(result)
    assert.equal(serialized.includes(planted), false)
  }
  assert.equal(JSON.stringify(doctor).includes('[redacted]'), true)

  const previous = {
    features: process.env.NOTIVORA_FEATURES,
    databaseUrl: process.env.NOTIVORA_DATABASE_URL,
    resend: process.env.NOTIVORA_RESEND_API_KEY,
  }
  process.env.NOTIVORA_FEATURES = 'inbox'
  process.env.NOTIVORA_DATABASE_URL = `postgres://notivora:${planted}@127.0.0.1:1/notivora`
  process.env.NOTIVORA_RESEND_API_KEY = planted
  try {
    const live = await callMcpTool('doctor', {}, { env: process.env })
    const serialized = JSON.stringify(live)
    assert.equal(serialized.includes(planted), false)
  } finally {
    if (previous.features === undefined) delete process.env.NOTIVORA_FEATURES
    else process.env.NOTIVORA_FEATURES = previous.features
    if (previous.databaseUrl === undefined) delete process.env.NOTIVORA_DATABASE_URL
    else process.env.NOTIVORA_DATABASE_URL = previous.databaseUrl
    if (previous.resend === undefined) delete process.env.NOTIVORA_RESEND_API_KEY
    else process.env.NOTIVORA_RESEND_API_KEY = previous.resend
  }
})

test('mcp without the optional peer exits MCP_PEER_MISSING', () => {
  const result = spawnSync(process.execPath, [cli, 'mcp'], {
    encoding: 'utf8',
    input: '',
    timeout: 8000,
  })
  assert.equal(result.status, 1)
  assert.match(`${result.stderr ?? ''}${result.stdout ?? ''}`, /MCP_PEER_MISSING/)
})

test('runtime-config.md names no secret value', () => {
  const doc = readFileSync(path.join(root, 'docs/agents/runtime-config.md'), 'utf8')
  assert.equal(/re_[A-Za-z0-9]{8,}|sk_live_|replace-with-host-secret/.test(doc), false)
  const report = featureListReport()
  assert.equal(Array.isArray(report.core.env), true)
})
