import { createHash } from 'node:crypto'
import { NotivoraError } from './errors.js'
import type { NotivoraClient } from './server/create.js'
import type { SendRecipient } from './send/types.js'
import { registerTemplates } from './template-store.js'
import { defineTemplates, type TemplateRegistry } from './templates.js'

export const AUTHVORA_MAIL_TYPES = [
  'email_verification',
  'email_verified',
  'email_change',
  'email_change_notice',
  'password_reset',
  'email_otp',
  'tenant_invite',
] as const

export type AuthvoraMailType = (typeof AUTHVORA_MAIL_TYPES)[number]

export interface AuthvoraMailData {
  firstName: string | null
  lastName: string | null
  token?: string
  expiresAt?: string
  newEmail?: string
  tenantName?: string
}

export interface AuthvoraMail {
  type: AuthvoraMailType
  to: string
  locale: string | null
  data: AuthvoraMailData
}

export interface CreateAuthvoraSendMailOptions {
  notifications: NotivoraClient
  publicBaseUrl: string
  appName: string
  subjectIdFor?(message: AuthvoraMail): string
}

const ACTION_PATHS: Partial<Record<AuthvoraMailType, (token: string) => string>> = {
  email_verification: (token) => `/verify-email?token=${encodeURIComponent(token)}`,
  password_reset: (token) => `/reset-password?token=${encodeURIComponent(token)}`,
  email_change: (token) => `/confirm-email-change?token=${encodeURIComponent(token)}`,
  tenant_invite: (token) => `/invites/${encodeURIComponent(token)}`,
}

function emailTemplate(subject: string, text: string, html: string) {
  return {
    defaultLocale: 'en',
    data: {} as { appName: string; actionUrl: string; tenantName: string; firstName: string; code: string; newEmail: string },
    channels: {
      email: { subject, text, html },
    },
  }
}

export const AUTHVORA_MAIL_TEMPLATES: TemplateRegistry = defineTemplates({
  email_verification: emailTemplate(
    'Verify your {{appName}} email',
    'Hi {{firstName}}, verify your email: {{actionUrl}}',
    '<p>Hi {{firstName}}, verify your email: <a href="{{actionUrl}}">{{actionUrl}}</a></p>',
  ),
  email_verified: emailTemplate(
    'Your {{appName}} email is verified',
    'Hi {{firstName}}, your {{appName}} email is verified.',
    '<p>Hi {{firstName}}, your {{appName}} email is verified.</p>',
  ),
  email_change: emailTemplate(
    'Confirm your new {{appName}} email',
    'Hi {{firstName}}, confirm {{newEmail}}: {{actionUrl}}',
    '<p>Hi {{firstName}}, confirm {{newEmail}}: <a href="{{actionUrl}}">{{actionUrl}}</a></p>',
  ),
  email_change_notice: emailTemplate(
    'Your {{appName}} email is changing',
    'Hi {{firstName}}, a change to {{newEmail}} was requested for your {{appName}} account.',
    '<p>Hi {{firstName}}, a change to {{newEmail}} was requested for your {{appName}} account.</p>',
  ),
  password_reset: emailTemplate(
    'Reset your {{appName}} password',
    'Hi {{firstName}}, reset your password: {{actionUrl}}',
    '<p>Hi {{firstName}}, reset your password: <a href="{{actionUrl}}">{{actionUrl}}</a></p>',
  ),
  email_otp: emailTemplate(
    'Your {{appName}} sign-in code',
    'Hi {{firstName}}, your sign-in code is {{code}}.',
    '<p>Hi {{firstName}}, your sign-in code is {{code}}.</p>',
  ),
  tenant_invite: emailTemplate(
    'Join {{tenantName}} on {{appName}}',
    'Hi {{firstName}}, join {{tenantName}}: {{actionUrl}}',
    '<p>Hi {{firstName}}, join {{tenantName}}: <a href="{{actionUrl}}">{{actionUrl}}</a></p>',
  ),
})

function isMailType(value: string): value is AuthvoraMailType {
  return (AUTHVORA_MAIL_TYPES as readonly string[]).includes(value)
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

export function authvoraIdempotencyKey(message: AuthvoraMail): string {
  const token = message.data.token?.trim()
  const material = token ? token : `${message.to}${message.data.expiresAt ?? ''}${message.type}`
  return `authvora:${message.type}:${sha256Hex(material)}`
}

export function authvoraActionUrl(publicBaseUrl: string, message: AuthvoraMail): string {
  const token = message.data.token?.trim()
  const pathFor = ACTION_PATHS[message.type]
  if (!token || !pathFor) return ''
  const base = publicBaseUrl.replace(/\/+$/, '')
  return `${base}${pathFor(token)}`
}

export function authvoraCategory(type: AuthvoraMailType): 'security' | 'transactional' {
  return type === 'tenant_invite' ? 'transactional' : 'security'
}

export function toNotivoraRecipient(input: { id: string; email?: string; phone?: string }): SendRecipient {
  return {
    subjectId: input.id,
    ...(input.email !== undefined ? { email: input.email } : {}),
    ...(input.phone !== undefined ? { phone: input.phone } : {}),
  }
}

function text(value: string | null | undefined): string {
  return value?.trim() ?? ''
}

function firstNameOf(value: string | null | undefined): string {
  return text(value) || 'there'
}

export function createAuthvoraSendMail(
  options: CreateAuthvoraSendMailOptions,
): (message: AuthvoraMail) => Promise<void> {
  registerTemplates(options.notifications, AUTHVORA_MAIL_TEMPLATES)
  return async (message) => {
    if (!message || typeof message !== 'object' || !isMailType(message.type)) {
      throw new NotivoraError('INVALID_INPUT', 'AuthVora mail type is unknown.')
    }
    if (typeof message.to !== 'string' || message.to.trim() === '') {
      throw new NotivoraError('INVALID_INPUT', 'AuthVora mail requires to.')
    }
    const subjectId = options.subjectIdFor?.(message)?.trim() || message.to
    await options.notifications.send({
      idempotencyKey: authvoraIdempotencyKey(message),
      to: {
        subjectId,
        email: message.to,
        ...(message.locale ? { locale: message.locale } : {}),
      },
      category: authvoraCategory(message.type),
      channels: ['email'],
      template: message.type,
      data: {
        appName: options.appName,
        actionUrl: authvoraActionUrl(options.publicBaseUrl, message),
        tenantName: text(message.data.tenantName),
        firstName: firstNameOf(message.data.firstName),
        code: text(message.data.token),
        newEmail: text(message.data.newEmail),
      },
    })
  }
}
