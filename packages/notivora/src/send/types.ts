export const SEND_CHANNELS = [
  'in_app',
  'email',
  'sms',
  'whatsapp',
  'web_push',
  'telegram',
  'slack',
  'discord',
] as const

export type SendChannel = (typeof SEND_CHANNELS)[number]

export const SEND_CATEGORIES = ['security', 'transactional', 'product'] as const

export type SendCategory = (typeof SEND_CATEGORIES)[number]

export interface SendRecipient {
  subjectId: string
  email?: string
  phone?: string
  locale?: string
}

export interface TenantRecipient {
  subjectId: string
  role: string
  email?: string
  phone?: string
}

export interface SendAudience {
  roles?: string[]
  subjectIds?: string[]
  exceptActor?: boolean
}

export interface SendExpectsReply {
  ttl?: string
  ttlSeconds?: number
  policy?: 'first' | 'until_expiry'
  accept?: Array<'text' | 'audio'>
}

export interface SendInline {
  title?: string
  body?: string
}

export interface SendAction {
  id: string
  label: string
}

export interface SendInput {
  idempotencyKey: string
  to?: SendRecipient
  audience?: SendAudience
  category: SendCategory
  channels?: SendChannel[]
  inline?: SendInline
  template?: string
  data?: Record<string, string>
  sendAt?: string
  tenantId?: string
  actorSubjectId?: string
  expectsReply?: SendExpectsReply | boolean
  actions?: SendAction[]
}

export interface SendDeliveryResult {
  id: string
  subjectId: string
  channel: SendChannel
  status: string
  code?: string
}

export interface SendResult {
  notificationId: string
  status: 'queued' | 'sent' | 'suppressed'
  deliveries: SendDeliveryResult[]
}

export interface TransportActionLink {
  id: string
  label: string
  url: string
}

export interface TransportMessage {
  channel: SendChannel
  to: SendRecipient
  title?: string
  body?: string
  html?: string
  headers?: Record<string, string>
  tenantId?: string
  providerTemplateId?: string
  language?: string
  data?: Record<string, string>
  actionLinks?: TransportActionLink[]
}

export interface TransportResult {
  retry: boolean
  errorCode?: string
  providerMessageId?: string
}

export interface TransportAdapter {
  send(message: TransportMessage): Promise<void | TransportResult>
}
