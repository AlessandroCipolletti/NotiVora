import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, existsSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createNotivora } from '../dist/server/index.js'

const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '../bin/notivora.js')

function run(args: string[], env: NodeJS.ProcessEnv = {}, cwd?: string) {
  const merged = { ...process.env, ...env }
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete merged[key]
  }
  return spawnSync(process.execPath, [cli, ...args], {
    encoding: 'utf8',
    cwd,
    env: merged,
  })
}

test('init with no preset and no features throws FEATURES_NOT_CONFIGURED', () => {
  const result = run(['init', '--dry-run', '--json'])
  assert.equal(result.status, 1)
  assert.match(result.stdout + result.stderr, /FEATURES_NOT_CONFIGURED/)
  assert.match(result.stdout + result.stderr, /inbox/)
})

test('inspect on authvora package.json suggests transactional-email and writes nothing', () => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'notivora-inspect-'))
  writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ dependencies: { authvora: '1.0.0' } }))
  const result = run(['inspect', '--json', '--cwd', cwd])
  assert.equal(result.status, 0)
  const report = JSON.parse(result.stdout) as {
    preset: string
    why: string
    bridges: string[]
    next: string[]
    warning: string | null
  }
  assert.equal(report.preset, 'transactional-email')
  assert.equal(typeof report.why, 'string')
  assert.equal(report.bridges.includes('createAuthvoraSendMail'), true)
  assert.equal(report.bridges.includes('bindAuthvoraMemberRemoved'), true)
  assert.equal(report.next.includes('notivora init --preset transactional-email --dry-run'), true)
  assert.equal(report.next.includes('notivora migrate'), true)
  assert.equal(report.warning, null)
  assert.equal(existsSync(path.join(cwd, 'notivora.host.ts')), false)
})

test('inspect on an empty package.json returns inbox', () => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'notivora-inspect-empty-'))
  writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ name: 'host' }))
  const result = run(['inspect', '--json', '--cwd', cwd])
  assert.equal(result.status, 0)
  const report = JSON.parse(result.stdout) as { preset: string; warning: string | null; next: string[] }
  assert.equal(report.preset, 'inbox')
  assert.equal(typeof report.warning, 'string')
  assert.notEqual(report.preset, 'all')
  assert.equal(report.next.includes('notivora doctor --json'), true)
})

test('inspect on payvora suggests workspace and filevora adds actorNotice', () => {
  const payvoraDir = mkdtempSync(path.join(tmpdir(), 'notivora-inspect-payvora-'))
  writeFileSync(path.join(payvoraDir, 'package.json'), JSON.stringify({ dependencies: { payvora: '1.0.0' } }))
  const payvora = JSON.parse(run(['inspect', '--json', '--cwd', payvoraDir]).stdout) as {
    preset: string
    bridges: string[]
  }
  assert.equal(payvora.preset, 'workspace')
  assert.equal(payvora.bridges.includes('payvoraOwnerNotice'), true)

  const filevoraDir = mkdtempSync(path.join(tmpdir(), 'notivora-inspect-filevora-'))
  writeFileSync(path.join(filevoraDir, 'package.json'), JSON.stringify({ dependencies: { filevora: '1.0.0' } }))
  const filevora = JSON.parse(run(['inspect', '--json', '--cwd', filevoraDir]).stdout) as {
    preset: string
    bridges: string[]
  }
  assert.equal(filevora.preset, 'inbox')
  assert.equal(filevora.bridges.includes('actorNotice'), true)

  const genvoraDir = mkdtempSync(path.join(tmpdir(), 'notivora-inspect-genvora-'))
  writeFileSync(path.join(genvoraDir, 'package.json'), JSON.stringify({ dependencies: { genvora: '1.0.0' } }))
  const genvora = JSON.parse(run(['inspect', '--json', '--cwd', genvoraDir]).stdout) as {
    preset: string
    bridges: string[]
  }
  assert.equal(genvora.preset, 'inbox')
  assert.equal(genvora.bridges.includes('actorNotice'), true)
})

test('doctor JSON has ok true and does not leak a URL or api_key', async () => {
  const client = createNotivora({ databaseUrl: 'sqlite::memory:', features: 'inbox' })
  const report = await client.doctor()
  const json = JSON.stringify(report)
  assert.equal(report.ok, true)
  assert.equal(json.includes('postgres://'), false)
  assert.equal(json.includes('api_key'), false)
  assert.equal(json.includes('sqlite::memory:'), false)
  assert.equal(report.databaseConfigured, true)
  assert.equal(Array.isArray(report.next), true)
})

test('doctor CLI JSON does not print the database URL', () => {
  const result = run(['doctor', '--json'], {
    NOTIVORA_DATABASE_URL: 'sqlite::memory:',
    NOTIVORA_FEATURES: 'inbox',
  })
  assert.equal(result.status, 0)
  assert.equal(result.stdout.includes('sqlite::memory:'), false)
  assert.equal(result.stdout.includes('api_key'), false)
  const report = JSON.parse(result.stdout) as { ok: boolean; databaseConfigured: boolean; next: string[] }
  assert.equal(report.ok, true)
  assert.equal(report.databaseConfigured, true)
  assert.equal(Array.isArray(report.next), true)
})

test('doctor CLI JSON is not ok when the database URL is missing', () => {
  const result = run(['doctor', '--json'], {
    NOTIVORA_DATABASE_URL: undefined,
    NOTIVORA_FEATURES: 'inbox',
  })
  assert.equal(result.status, 1)
  const report = JSON.parse(result.stdout) as { ok: boolean; databaseConfigured: boolean; next: string[] }
  assert.equal(report.ok, false)
  assert.equal(report.databaseConfigured, false)
  assert.equal(result.stdout.includes('sqlite:'), false)
})

test('features enable resend --plan lists suppressions and writes nothing', () => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'notivora-enable-'))
  const result = run(['features', 'enable', 'resend', '--plan', '--json'], { NOTIVORA_FEATURES: 'inbox' }, cwd)
  assert.equal(result.status, 0)
  assert.match(result.stdout, /notivora_suppressions/)
  assert.equal(existsSync(path.join(cwd, 'notivora.host.ts')), false)
  assert.deepEqual(readdirSync(cwd), [])
})

test('features list --json marks only telegram selected', () => {
  const result = run(['features', 'list', '--json'], { NOTIVORA_FEATURES: 'telegram' })
  assert.equal(result.status, 0)
  const report = JSON.parse(result.stdout) as {
    features: Array<Record<string, unknown> & { id: string; selected: boolean; runtimeConfigurable: boolean }>
    presets: Array<{ id: string; features: string[]; tables: number; routes: number }>
    core: { tables: string[]; routes: string[] }
  }
  const inboxPreset = report.presets.find((preset) => preset.id === 'inbox')
  assert.ok(inboxPreset)
  assert.deepEqual(inboxPreset.features, ['in-app'])
  assert.equal(typeof inboxPreset.tables, 'number')
  assert.equal(typeof inboxPreset.routes, 'number')
  assert.equal(report.presets.some((preset) => preset.id === 'all'), true)
  const selected = report.features.filter((feature) => feature.selected).map((feature) => feature.id)
  assert.deepEqual(selected, ['telegram'])
  assert.equal(report.core.routes.includes('GET /notivora/health'), true)
  const telegram = report.features.find((feature) => feature.id === 'telegram')
  assert.ok(telegram)
  for (const key of [
    'summary',
    'requires',
    'tables',
    'routes',
    'env',
    'inbound',
    'providerGroup',
    'docs',
    'selected',
    'runtimeConfigurable',
    'configRoutes',
    'secretKeys',
  ]) {
    assert.equal(key in telegram, true)
  }
  assert.deepEqual(telegram.secretKeys, [
    'NOTIVORA_TELEGRAM_BOT_TOKEN',
    'NOTIVORA_TELEGRAM_WEBHOOK_SECRET',
    'NOTIVORA_TELEGRAM_BOT_USERNAME',
  ])
  assert.equal(telegram.runtimeConfigurable, true)
})

test('createNotivora throws FEATURES_NOT_CONFIGURED when features are missing', () => {
  const previous = process.env.NOTIVORA_FEATURES
  delete process.env.NOTIVORA_FEATURES
  try {
    assert.throws(() => createNotivora({ databaseUrl: 'sqlite::memory:' }), /FEATURES_NOT_CONFIGURED|not configured/)
  } finally {
    if (previous !== undefined) process.env.NOTIVORA_FEATURES = previous
  }
})

test('createNotivora reads NOTIVORA_FEATURES when features are omitted', () => {
  const previous = process.env.NOTIVORA_FEATURES
  process.env.NOTIVORA_FEATURES = 'inbox'
  try {
    const client = createNotivora({ databaseUrl: 'sqlite::memory:' })
    assert.deepEqual(client.features, ['in-app'])
  } finally {
    if (previous === undefined) delete process.env.NOTIVORA_FEATURES
    else process.env.NOTIVORA_FEATURES = previous
  }
})

test('createNotivora does not open the database until doctor runs', () => {
  const client = createNotivora({ databaseUrl: 'not-a-database', features: 'inbox' })
  assert.equal(Array.isArray(client.features), true)
})

test('inbox is hidden when in-app is not selected and runtimeConfig is false', async () => {
  const client = createNotivora({
    databaseUrl: 'sqlite::memory:',
    features: 'telegram',
    runtimeConfig: false,
  }) as unknown as Record<string, unknown>
  assert.throws(() => client.inbox, (error: unknown) => {
    assert.equal(error instanceof Error && 'code' in error && error.code === 'FEATURE_NOT_ENABLED', true)
    assert.match(String(error), /in-app/)
    return true
  })
})

test('calling a method whose feature is not selected throws FEATURE_NOT_ENABLED', async () => {
  const { METHOD_OWNERS } = await import('../dist/features/owners.js')
  const owners = METHOD_OWNERS as Record<string, string>
  owners.listInbox = 'in-app'
  try {
    const client = createNotivora({
      databaseUrl: 'sqlite::memory:',
      features: 'telegram',
      runtimeConfig: false,
    }) as unknown as Record<string, unknown>
    assert.throws(() => client.listInbox, (error: unknown) => {
      assert.equal(error instanceof Error && 'code' in error && error.code === 'FEATURE_NOT_ENABLED', true)
      assert.match(String(error), /in-app/)
      return true
    })
  } finally {
    delete owners.listInbox
  }
})

test('doctor JSON is not ok when the database URL is missing', async () => {
  const previous = process.env.NOTIVORA_DATABASE_URL
  delete process.env.NOTIVORA_DATABASE_URL
  try {
    const client = createNotivora({ databaseUrl: '', features: 'inbox' })
    const report = await client.doctor()
    assert.equal(report.ok, false)
    assert.equal(report.database, 'down')
    assert.equal(report.databaseConfigured, false)
  } finally {
    if (previous !== undefined) process.env.NOTIVORA_DATABASE_URL = previous
  }
})

test('init apply refuses overwrite unless --force', () => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'notivora-init-'))
  writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ name: 'host' }))
  const first = run(['init', '--preset', 'inbox', '--apply'], {}, cwd)
  assert.equal(first.status, 0)
  const second = run(['init', '--preset', 'inbox', '--apply'], {}, cwd)
  assert.equal(second.status, 1)
  const forced = run(['init', '--preset', 'inbox', '--apply', '--force'], {}, cwd)
  assert.equal(forced.status, 0)
  assert.match(readFileSync(path.join(cwd, 'notivora.host.ts'), 'utf8'), /createNotivora/)
})

test('init apply does not overwrite an existing .env', () => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'notivora-init-env-'))
  writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ name: 'host' }))
  writeFileSync(path.join(cwd, '.env'), 'NOTIVORA_DATABASE_URL=sqlite:keep-me\n')
  const result = run(['init', '--preset', 'inbox', '--apply'], {}, cwd)
  assert.equal(result.status, 0)
  assert.equal(readFileSync(path.join(cwd, '.env'), 'utf8'), 'NOTIVORA_DATABASE_URL=sqlite:keep-me\n')
  assert.equal(existsSync(path.join(cwd, '.env.example')), true)
})

test('init dry-run for authvora transactional-email assigns the sendMail bridge', () => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'notivora-init-authvora-'))
  writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ dependencies: { authvora: '1.0.0' } }))
  const result = run(['init', '--preset', 'transactional-email', '--dry-run'], {}, cwd)
  assert.equal(result.status, 0)
  assert.match(result.stdout, /NOTIVORA_DATABASE_URL=/)
  assert.match(result.stdout, /sendMail = createAuthvoraSendMail/)
  assert.equal(result.stdout.includes("from 'authvora"), false)
  assert.equal(existsSync(path.join(cwd, 'notivora.host.ts')), false)
})

test('init --features dry-run prints the selected env keys', () => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'notivora-init-features-'))
  writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ name: 'host' }))
  const result = run(['init', '--features', 'inbox,resend', '--dry-run'], {}, cwd)
  assert.equal(result.status, 0)
  assert.match(result.stdout, /NOTIVORA_DATABASE_URL=/)
  assert.match(result.stdout, /NOTIVORA_RESEND_API_KEY=/)
  assert.equal(result.stdout.includes('NOTIVORA_SMTP_URL='), false)
  assert.equal(existsSync(path.join(cwd, 'notivora.host.ts')), false)
})

test('manifest --json prints capabilities.json', () => {
  const result = run(['manifest', '--json'])
  assert.equal(result.status, 0)
  const manifest = JSON.parse(result.stdout) as {
    name: string
    hostedControlPlane: string
    providerLiveSuite: string
    providerLive: Record<string, string>
  }
  assert.equal(manifest.name, 'notivora')
  assert.equal(manifest.hostedControlPlane, 'unsupported')
  assert.equal(manifest.providerLiveSuite, 'present')
  assert.equal(Object.values(manifest.providerLive).every((value) => value.startsWith('skipped: ')), true)
})

test('features enable resend --apply migrates new tables and prints the env line', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'notivora-enable-apply-'))
  const databaseUrl = `sqlite:${path.join(dir, 'enable.db')}`
  const migrated = run(['migrate'], { NOTIVORA_DATABASE_URL: databaseUrl, NOTIVORA_FEATURES: 'inbox' })
  assert.equal(migrated.status, 0)
  const result = run(['features', 'enable', 'resend', '--apply', '--json'], {
    NOTIVORA_DATABASE_URL: databaseUrl,
    NOTIVORA_FEATURES: 'inbox',
  })
  assert.equal(result.status, 0)
  const report = JSON.parse(result.stdout) as {
    applied: boolean
    envLine: string
    dropsTables: boolean
    features: string[]
    tables: string[]
  }
  assert.equal(report.applied, true)
  assert.equal(report.dropsTables, false)
  assert.equal(report.envLine, 'NOTIVORA_FEATURES=in-app,resend')
  assert.equal(report.features.includes('resend'), true)
  assert.equal(report.tables.includes('notivora_suppressions'), true)
})

test('features disable --plan says tables are not dropped', () => {
  const result = run(['features', 'disable', 'in-app', '--plan', '--json'])
  assert.equal(result.status, 0)
  const report = JSON.parse(result.stdout) as { dropsTables: boolean; note: string; liveState: string }
  assert.equal(report.dropsTables, false)
  assert.match(report.note, /does not drop tables/)
  assert.match(report.liveState, /Unread rows stay/)
})
