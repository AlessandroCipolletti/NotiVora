import { createHash, randomBytes } from 'node:crypto'
import { isoNow, systemClock, type Clock } from './clock.js'
import { NotivoraError } from './errors.js'
import type { FeatureId } from './features/ids.js'
import { withDriver } from './runtime/config-store.js'
import { resolveEffectiveFeatures, resolveProviderCredentials } from './runtime/secrets.js'
import type { SqlDriver } from './storage/driver.js'
import { tableExists } from './storage/migrate.js'

const ACTION_TTL_MS = 7 * 24 * 60 * 60 * 1000

export interface SendAction {
  id: string
  label: string
}

export interface ActionEvent {
  notificationId: string
  actionId: string
  subjectId: string
}

export type OnAction = (event: ActionEvent) => void | Promise<void>

export interface IssuedActionLink {
  id: string
  label: string
  url: string
}

export interface IssuedActionRow {
  tokenHash: string
  notificationId: string
  actionId: string
  subjectId: string
  expiresAt: string
}

export interface IssuedActions {
  rows: IssuedActionRow[]
  linksBySubject: Record<string, IssuedActionLink[]>
}

interface ActionSqlRow {
  token_hash: string
  notification_id: string
  action_id: string
  subject_id: string
  expires_at: string
  consumed_at: string | null
}

export function hashActionToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

function randomActionToken(): string {
  return randomBytes(32).toString('base64url')
}

function normalizePrefix(prefix?: string): string {
  const value = prefix && prefix.length > 0 ? prefix : '/notivora'
  const withSlash = value.startsWith('/') ? value : `/${value}`
  return withSlash.length > 1 && withSlash.endsWith('/') ? withSlash.slice(0, -1) : withSlash
}

export function requireSendActions(value: unknown): SendAction[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) {
    throw new NotivoraError('INVALID_INPUT', 'actions must be an array.')
  }
  if (value.length === 0) return undefined
  const seen = new Set<string>()
  return value.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new NotivoraError('INVALID_INPUT', `actions[${index}] must be an object.`)
    }
    const row = item as { id?: unknown; label?: unknown }
    if (typeof row.id !== 'string' || row.id.trim() === '') {
      throw new NotivoraError('INVALID_INPUT', `actions[${index}].id is required.`)
    }
    if (typeof row.label !== 'string' || row.label.trim() === '') {
      throw new NotivoraError('INVALID_INPUT', `actions[${index}].label is required.`)
    }
    const id = row.id.trim()
    if (seen.has(id)) {
      throw new NotivoraError('INVALID_INPUT', `actions[${index}].id must be unique.`)
    }
    seen.add(id)
    return { id, label: row.label.trim() }
  })
}

export async function requireActionsReady(options: {
  databaseUrl: string
  installFeatures: readonly FeatureId[]
  tenantId?: string
  actionSecret?: string
  publicBaseUrl?: string
  includeEnv?: boolean
}): Promise<{ publicBaseUrl: string }> {
  const resolved = await resolveEffectiveFeatures({
    databaseUrl: options.databaseUrl,
    installFeatures: [...options.installFeatures],
    tenantId: options.tenantId,
  })
  if (!resolved.features.includes('actions')) {
    throw new NotivoraError('FEATURE_NOT_ENABLED', 'Feature "actions" is not enabled.')
  }
  const stored = await resolveProviderCredentials({
    databaseUrl: options.databaseUrl,
    installFeatures: [...options.installFeatures],
    tenantId: options.tenantId,
    provider: 'actions',
    includeEnv: options.includeEnv,
  })
  const secret = stored.NOTIVORA_ACTION_SECRET?.trim() || options.actionSecret?.trim() || ''
  if (!secret) {
    throw new NotivoraError('PROVIDER_NOT_CONFIGURED', 'NOTIVORA_ACTION_SECRET is required when actions is selected.')
  }
  const publicBaseUrl = options.publicBaseUrl?.trim() || ''
  if (!publicBaseUrl) {
    throw new NotivoraError('INVALID_INPUT', 'NOTIVORA_PUBLIC_BASE_URL is required when send includes actions.')
  }
  return { publicBaseUrl }
}

export function issueActions(options: {
  notificationId: string
  subjectIds: string[]
  actions: SendAction[]
  publicBaseUrl: string
  prefix?: string
  clock?: Clock
}): IssuedActions {
  const clock = options.clock ?? systemClock
  const expiresAt = new Date(clock.now().getTime() + ACTION_TTL_MS).toISOString()
  const base = options.publicBaseUrl.replace(/\/$/, '')
  const prefix = normalizePrefix(options.prefix)
  const rows: IssuedActionRow[] = []
  const linksBySubject: Record<string, IssuedActionLink[]> = {}
  for (const subjectId of options.subjectIds) {
    const links: IssuedActionLink[] = []
    for (const action of options.actions) {
      const token = randomActionToken()
      rows.push({
        tokenHash: hashActionToken(token),
        notificationId: options.notificationId,
        actionId: action.id,
        subjectId,
        expiresAt,
      })
      links.push({
        id: action.id,
        label: action.label,
        url: `${base}${prefix}/actions/${token}`,
      })
    }
    linksBySubject[subjectId] = links
  }
  return { rows, linksBySubject }
}

export async function insertActionRows(driver: SqlDriver, rows: IssuedActionRow[]): Promise<void> {
  for (const row of rows) {
    await driver.run(
      `INSERT INTO notivora_actions (token_hash, notification_id, action_id, subject_id, expires_at, consumed_at)
       VALUES (?, ?, ?, ?, ?, NULL)`,
      [row.tokenHash, row.notificationId, row.actionId, row.subjectId, row.expiresAt],
    )
  }
}

export function appendActionLinks(body: string | undefined, links: IssuedActionLink[] | undefined): string | undefined {
  if (!links || links.length === 0) return body
  const block = links.map((link) => `${link.label}: ${link.url}`).join('\n')
  if (!body || body.trim() === '') return block
  return `${body}\n\n${block}`
}

export function appendSmsActionReplies(body: string | undefined, links: IssuedActionLink[] | undefined): string | undefined {
  if (!links || links.length === 0) return body
  const block = links.map((link, index) => `reply ${index + 1} for ${link.label}`).join('\n')
  if (!body || body.trim() === '') return block
  return `${body}\n\n${block}`
}

export function appendActionLinksHtml(html: string | undefined, links: IssuedActionLink[] | undefined): string | undefined {
  if (!links || links.length === 0) return html
  const block = links
    .map((link) => `<p>${escapeHtml(link.label)}: <a href="${escapeHtml(link.url)}">${escapeHtml(link.url)}</a></p>`)
    .join('')
  if (!html || html.trim() === '') return block
  return `${html}${block}`
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

export function readActionLinks(dataJson: string | undefined, subjectId: string): IssuedActionLink[] {
  if (!dataJson) return []
  try {
    const parsed = JSON.parse(dataJson) as { actionLinksBySubject?: unknown }
    const bySubject = parsed.actionLinksBySubject
    if (!bySubject || typeof bySubject !== 'object' || Array.isArray(bySubject)) return []
    const links = (bySubject as Record<string, unknown>)[subjectId]
    if (!Array.isArray(links)) return []
    return links.flatMap((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return []
      const row = item as { id?: unknown; label?: unknown; url?: unknown }
      if (typeof row.id !== 'string' || typeof row.label !== 'string' || typeof row.url !== 'string') return []
      return [{ id: row.id, label: row.label, url: row.url }]
    })
  } catch {
    return []
  }
}

export async function isActionsEnabled(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  tenantId?: string
}): Promise<boolean> {
  const resolved = await resolveEffectiveFeatures({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    tenantId: options.tenantId,
  })
  return resolved.features.includes('actions')
}

export async function consumeAction(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  token: string
  clock?: Clock
  onAction?: OnAction
}): Promise<ActionEvent> {
  const clock = options.clock ?? systemClock
  const token = options.token.trim()
  if (!token) {
    throw new NotivoraError('ACTION_NOT_FOUND', 'Action token was not found.')
  }
  const located = await withDriver(options.databaseUrl, async (driver) => {
    if (!(await tableExists(driver, 'notivora_actions'))) {
      throw new NotivoraError('FEATURE_NOT_ENABLED', 'Feature "actions" is not enabled.')
    }
    const tokenHash = hashActionToken(token)
    const row = await driver.get<ActionSqlRow>(
      `SELECT token_hash, notification_id, action_id, subject_id, expires_at, consumed_at
       FROM notivora_actions WHERE token_hash = ?`,
      [tokenHash],
    )
    if (!row) {
      throw new NotivoraError('ACTION_NOT_FOUND', 'Action token was not found.')
    }
    const notification = await driver.get<{ tenant_id: string | null }>(
      'SELECT tenant_id FROM notivora_notifications WHERE id = ?',
      [row.notification_id],
    )
    return { row, tenantId: notification?.tenant_id ?? undefined }
  })

  const resolved = await resolveEffectiveFeatures({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    tenantId: located.tenantId,
  })
  if (!resolved.features.includes('actions')) {
    throw new NotivoraError('FEATURE_NOT_ENABLED', 'Feature "actions" is not enabled.')
  }

  const event = await withDriver(options.databaseUrl, async (driver) => {
    const now = isoNow(clock)
    return driver.transaction(async (tx) => {
      const row = await tx.get<ActionSqlRow>(
        `SELECT token_hash, notification_id, action_id, subject_id, expires_at, consumed_at
         FROM notivora_actions WHERE token_hash = ?`,
        [located.row.token_hash],
      )
      if (!row) {
        throw new NotivoraError('ACTION_NOT_FOUND', 'Action token was not found.')
      }
      if (row.expires_at <= now) {
        throw new NotivoraError('ACTION_EXPIRED', 'Action token has expired.')
      }
      if (row.consumed_at) {
        throw new NotivoraError('ACTION_ALREADY_TAKEN', 'Action was already taken.')
      }
      const sibling = await tx.get<{ token_hash: string }>(
        `SELECT token_hash FROM notivora_actions
         WHERE notification_id = ? AND action_id = ? AND consumed_at IS NOT NULL`,
        [row.notification_id, row.action_id],
      )
      if (sibling) {
        throw new NotivoraError('ACTION_ALREADY_TAKEN', 'Action was already taken.')
      }
      const updated = await tx.run(
        `UPDATE notivora_actions
         SET consumed_at = ?
         WHERE notification_id = ? AND action_id = ? AND consumed_at IS NULL`,
        [now, row.notification_id, row.action_id],
      )
      if (updated.changes === 0) {
        throw new NotivoraError('ACTION_ALREADY_TAKEN', 'Action was already taken.')
      }
      return {
        notificationId: row.notification_id,
        actionId: row.action_id,
        subjectId: row.subject_id,
      }
    })
  })

  if (options.onAction) {
    await options.onAction(event)
  }
  return event
}
