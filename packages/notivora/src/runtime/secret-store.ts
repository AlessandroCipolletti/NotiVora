import { NotivoraError } from '../errors.js'
import { tableExists } from '../storage/migrate.js'
import type { SqlDriver } from '../storage/driver.js'
import type { ConfigScope } from './config-store.js'
import { decryptSecretRecord, encryptSecretRecord, readConfigSecret, secretAad } from './secrets-crypto.js'
import { isProviderId, secretKeysFor, type ProviderId } from './providers.js'

export interface ProviderSecretRow {
  scope: ConfigScope
  tenantId: string
  provider: ProviderId
  ciphertext: string
}

export function assertSecretValues(provider: string, values: unknown): asserts values is Record<string, string> {
  if (!isProviderId(provider)) {
    throw new NotivoraError('UNKNOWN_PROVIDER', `Unknown provider "${provider}".`)
  }
  if (values === null || typeof values !== 'object' || Array.isArray(values)) {
    throw new NotivoraError('INVALID_INPUT', 'values must be an object of registry env keys.')
  }
  const allowed = new Set(secretKeysFor(provider))
  const entries = Object.entries(values as Record<string, unknown>)
  if (entries.length === 0) {
    throw new NotivoraError('INVALID_INPUT', 'values must include at least one registry env key.')
  }
  for (const [key, value] of entries) {
    if (!allowed.has(key)) {
      throw new NotivoraError('UNKNOWN_SECRET_KEY', `Unknown secret key "${key}" for provider "${provider}".`)
    }
    if (typeof value !== 'string' || value.trim() === '') {
      throw new NotivoraError('INVALID_INPUT', `Secret "${key}" must be a non-empty string.`)
    }
  }
}

export async function readProviderSecret(
  driver: SqlDriver,
  scope: ConfigScope,
  tenantId: string,
  provider: ProviderId,
): Promise<Record<string, string> | null> {
  if (!(await tableExists(driver, 'notivora_provider_secrets'))) return null
  const row = await driver.get<{ ciphertext: string }>(
    'SELECT ciphertext FROM notivora_provider_secrets WHERE scope = ? AND tenant_id = ? AND provider = ?',
    [scope, tenantId, provider],
  )
  if (!row) return null
  const secret = readConfigSecret()
  if (!secret) {
    throw new NotivoraError(
      'CONFIG_SECRET_MISSING',
      'NOTIVORA_CONFIG_SECRET is required to read a stored provider secret.',
    )
  }
  return decryptSecretRecord(row.ciphertext, secret, secretAad(scope, tenantId, provider))
}

export async function writeProviderSecret(
  driver: SqlDriver,
  scope: ConfigScope,
  tenantId: string,
  provider: ProviderId,
  values: Record<string, string>,
  configSecret: string,
): Promise<void> {
  const ciphertext = encryptSecretRecord(values, configSecret, secretAad(scope, tenantId, provider))
  const updatedAt = new Date().toISOString()
  const existing = await driver.get<{ provider: string }>(
    'SELECT provider FROM notivora_provider_secrets WHERE scope = ? AND tenant_id = ? AND provider = ?',
    [scope, tenantId, provider],
  )
  if (existing) {
    await driver.run(
      'UPDATE notivora_provider_secrets SET ciphertext = ?, updated_at = ? WHERE scope = ? AND tenant_id = ? AND provider = ?',
      [ciphertext, updatedAt, scope, tenantId, provider],
    )
    return
  }
  await driver.run(
    'INSERT INTO notivora_provider_secrets (scope, tenant_id, provider, ciphertext, updated_at) VALUES (?, ?, ?, ?, ?)',
    [scope, tenantId, provider, ciphertext, updatedAt],
  )
}

export async function deleteProviderSecret(
  driver: SqlDriver,
  scope: ConfigScope,
  tenantId: string,
  provider: ProviderId,
): Promise<void> {
  if (!(await tableExists(driver, 'notivora_provider_secrets'))) return
  await driver.run('DELETE FROM notivora_provider_secrets WHERE scope = ? AND tenant_id = ? AND provider = ?', [
    scope,
    tenantId,
    provider,
  ])
}

export async function countProviderSecrets(
  driver: SqlDriver,
  scope?: ConfigScope,
  tenantId?: string,
  provider?: ProviderId,
): Promise<number> {
  if (!(await tableExists(driver, 'notivora_provider_secrets'))) return 0
  if (scope && tenantId !== undefined && provider) {
    const row = await driver.get<{ count: number }>(
      'SELECT COUNT(*) AS count FROM notivora_provider_secrets WHERE scope = ? AND tenant_id = ? AND provider = ?',
      [scope, tenantId, provider],
    )
    return Number(row?.count ?? 0)
  }
  const row = await driver.get<{ count: number }>('SELECT COUNT(*) AS count FROM notivora_provider_secrets')
  return Number(row?.count ?? 0)
}
