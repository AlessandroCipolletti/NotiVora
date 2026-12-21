import { createHmac, timingSafeEqual } from 'node:crypto'
import { isoNow, systemClock, type Clock } from './clock.js'
import { NotivoraError } from './errors.js'
import { withDriver, withDriverRead } from './runtime/config-store.js'
import { isSendChannel } from './send/channels.js'
import { SEND_CATEGORIES, type SendCategory, type SendChannel } from './send/types.js'
import type { SqlDriver } from './storage/driver.js'
import { tableExists } from './storage/migrate.js'

export const PREFERENCE_STATES = ['opted_in', 'opted_out'] as const
export type PreferenceState = (typeof PREFERENCE_STATES)[number]

export interface PreferenceRow {
  subjectId: string
  tenantId: string
  category: SendCategory
  channel: SendChannel
  state: PreferenceState
  updatedAt: string
}

export interface PreferencesApi {
  list(input: { subjectId: string; tenantId?: string }): Promise<{ items: PreferenceRow[] }>
  put(input: {
    subjectId: string
    tenantId?: string
    category: string
    channel: string
    state: string
    tenantScoped?: boolean
  }): Promise<PreferenceRow>
}

interface PreferenceSqlRow {
  subject_id: string
  tenant_id: string
  category: string
  channel: string
  state: string
  updated_at: string
}

const DEFAULT_TENANT = ''
const TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000

function toRow(row: PreferenceSqlRow): PreferenceRow {
  return {
    subjectId: row.subject_id,
    tenantId: row.tenant_id,
    category: row.category as SendCategory,
    channel: row.channel as SendChannel,
    state: row.state as PreferenceState,
    updatedAt: row.updated_at,
  }
}

function requireCategory(category: string): SendCategory {
  if (!(SEND_CATEGORIES as readonly string[]).includes(category)) {
    throw new NotivoraError('INVALID_INPUT', 'category must be security, transactional, or product.')
  }
  return category as SendCategory
}

function requireChannel(channel: string): SendChannel {
  if (!isSendChannel(channel)) {
    throw new NotivoraError('INVALID_INPUT', `Unknown channel "${channel}".`)
  }
  return channel
}

function requireState(state: string): PreferenceState {
  if (!(PREFERENCE_STATES as readonly string[]).includes(state)) {
    throw new NotivoraError('INVALID_INPUT', 'state must be opted_in or opted_out.')
  }
  return state as PreferenceState
}

function requireWritableCategory(category: string): SendCategory {
  const value = requireCategory(category)
  if (value === 'security') {
    throw new NotivoraError('PREFERENCE_LOCKED', 'Security notifications cannot be opted out.')
  }
  return value
}

async function requirePreferencesTable(driver: SqlDriver): Promise<void> {
  if (!(await tableExists(driver, 'notivora_preferences'))) {
    throw new NotivoraError('FEATURE_NOT_ENABLED', 'Feature "preferences" is not enabled.')
  }
}

async function writePreference(
  driver: SqlDriver,
  row: {
    subjectId: string
    tenantId: string
    category: SendCategory
    channel: SendChannel
    state: PreferenceState
    updatedAt: string
  },
): Promise<PreferenceRow> {
  const existing = await driver.get<PreferenceSqlRow>(
    `SELECT subject_id, tenant_id, category, channel, state, updated_at
     FROM notivora_preferences
     WHERE subject_id = ? AND tenant_id = ? AND category = ? AND channel = ?`,
    [row.subjectId, row.tenantId, row.category, row.channel],
  )
  if (existing) {
    await driver.run(
      `UPDATE notivora_preferences SET state = ?, updated_at = ?
       WHERE subject_id = ? AND tenant_id = ? AND category = ? AND channel = ?`,
      [row.state, row.updatedAt, row.subjectId, row.tenantId, row.category, row.channel],
    )
  } else {
    await driver.run(
      `INSERT INTO notivora_preferences (subject_id, tenant_id, category, channel, state, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [row.subjectId, row.tenantId, row.category, row.channel, row.state, row.updatedAt],
    )
  }
  return {
    subjectId: row.subjectId,
    tenantId: row.tenantId,
    category: row.category,
    channel: row.channel,
    state: row.state,
    updatedAt: row.updatedAt,
  }
}

export function createPreferences(options: { databaseUrl: string; clock?: Clock }): PreferencesApi {
  const clock = options.clock ?? systemClock
  return {
    async list(input) {
      return withDriverRead(options.databaseUrl, async (driver) => {
        await requirePreferencesTable(driver)
        const rows = input.tenantId
          ? await driver.all<PreferenceSqlRow>(
              `SELECT subject_id, tenant_id, category, channel, state, updated_at
               FROM notivora_preferences
               WHERE subject_id = ? AND (tenant_id = ? OR tenant_id = ?)
               ORDER BY tenant_id, category, channel`,
              [input.subjectId, DEFAULT_TENANT, input.tenantId],
            )
          : await driver.all<PreferenceSqlRow>(
              `SELECT subject_id, tenant_id, category, channel, state, updated_at
               FROM notivora_preferences
               WHERE subject_id = ? AND tenant_id = ?
               ORDER BY category, channel`,
              [input.subjectId, DEFAULT_TENANT],
            )
        return { items: rows.map(toRow) }
      })
    },
    async put(input) {
      const category = requireWritableCategory(input.category)
      const channel = requireChannel(input.channel)
      const state = requireState(input.state)
      let tenantId = DEFAULT_TENANT
      if (input.tenantScoped) {
        if (!input.tenantId) {
          throw new NotivoraError('INVALID_INPUT', 'tenantScoped requires a tenant on the authenticate callback.')
        }
        tenantId = input.tenantId
      }
      return withDriver(options.databaseUrl, async (driver) => {
        await requirePreferencesTable(driver)
        return writePreference(driver, {
          subjectId: input.subjectId,
          tenantId,
          category,
          channel,
          state,
          updatedAt: isoNow(clock),
        })
      })
    },
  }
}

export async function optedOutChannels(options: {
  driver: SqlDriver
  features: readonly string[]
  subjectId: string
  tenantId?: string
  category: SendCategory
  channels: readonly SendChannel[]
}): Promise<SendChannel[]> {
  if (!options.features.includes('preferences') || options.category === 'security') {
    return [...options.channels]
  }
  if (!(await tableExists(options.driver, 'notivora_preferences'))) return [...options.channels]
  const kept: SendChannel[] = []
  for (const channel of options.channels) {
    const tenantRow = options.tenantId
      ? await options.driver.get<{ state: string }>(
          `SELECT state FROM notivora_preferences
           WHERE subject_id = ? AND tenant_id = ? AND category = ? AND channel = ?`,
          [options.subjectId, options.tenantId, options.category, channel],
        )
      : undefined
    const row =
      tenantRow ??
      (await options.driver.get<{ state: string }>(
        `SELECT state FROM notivora_preferences
         WHERE subject_id = ? AND tenant_id = ? AND category = ? AND channel = ?`,
        [options.subjectId, DEFAULT_TENANT, options.category, channel],
      ))
    if (row?.state !== 'opted_out') kept.push(channel)
  }
  return kept
}

function encodePart(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64url')
}

function decodePart(value: string): string {
  return Buffer.from(value, 'base64url').toString('utf8')
}

function sign(secret: string, payload: string): string {
  return createHmac('sha256', secret).update(payload).digest('base64url')
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

export function createUnsubscribeToken(options: {
  secret: string
  subjectId: string
  category: SendCategory
  channel: SendChannel
  clock?: Clock
}): string {
  const exp = (options.clock ?? systemClock).now().getTime() + TOKEN_TTL_MS
  const payload = encodePart(
    JSON.stringify({
      subjectId: options.subjectId,
      category: options.category,
      channel: options.channel,
      exp,
    }),
  )
  return `${payload}.${sign(options.secret, payload)}`
}

export function readUnsubscribeToken(options: {
  secret: string | undefined
  token: string
  clock?: Clock
}): { subjectId: string; category: SendCategory; channel: SendChannel } {
  if (!options.secret || options.secret.trim() === '') {
    throw new NotivoraError('UNSUBSCRIBE_INVALID', 'Unsubscribe token is invalid.')
  }
  const [payload, signature] = options.token.split('.')
  if (!payload || !signature || options.token.split('.').length !== 2) {
    throw new NotivoraError('UNSUBSCRIBE_INVALID', 'Unsubscribe token is invalid.')
  }
  if (!safeEqual(signature, sign(options.secret, payload))) {
    throw new NotivoraError('UNSUBSCRIBE_INVALID', 'Unsubscribe token is invalid.')
  }
  try {
    const parsed = JSON.parse(decodePart(payload)) as {
      subjectId?: unknown
      category?: unknown
      channel?: unknown
      exp?: unknown
    }
    if (
      typeof parsed.subjectId !== 'string' ||
      parsed.subjectId.trim() === '' ||
      typeof parsed.category !== 'string' ||
      typeof parsed.channel !== 'string' ||
      typeof parsed.exp !== 'number'
    ) {
      throw new NotivoraError('UNSUBSCRIBE_INVALID', 'Unsubscribe token is invalid.')
    }
    if (parsed.exp <= (options.clock ?? systemClock).now().getTime()) {
      throw new NotivoraError('UNSUBSCRIBE_INVALID', 'Unsubscribe token is invalid.')
    }
    return {
      subjectId: parsed.subjectId,
      category: requireCategory(parsed.category),
      channel: requireChannel(parsed.channel),
    }
  } catch (error) {
    if (error instanceof NotivoraError && error.code === 'UNSUBSCRIBE_INVALID') throw error
    throw new NotivoraError('UNSUBSCRIBE_INVALID', 'Unsubscribe token is invalid.')
  }
}

export async function applyUnsubscribe(options: {
  databaseUrl: string
  secret: string | undefined
  token: string
  clock?: Clock
}): Promise<PreferenceRow> {
  const clock = options.clock ?? systemClock
  return withDriver(options.databaseUrl, async (driver) => {
    await requirePreferencesTable(driver)
    const parsed = readUnsubscribeToken({ secret: options.secret, token: options.token, clock })
    if (parsed.category === 'security') {
      throw new NotivoraError('PREFERENCE_LOCKED', 'Security notifications cannot be opted out.')
    }
    return writePreference(driver, {
      subjectId: parsed.subjectId,
      tenantId: DEFAULT_TENANT,
      category: parsed.category,
      channel: parsed.channel,
      state: 'opted_out',
      updatedAt: isoNow(clock),
    })
  })
}

function normalizePrefix(prefix?: string): string {
  const value = prefix && prefix.length > 0 ? prefix : '/notivora'
  const withSlash = value.startsWith('/') ? value : `/${value}`
  return withSlash.length > 1 && withSlash.endsWith('/') ? withSlash.slice(0, -1) : withSlash
}

export function unsubscribeHeaders(options: {
  secret: string | undefined
  baseUrl: string | undefined
  prefix?: string
  subjectId: string
  category: SendCategory
  channel: SendChannel
  clock?: Clock
}): Record<string, string> | undefined {
  if (options.channel !== 'email') return undefined
  if (options.category !== 'transactional' && options.category !== 'product') return undefined
  if (!options.secret || options.secret.trim() === '' || !options.baseUrl || options.baseUrl.trim() === '') {
    return undefined
  }
  const token = createUnsubscribeToken({
    secret: options.secret,
    subjectId: options.subjectId,
    category: options.category,
    channel: options.channel,
    clock: options.clock,
  })
  const base = options.baseUrl.replace(/\/$/, '')
  const prefix = normalizePrefix(options.prefix)
  return {
    'List-Unsubscribe': `<${base}${prefix}/unsubscribe/${token}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  }
}
