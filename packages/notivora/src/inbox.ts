import { appendActionLinks, readActionLinks } from './actions.js'
import { isoNow, systemClock, type Clock } from './clock.js'
import { NotivoraError } from './errors.js'
import { withDriver } from './runtime/config-store.js'

export interface InboxItem {
  id: string
  notificationId: string
  title: string | null
  body: string | null
  readAt: string | null
  tenantId: string | null
  createdAt: string
}

export interface InboxApi {
  list(input: { subjectId: string; tenantId?: string }): Promise<{ items: InboxItem[] }>
  markRead(input: { deliveryId: string; subjectId: string; tenantId?: string }): Promise<{ id: string; readAt: string }>
  markAllRead(input: { subjectId: string; tenantId?: string }): Promise<{ updated: number }>
}

interface InboxRow {
  id: string
  notification_id: string
  read_at: string | null
  created_at: string
  tenant_id: string | null
  data_json: string
  subject_id: string
  channel: string
  status: string
}

function readInline(dataJson: string): { title: string | null; body: string | null } {
  try {
    const parsed = JSON.parse(dataJson) as {
      inline?: { title?: string; body?: string }
      rendered?: { inApp?: { title?: string; body?: string } }
    }
    const title =
      typeof parsed.inline?.title === 'string'
        ? parsed.inline.title
        : typeof parsed.rendered?.inApp?.title === 'string'
          ? parsed.rendered.inApp.title
          : null
    const body =
      typeof parsed.inline?.body === 'string'
        ? parsed.inline.body
        : typeof parsed.rendered?.inApp?.body === 'string'
          ? parsed.rendered.inApp.body
          : null
    return { title, body }
  } catch {
    return { title: null, body: null }
  }
}

function tenantClause(tenantId?: string): { sql: string; params: string[] } {
  if (!tenantId) return { sql: '', params: [] }
  return { sql: ' AND (n.tenant_id = ? OR n.tenant_id IS NULL)', params: [tenantId] }
}

export function createInbox(options: { databaseUrl: string; clock?: Clock }): InboxApi {
  const clock = options.clock ?? systemClock

  return {
    async list(input) {
      const tenant = tenantClause(input.tenantId)
      return withDriver(options.databaseUrl, async (driver) => {
        const rows = await driver.all<InboxRow>(
          `SELECT d.id, d.notification_id, d.read_at, d.created_at, d.subject_id, d.channel, d.status,
                  n.tenant_id, n.data_json
           FROM notivora_deliveries d
           JOIN notivora_notifications n ON n.id = d.notification_id
           WHERE d.subject_id = ? AND d.channel = 'in_app' AND d.status = 'sent'${tenant.sql}
           ORDER BY d.created_at DESC, d.id DESC`,
          [input.subjectId, ...tenant.params],
        )
        return {
          items: rows.map((row) => {
            const inline = readInline(row.data_json)
            return {
              id: row.id,
              notificationId: row.notification_id,
              title: inline.title,
              body: appendActionLinks(inline.body ?? undefined, readActionLinks(row.data_json, row.subject_id)) ?? null,
              readAt: row.read_at,
              tenantId: row.tenant_id,
              createdAt: row.created_at,
            }
          }),
        }
      })
    },

    async markRead(input) {
      return withDriver(options.databaseUrl, async (driver) => {
        const tenant = tenantClause(input.tenantId)
        const row = await driver.get<InboxRow>(
          `SELECT d.id, d.notification_id, d.read_at, d.created_at, d.subject_id, d.channel, d.status,
                  n.tenant_id, n.data_json
           FROM notivora_deliveries d
           JOIN notivora_notifications n ON n.id = d.notification_id
           WHERE d.id = ?${tenant.sql}`,
          [input.deliveryId, ...tenant.params],
        )
        if (!row || row.subject_id !== input.subjectId || row.channel !== 'in_app' || row.status !== 'sent') {
          throw new NotivoraError('NOT_FOUND', 'Inbox delivery was not found.')
        }
        if (row.read_at) return { id: row.id, readAt: row.read_at }
        const readAt = isoNow(clock)
        await driver.run(
          `UPDATE notivora_deliveries SET read_at = ? WHERE id = ? AND read_at IS NULL`,
          [readAt, row.id],
        )
        const stored = await driver.get<{ read_at: string | null }>(
          'SELECT read_at FROM notivora_deliveries WHERE id = ?',
          [row.id],
        )
        return { id: row.id, readAt: stored?.read_at ?? readAt }
      })
    },

    async markAllRead(input) {
      const tenant = tenantClause(input.tenantId)
      const readAt = isoNow(clock)
      return withDriver(options.databaseUrl, async (driver) => {
        const result = await driver.run(
          `UPDATE notivora_deliveries
           SET read_at = ?
           WHERE read_at IS NULL
             AND subject_id = ?
             AND channel = 'in_app'
             AND status = 'sent'
             AND notification_id IN (
               SELECT n.id FROM notivora_notifications n
               WHERE 1 = 1${tenant.sql}
             )`,
          [readAt, input.subjectId, ...tenant.params],
        )
        return { updated: result.changes }
      })
    },
  }
}
