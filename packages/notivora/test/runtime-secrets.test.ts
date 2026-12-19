import assert from 'node:assert/strict'
import test from 'node:test'
import { createNotivoraHandler } from '../dist/http/index.js'
import { createNotivora, resolveProviderCredentials } from '../dist/server/index.js'
import { openDriver, sqliteMemoryUrl } from '../dist/storage/driver.js'
import { countProviderSecrets } from '../dist/runtime/secret-store.js'

const PLANTED = 're_test_planted_secret_do_not_leak'
const CONFIG_SECRET = 'notivora-config-secret-for-tests'

let memorySeq = 0

function sqliteUrl(): string {
  memorySeq += 1
  return sqliteMemoryUrl(`secrets-${memorySeq}-${Date.now()}`)
}

async function ready(features = 'resend') {
  const databaseUrl = sqliteUrl()
  const notivora = createNotivora({ databaseUrl, features })
  await notivora.migrate()
  return { databaseUrl, notivora }
}

function withEnv(values: Record<string, string | undefined>, run: () => Promise<void>): Promise<void> {
  const previous: Record<string, string | undefined> = {}
  for (const [key, value] of Object.entries(values)) {
    previous[key] = process.env[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  return run().finally(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
}

test('setSecret then config.get returns configured true and never the planted key', async () => {
  await withEnv({ NOTIVORA_CONFIG_SECRET: CONFIG_SECRET }, async () => {
    const { databaseUrl, notivora } = await ready('resend')
    await notivora.config.setSecret({
      provider: 'resend',
      values: {
        NOTIVORA_RESEND_API_KEY: PLANTED,
        NOTIVORA_EMAIL_FROM: 'noreply@example.com',
      },
      actorSubjectId: 'admin-1',
    })
    const result = await notivora.config.get()
    const text = JSON.stringify(result)
    assert.equal(result.providers.some((provider) => provider.id === 'resend' && provider.configured), true)
    assert.equal(text.includes(PLANTED), false)
    assert.equal(text.includes('ciphertext'), false)
    assert.equal(text.includes(PLANTED.slice(0, 8)), false)
    const driver = await openDriver(databaseUrl)
    try {
      const row = await driver.get<{ ciphertext: string }>(
        'SELECT ciphertext FROM notivora_provider_secrets WHERE provider = ?',
        ['resend'],
      )
      assert.ok(row)
      assert.equal(row.ciphertext.includes(PLANTED), false)
      assert.equal(row.ciphertext.startsWith('v1.'), true)
    } finally {
      await driver.close()
    }
  })
})

test('workspace secret wins, then install, then environment', async () => {
  await withEnv(
    {
      NOTIVORA_CONFIG_SECRET: CONFIG_SECRET,
      NOTIVORA_RESEND_API_KEY: 'env-resend-key',
      NOTIVORA_EMAIL_FROM: 'env@example.com',
    },
    async () => {
      const { databaseUrl, notivora } = await ready('resend')
      await notivora.config.setSecret({
        provider: 'resend',
        values: {
          NOTIVORA_RESEND_API_KEY: 'install-resend-key',
          NOTIVORA_EMAIL_FROM: 'install@example.com',
        },
        actorSubjectId: 'admin-1',
      })
      await notivora.config.setSecret({
        tenantId: 'acme',
        provider: 'resend',
        values: {
          NOTIVORA_RESEND_API_KEY: 'workspace-resend-key',
          NOTIVORA_EMAIL_FROM: 'workspace@example.com',
        },
        actorSubjectId: 'admin-1',
      })

      const workspace = await resolveProviderCredentials({
        databaseUrl,
        installFeatures: ['resend'],
        tenantId: 'acme',
        provider: 'resend',
      })
      assert.equal(workspace.NOTIVORA_RESEND_API_KEY, 'workspace-resend-key')

      await notivora.config.clearSecret({ tenantId: 'acme', provider: 'resend', actorSubjectId: 'admin-1' })
      const install = await resolveProviderCredentials({
        databaseUrl,
        installFeatures: ['resend'],
        tenantId: 'acme',
        provider: 'resend',
      })
      assert.equal(install.NOTIVORA_RESEND_API_KEY, 'install-resend-key')

      await notivora.config.clearSecret({ provider: 'resend', actorSubjectId: 'admin-1' })
      const env = await resolveProviderCredentials({
        databaseUrl,
        installFeatures: ['resend'],
        tenantId: 'acme',
        provider: 'resend',
      })
      assert.equal(env.NOTIVORA_RESEND_API_KEY, 'env-resend-key')
      const afterClear = await notivora.config.get({ tenantId: 'acme' })
      assert.equal(afterClear.providers.some((provider) => provider.id === 'resend' && provider.configured), true)
    },
  )
})

test('missing NOTIVORA_CONFIG_SECRET stores no row', async () => {
  await withEnv({ NOTIVORA_CONFIG_SECRET: undefined }, async () => {
    const { databaseUrl, notivora } = await ready('resend')
    await assert.rejects(
      () =>
        notivora.config.setSecret({
          provider: 'resend',
          values: {
            NOTIVORA_RESEND_API_KEY: PLANTED,
            NOTIVORA_EMAIL_FROM: 'noreply@example.com',
          },
          actorSubjectId: 'admin-1',
        }),
      (error: unknown) => error instanceof Error && 'code' in error && error.code === 'CONFIG_SECRET_MISSING',
    )
    const driver = await openDriver(databaseUrl)
    try {
      assert.equal(await countProviderSecrets(driver), 0)
    } finally {
      await driver.close()
    }
  })
})

test('member receives 403 and a tenant admin cannot write another tenant secret', async () => {
  await withEnv({ NOTIVORA_CONFIG_SECRET: CONFIG_SECRET }, async () => {
    const { notivora } = await ready('resend')
    const handler = createNotivoraHandler({
      notivora,
      authenticate: async (request) => {
        const role = request.headers.get('x-role')
        if (role === 'none') return null
        if (role === 'member') return { subjectId: 'm1', tenantId: 'acme', role: 'member' }
        if (role === 'tenant') return { subjectId: 'a1', tenantId: 'acme', configureScope: 'tenant' }
        return { subjectId: 'root', configureScope: 'install' }
      },
    })

    const missing = await handler(
      new Request('http://notivora.local/notivora/config/secrets/resend', {
        method: 'PUT',
        headers: { 'x-role': 'none', 'content-type': 'application/json' },
        body: JSON.stringify({
          values: { NOTIVORA_RESEND_API_KEY: PLANTED, NOTIVORA_EMAIL_FROM: 'noreply@example.com' },
        }),
      }),
    )
    assert.equal(missing.status, 401)

    const member = await handler(
      new Request('http://notivora.local/notivora/config/secrets/resend', {
        method: 'PUT',
        headers: { 'x-role': 'member', 'content-type': 'application/json' },
        body: JSON.stringify({
          values: { NOTIVORA_RESEND_API_KEY: PLANTED, NOTIVORA_EMAIL_FROM: 'noreply@example.com' },
        }),
      }),
    )
    assert.equal(member.status, 403)
    assert.equal(((await member.json()) as { code: string }).code, 'FORBIDDEN')

    const other = await handler(
      new Request('http://notivora.local/notivora/config/tenants/globex/secrets/resend', {
        method: 'PUT',
        headers: { 'x-role': 'tenant', 'content-type': 'application/json' },
        body: JSON.stringify({
          values: { NOTIVORA_RESEND_API_KEY: PLANTED, NOTIVORA_EMAIL_FROM: 'noreply@example.com' },
        }),
      }),
    )
    assert.equal(other.status, 403)

    const result = await notivora.config.get({ tenantId: 'globex' })
    assert.equal(JSON.stringify(result).includes(PLANTED), false)
    assert.equal(result.providers.find((provider) => provider.id === 'resend')?.configured, false)
  })
})

test('doctor JSON does not contain the planted key', async () => {
  await withEnv({ NOTIVORA_CONFIG_SECRET: CONFIG_SECRET }, async () => {
    const { notivora } = await ready('resend')
    await notivora.config.setSecret({
      provider: 'resend',
      values: {
        NOTIVORA_RESEND_API_KEY: PLANTED,
        NOTIVORA_EMAIL_FROM: 'noreply@example.com',
      },
      actorSubjectId: 'admin-1',
    })
    const report = await notivora.doctor()
    const json = JSON.stringify(report)
    assert.equal(json.includes(PLANTED), false)
    assert.equal(json.includes('api_key'), false)
    assert.equal(report.providers.some((provider) => provider.id === 'resend' && provider.configured), true)
    assert.equal(report.ok, true)
  })
})

test('HTTP PUT and DELETE store and clear an install secret', async () => {
  await withEnv(
    {
      NOTIVORA_CONFIG_SECRET: CONFIG_SECRET,
      NOTIVORA_RESEND_API_KEY: undefined,
      NOTIVORA_EMAIL_FROM: undefined,
    },
    async () => {
    const { notivora } = await ready('resend')
    const handler = createNotivoraHandler({
      notivora,
      authenticate: async () => ({ subjectId: 'root', configureScope: 'install' }),
    })
    const put = await handler(
      new Request('http://notivora.local/notivora/config/secrets/resend', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          values: { NOTIVORA_RESEND_API_KEY: PLANTED, NOTIVORA_EMAIL_FROM: 'noreply@example.com' },
        }),
      }),
    )
    assert.equal(put.status, 200)
    const putBody = (await put.json()) as { providers: Array<{ id: string; configured: boolean }> }
    assert.equal(JSON.stringify(putBody).includes(PLANTED), false)
    assert.equal(putBody.providers.some((provider) => provider.id === 'resend' && provider.configured), true)

    const cleared = await handler(
      new Request('http://notivora.local/notivora/config/secrets/resend', { method: 'DELETE' }),
    )
    assert.equal(cleared.status, 200)
    const clearedBody = (await cleared.json()) as { providers: Array<{ id: string; configured: boolean }> }
    assert.equal(clearedBody.providers.find((provider) => provider.id === 'resend')?.configured, false)
  })
})

test('unknown secret keys are rejected and write nothing', async () => {
  await withEnv({ NOTIVORA_CONFIG_SECRET: CONFIG_SECRET }, async () => {
    const { databaseUrl, notivora } = await ready('resend')
    await assert.rejects(
      () =>
        notivora.config.setSecret({
          provider: 'resend',
          values: { NOTIVORA_SMTP_URL: 'smtp://example' },
          actorSubjectId: 'admin-1',
        }),
      (error: unknown) => error instanceof Error && 'code' in error && error.code === 'UNKNOWN_SECRET_KEY',
    )
    const driver = await openDriver(databaseUrl)
    try {
      assert.equal(await countProviderSecrets(driver), 0)
    } finally {
      await driver.close()
    }
  })
})
