import { NotivoraError } from './errors.js'
import { withDriver } from './runtime/config-store.js'

export async function revokeUndelivered(options: {
  databaseUrl: string
  tenantId: string
  subjectId: string
}): Promise<{ cancelled: number }> {
  const tenantId = options.tenantId.trim()
  const subjectId = options.subjectId.trim()
  if (!tenantId || !subjectId) {
    throw new NotivoraError('INVALID_INPUT', 'tenantId and subjectId are required.')
  }
  return withDriver(options.databaseUrl, async (driver) => {
    const queued = await driver.run(
      `UPDATE notivora_deliveries
       SET status = 'cancelled'
       WHERE status = 'queued'
         AND subject_id = ?
         AND notification_id IN (
           SELECT id FROM notivora_notifications WHERE tenant_id = ?
         )`,
      [subjectId, tenantId],
    )
    const unread = await driver.run(
      `UPDATE notivora_deliveries
       SET status = 'cancelled'
       WHERE status = 'sent'
         AND channel = 'in_app'
         AND read_at IS NULL
         AND subject_id = ?
         AND notification_id IN (
           SELECT id FROM notivora_notifications WHERE tenant_id = ?
         )`,
      [subjectId, tenantId],
    )
    return { cancelled: queued.changes + unread.changes }
  })
}
