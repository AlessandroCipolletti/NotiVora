import { NotivoraError } from './errors.js'

export interface TemplateEmailInline {
  subject: string
  text: string
  html?: string
}

export interface TemplateEmailProvider {
  providerTemplateId: string
}

export type TemplateEmail = TemplateEmailInline | TemplateEmailProvider

export interface TemplateInApp {
  title: string
  body: string
}

export interface TemplateSms {
  text: string
}

export interface TemplateWhatsApp {
  providerTemplate: string
  language: string
}

export interface TemplateChannels {
  email?: TemplateEmail
  inApp?: TemplateInApp
  sms?: TemplateSms
  whatsapp?: TemplateWhatsApp
}

export interface TemplateLocale {
  channels: TemplateChannels
}

export interface TemplateDefinition<Data extends Record<string, string> = Record<string, string>> {
  defaultLocale: string
  locales?: Record<string, TemplateLocale | undefined>
  data: Data
  channels: TemplateChannels
}

export type TemplateRegistry = Record<string, TemplateDefinition>

export interface RenderedChannels {
  email?: TemplateEmail
  inApp?: TemplateInApp
  sms?: TemplateSms
  whatsapp?: TemplateWhatsApp
}

const PLACEHOLDER = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function hasOwn(value: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key)
}

function mixedEmail(channel: Record<string, unknown>): boolean {
  const inline = 'subject' in channel || 'text' in channel || 'html' in channel
  return inline && 'providerTemplateId' in channel
}

function assertEmail(channel: unknown, path: string): void {
  if (!isRecord(channel)) {
    throw new NotivoraError('TEMPLATE_DATA_INVALID', `${path} must be an object.`)
  }
  if (mixedEmail(channel)) {
    throw new NotivoraError(
      'TEMPLATE_DATA_INVALID',
      `${path} cannot mix inline copy and providerTemplateId.`,
    )
  }
  if ('providerTemplateId' in channel) {
    if (typeof channel.providerTemplateId !== 'string' || channel.providerTemplateId.trim() === '') {
      throw new NotivoraError('TEMPLATE_DATA_INVALID', `${path}.providerTemplateId must be a string.`)
    }
    return
  }
  if (typeof channel.subject !== 'string' || typeof channel.text !== 'string') {
    throw new NotivoraError('TEMPLATE_DATA_INVALID', `${path} needs subject and text, or providerTemplateId.`)
  }
  if (channel.html !== undefined && typeof channel.html !== 'string') {
    throw new NotivoraError('TEMPLATE_DATA_INVALID', `${path}.html must be a string.`)
  }
}

function assertChannels(channels: unknown, path: string): void {
  if (!isRecord(channels)) {
    throw new NotivoraError('TEMPLATE_DATA_INVALID', `${path} must be an object.`)
  }
  if (channels.email !== undefined) assertEmail(channels.email, `${path}.email`)
  if (channels.inApp !== undefined) {
    if (!isRecord(channels.inApp) || typeof channels.inApp.title !== 'string' || typeof channels.inApp.body !== 'string') {
      throw new NotivoraError('TEMPLATE_DATA_INVALID', `${path}.inApp needs title and body.`)
    }
  }
  if (channels.sms !== undefined) {
    if (!isRecord(channels.sms) || typeof channels.sms.text !== 'string') {
      throw new NotivoraError('TEMPLATE_DATA_INVALID', `${path}.sms needs text.`)
    }
  }
  if (channels.whatsapp !== undefined) {
    if (
      !isRecord(channels.whatsapp) ||
      typeof channels.whatsapp.providerTemplate !== 'string' ||
      channels.whatsapp.providerTemplate.trim() === '' ||
      typeof channels.whatsapp.language !== 'string' ||
      channels.whatsapp.language.trim() === ''
    ) {
      throw new NotivoraError('TEMPLATE_DATA_INVALID', `${path}.whatsapp needs providerTemplate and language.`)
    }
  }
}

export function defineTemplates<const T extends TemplateRegistry>(templates: T): T {
  if (!isRecord(templates)) {
    throw new NotivoraError('TEMPLATE_DATA_INVALID', 'templates must be an object.')
  }
  for (const [id, definition] of Object.entries(templates)) {
    if (id.trim() === '') {
      throw new NotivoraError('TEMPLATE_DATA_INVALID', 'Template ids must be non-empty.')
    }
    if (!isRecord(definition) || typeof definition.defaultLocale !== 'string' || definition.defaultLocale.trim() === '') {
      throw new NotivoraError('TEMPLATE_DATA_INVALID', `Template "${id}" needs defaultLocale.`)
    }
    assertChannels(definition.channels, `templates.${id}.channels`)
    if (definition.locales !== undefined) {
      if (!isRecord(definition.locales)) {
        throw new NotivoraError('TEMPLATE_DATA_INVALID', `templates.${id}.locales must be an object.`)
      }
      for (const [locale, value] of Object.entries(definition.locales)) {
        if (value === undefined) continue
        if (!isRecord(value)) {
          throw new NotivoraError('TEMPLATE_DATA_INVALID', `templates.${id}.locales.${locale} must be an object.`)
        }
        assertChannels(value.channels, `templates.${id}.locales.${locale}.channels`)
      }
    }
  }
  return templates
}

function interpolate(source: string, data: Record<string, string>, html: boolean): string {
  const leftover = source.replace(PLACEHOLDER, '')
  if (/\{\{|\}\}/.test(leftover)) {
    throw new NotivoraError('TEMPLATE_DATA_INVALID', 'Unknown placeholders are not left in the output.')
  }
  return source.replace(PLACEHOLDER, (_match, name: string) => {
    if (!hasOwn(data, name) || typeof data[name] !== 'string') {
      throw new NotivoraError('TEMPLATE_DATA_INVALID', `Missing template variable "${name}".`)
    }
    return html ? escapeHtml(data[name]) : data[name]
  })
}

function renderEmail(channel: TemplateEmail, data: Record<string, string>): TemplateEmail {
  if ('providerTemplateId' in channel) {
    return { providerTemplateId: interpolate(channel.providerTemplateId, data, false) }
  }
  return {
    subject: interpolate(channel.subject, data, false),
    text: interpolate(channel.text, data, false),
    ...(channel.html !== undefined ? { html: interpolate(channel.html, data, true) } : {}),
  }
}

function channelsFor(definition: TemplateDefinition, locale: string | undefined): TemplateChannels {
  const fallback = {
    ...definition.channels,
    ...(definition.locales?.[definition.defaultLocale]?.channels ?? {}),
  }
  if (locale && definition.locales?.[locale]?.channels) {
    return { ...fallback, ...definition.locales[locale]!.channels }
  }
  return fallback
}

export function renderTemplate(options: {
  templates: TemplateRegistry | undefined
  templateId: string
  data: Record<string, string>
  locale?: string
}): { locale: string; channels: RenderedChannels } {
  const definition = options.templates?.[options.templateId]
  if (!definition) {
    throw new NotivoraError('TEMPLATE_UNKNOWN', `Unknown template "${options.templateId}".`)
  }
  const locale =
    options.locale && definition.locales?.[options.locale]?.channels ? options.locale : definition.defaultLocale
  const source = channelsFor(definition, locale === definition.defaultLocale ? undefined : locale)
  const channels: RenderedChannels = {}
  if (source.email) channels.email = renderEmail(source.email, options.data)
  if (source.inApp) {
    channels.inApp = {
      title: interpolate(source.inApp.title, options.data, false),
      body: interpolate(source.inApp.body, options.data, false),
    }
  }
  if (source.sms) channels.sms = { text: interpolate(source.sms.text, options.data, false) }
  if (source.whatsapp) {
    channels.whatsapp = {
      providerTemplate: source.whatsapp.providerTemplate,
      language: source.whatsapp.language,
    }
  }
  return { locale, channels }
}
