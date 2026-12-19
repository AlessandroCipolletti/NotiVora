import { NotivoraError } from './errors.js'
import type { FeatureId } from './features/ids.js'
import { usablePhone } from './send/channels.js'
import type { SendAudience, SendInput, SendRecipient, TenantRecipient } from './send/types.js'

export const DEFAULT_MAX_RECIPIENTS = 100

export interface AudiencesConfig {
  maxRecipients?: number
}

export type ResolveRecipient = (subjectId: string) => Promise<SendRecipient | null> | SendRecipient | null

export type ResolveTenantRecipients = (
  tenantId: string,
) => Promise<TenantRecipient[]> | TenantRecipient[]

export function normalizeAudiencesConfig(config?: AudiencesConfig): { maxRecipients: number } {
  const maxRecipients = config?.maxRecipients ?? DEFAULT_MAX_RECIPIENTS
  if (!Number.isInteger(maxRecipients) || maxRecipients < 1) {
    throw new NotivoraError('INVALID_INPUT', 'audiences.maxRecipients must be a positive integer.')
  }
  return { maxRecipients }
}

function requireAudience(audience: SendAudience): void {
  const hasRoles = Array.isArray(audience.roles) && audience.roles.length > 0
  const hasIds = Array.isArray(audience.subjectIds) && audience.subjectIds.length > 0
  if (!hasRoles && !hasIds) {
    throw new NotivoraError('INVALID_INPUT', 'audience requires roles or subjectIds.')
  }
  if (audience.roles) {
    for (const role of audience.roles) {
      if (typeof role !== 'string' || role.trim() === '') {
        throw new NotivoraError('INVALID_INPUT', 'audience.roles must be non-empty strings.')
      }
    }
  }
  if (audience.subjectIds) {
    for (const subjectId of audience.subjectIds) {
      if (typeof subjectId !== 'string' || subjectId.trim() === '') {
        throw new NotivoraError('INVALID_INPUT', 'audience.subjectIds must be non-empty strings.')
      }
    }
  }
  if (audience.exceptActor !== undefined && typeof audience.exceptActor !== 'boolean') {
    throw new NotivoraError('INVALID_INPUT', 'audience.exceptActor must be a boolean.')
  }
}

function uniqueRecipients(rows: SendRecipient[]): SendRecipient[] {
  const seen = new Set<string>()
  const kept: SendRecipient[] = []
  for (const row of rows) {
    const subjectId = row.subjectId.trim()
    if (!subjectId || seen.has(subjectId)) continue
    seen.add(subjectId)
    const phone = usablePhone(row.phone)
    kept.push({
      subjectId,
      ...(row.email ? { email: row.email } : {}),
      ...(phone ? { phone } : {}),
      ...(row.locale ? { locale: row.locale } : {}),
    })
  }
  return kept
}

async function fillRecipient(
  recipient: SendRecipient,
  resolveRecipient?: ResolveRecipient,
): Promise<SendRecipient> {
  if (!resolveRecipient) return recipient
  if (recipient.email && usablePhone(recipient.phone) && recipient.locale) return recipient
  const resolved = await resolveRecipient(recipient.subjectId)
  if (!resolved) return recipient
  return {
    subjectId: recipient.subjectId,
    email: recipient.email ?? resolved.email,
    phone: usablePhone(recipient.phone) ?? resolved.phone,
    locale: recipient.locale ?? resolved.locale,
  }
}

export async function resolveSendRecipients(options: {
  input: SendInput
  features: readonly FeatureId[]
  maxRecipients: number
  resolveRecipient?: ResolveRecipient
  resolveTenantRecipients?: ResolveTenantRecipients
}): Promise<SendRecipient[]> {
  const hasTo = Boolean(options.input.to)
  const hasAudience = Boolean(options.input.audience)
  if (hasTo && hasAudience) {
    throw new NotivoraError('AUDIENCE_AND_TO', 'Pass to or audience, not both.')
  }
  if (!hasTo && !hasAudience) {
    throw new NotivoraError('INVALID_INPUT', 'to.subjectId is required.')
  }

  let recipients: SendRecipient[]
  if (hasAudience) {
    if (!options.features.includes('audiences')) {
      throw new NotivoraError('FEATURE_NOT_ENABLED', 'Feature "audiences" is not enabled.')
    }
    const audience = options.input.audience as SendAudience
    requireAudience(audience)
    if (audience.subjectIds && audience.subjectIds.length > 0) {
      recipients = audience.subjectIds.map((subjectId) => ({ subjectId: subjectId.trim() }))
    } else {
      if (!options.resolveTenantRecipients) {
        throw new NotivoraError(
          'RECIPIENT_RESOLVER_MISSING',
          'resolveTenantRecipients is required when audience.roles is set.',
        )
      }
      const tenantId = options.input.tenantId?.trim() ?? ''
      if (!tenantId) {
        throw new NotivoraError('INVALID_INPUT', 'tenantId is required when audience.roles is set.')
      }
      const roles = new Set((audience.roles ?? []).map((role) => role.trim()))
      const members = await options.resolveTenantRecipients(tenantId)
      if (!Array.isArray(members)) {
        throw new NotivoraError('INVALID_INPUT', 'resolveTenantRecipients must return an array.')
      }
      recipients = members
        .filter((member) => {
          if (!member || typeof member.subjectId !== 'string' || member.subjectId.trim() === '') {
            throw new NotivoraError('INVALID_INPUT', 'resolveTenantRecipients rows need a subjectId.')
          }
          if (typeof member.role !== 'string' || member.role.trim() === '') {
            throw new NotivoraError('INVALID_INPUT', 'resolveTenantRecipients rows need a role.')
          }
          return roles.has(member.role.trim())
        })
        .map((member) => ({
          subjectId: member.subjectId,
          ...(member.email ? { email: member.email } : {}),
          ...(member.phone ? { phone: member.phone } : {}),
        }))
    }
    const exceptActor = audience.exceptActor !== false
    const actor = options.input.actorSubjectId?.trim()
    if (exceptActor && actor) {
      recipients = recipients.filter((recipient) => recipient.subjectId !== actor)
    }
    recipients = uniqueRecipients(recipients)
    if (recipients.length > options.maxRecipients) {
      throw new NotivoraError('AUDIENCE_TOO_LARGE', 'The audience is larger than maxRecipients.')
    }
    if (options.input.expectsReply && recipients.length > 1) {
      throw new NotivoraError(
        'REPLY_REQUIRES_SINGLE_RECIPIENT',
        'expectsReply requires a single recipient after filtering.',
      )
    }
  } else {
    const to = options.input.to as SendRecipient
    recipients = [await fillRecipient(to, options.resolveRecipient)]
    return recipients
  }

  const filled: SendRecipient[] = []
  for (const recipient of recipients) {
    filled.push(await fillRecipient(recipient, options.resolveRecipient))
  }
  return filled
}
