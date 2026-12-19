import { NotivoraError } from './errors.js'
import type { SendRecipient } from './send/types.js'

export interface AuthvoraMemberRemovedClient {
  revokeUndelivered(input: { tenantId: string; subjectId: string }): Promise<unknown>
}

export interface PayvoraOwnerNotice {
  tenantId: string
  audience: { roles: ['owner']; exceptActor: true }
  category: 'transactional'
}

export interface ActorNoticeSingle {
  to: SendRecipient
  tenantId: string
  category: 'product'
}

export interface ActorNoticeShared {
  actorSubjectId: string
  tenantId: string
  audience: { roles: ['owner', 'member']; exceptActor: true }
  category: 'product'
}

export type ActorNotice = ActorNoticeSingle | ActorNoticeShared

function requireId(value: string, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new NotivoraError('INVALID_INPUT', `${field} is required.`)
  }
  return value.trim()
}

export function bindAuthvoraMemberRemoved(
  notifications: AuthvoraMemberRemovedClient,
): (input: { tenantId: string; userId: string }) => Promise<void> {
  return async (input) => {
    await notifications.revokeUndelivered({
      tenantId: requireId(input.tenantId, 'tenantId'),
      subjectId: requireId(input.userId, 'userId'),
    })
  }
}

export function payvoraOwnerNotice(accountId: string): PayvoraOwnerNotice {
  return {
    tenantId: requireId(accountId, 'accountId'),
    audience: { roles: ['owner'], exceptActor: true },
    category: 'transactional',
  }
}

export function actorNotice(input: {
  subjectId: string
  tenantId: string
  shared: boolean
}): ActorNotice {
  const subjectId = requireId(input.subjectId, 'subjectId')
  const tenantId = requireId(input.tenantId, 'tenantId')
  if (input.shared) {
    return {
      actorSubjectId: subjectId,
      tenantId,
      audience: { roles: ['owner', 'member'], exceptActor: true },
      category: 'product',
    }
  }
  return {
    to: { subjectId },
    tenantId,
    category: 'product',
  }
}
