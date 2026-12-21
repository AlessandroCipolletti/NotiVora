import { NotivoraError } from '../errors.js'
import { EMAIL_GROUP_IDS } from '../features/ids.js'
import { METHOD_OWNERS, type ClientMethod } from '../features/owners.js'
import {
  FEATURE_PRESETS,
  resolveFeatureSelection,
  type FeatureId,
  type FeaturePresetName,
} from '../features/registry.js'
import { FeatureSelectionError } from '../features/selection.js'
import { runDoctor, type DoctorReport } from '../doctor.js'
import { createRuntimeConfig, type RuntimeConfigApi } from '../runtime/config.js'
import { resolveEffectiveFeatures } from '../runtime/secrets.js'
import { migrate, migrateStatus, type MigrateStatus } from '../storage/migrate.js'
import type { Clock } from '../clock.js'
import { dispatchDue, type DispatchResult } from '../send/dispatch.js'
import { sendNotification } from '../send/send.js'
import type { SendInput, SendResult, TransportAdapter } from '../send/types.js'
import { createInbox, type InboxApi } from '../inbox.js'
import { createEndpoints, isEndpointsEnabled, type EndpointsApi } from '../endpoints.js'
import {
  applyUnsubscribe,
  createPreferences,
  type PreferenceRow,
  type PreferencesApi,
} from '../preferences.js'
import { bindTemplates } from '../template-store.js'
import { defineTemplates, type TemplateRegistry } from '../templates.js'
import { createDeliveryTransport } from '../channels/transport.js'
import { type FetchLike, type ResendCredentials } from '../channels/resend.js'
import { handleResendWebhook, isResendWebhookEnabled, type ResendWebhookResult } from '../channels/resend-webhook.js'
import { handleTwilioWebhook, isTwilioWebhookEnabled, type TwilioWebhookResult } from '../channels/twilio-webhook.js'
import type { SmtpCredentials, SmtpSocketFactory } from '../channels/smtp.js'
import type { BrevoCredentials } from '../channels/brevo.js'
import type { SesCredentials, SesSendClient } from '../channels/ses.js'
import { handleSesWebhook, isSesWebhookEnabled, type SesWebhookResult } from '../channels/ses-webhook.js'
import type { SnsVerifier } from '../channels/sns-signature.js'
import type { TwilioSmsCredentials } from '../channels/twilio-sms.js'
import type { TwilioWhatsAppCredentials } from '../channels/twilio-whatsapp.js'
import { fetchInboundMedia, type MediaFetchResult } from '../media.js'
import type { VonageSmsCredentials } from '../channels/vonage-sms.js'
import { handleVonageWebhook, isVonageWebhookEnabled, type VonageWebhookResult } from '../channels/vonage-webhook.js'
import { handleSlackWebhook, isSlackWebhookEnabled, type SlackWebhookResult } from '../channels/slack-webhook.js'
import { handleDiscordWebhook, isDiscordWebhookEnabled, type DiscordWebhookResult } from '../channels/discord-webhook.js'
import type { TelegramCredentials } from '../channels/telegram.js'
import type { VapidCredentials } from '../channels/web-push.js'
import {
  createPushSubscriptions,
  isWebPushEnabled,
  type PushSubscriptionsApi,
} from '../push-subscriptions.js'
import { handleTelegramWebhook, isTelegramWebhookEnabled, type TelegramWebhookResult } from '../channels/telegram-webhook.js'
import { createLinks, type LinksApi } from '../links.js'
import { consumeAction, isActionsEnabled, type ActionEvent, type OnAction } from '../actions.js'
import { isRepliesEnabled, replyToInbox, type OnReply, type ReplyEvent } from '../replies.js'
import { attachMediaFetch } from '../reply-event.js'
import { normalizeRoutingConfig, type RoutingConfig } from '../routing.js'
import {
  normalizeAudiencesConfig,
  type AudiencesConfig,
  type ResolveRecipient,
  type ResolveTenantRecipients,
} from '../audiences.js'
import { revokeUndelivered } from '../revoke.js'
import { holdSharedDriver, unholdSharedDriver, usesSharedDriver } from '../storage/shared.js'
import { DEFAULT_AUTO_MIGRATE } from './defaults.js'

export interface CreateNotivoraConfig<
  F extends string | readonly string[] | undefined = string | readonly string[] | undefined,
> {
  databaseUrl: string
  features?: F
  templates?: TemplateRegistry
  unsubscribeSecret?: string
  unsubscribeBaseUrl?: string
  httpPrefix?: string
  fetch?: FetchLike
  smtpSocketFactory?: SmtpSocketFactory
  sesClient?: SesSendClient
  routing?: RoutingConfig
  resolveRecipient?: ResolveRecipient
  resolveTenantRecipients?: ResolveTenantRecipients
  audiences?: AudiencesConfig
  autoMigrate?: boolean
  runtimeConfig?: boolean
  publicBaseUrl?: string
  onAction?: OnAction
  onReply?: OnReply
}

export interface CreateNotivoraInternalConfig<
  F extends string | readonly string[] | undefined = string | readonly string[] | undefined,
> extends CreateNotivoraConfig<F> {
  transport?: TransportAdapter
  clock?: Clock
  resendFallback?: Partial<ResendCredentials>
  resendIncludeEnv?: boolean
  smtpFallback?: Partial<SmtpCredentials>
  smtpIncludeEnv?: boolean
  brevoFallback?: Partial<BrevoCredentials>
  brevoIncludeEnv?: boolean
  sesFallback?: Partial<SesCredentials>
  sesIncludeEnv?: boolean
  snsVerifier?: SnsVerifier
  twilioFallback?: Partial<TwilioSmsCredentials>
  twilioIncludeEnv?: boolean
  whatsappFallback?: Partial<TwilioWhatsAppCredentials>
  whatsappIncludeEnv?: boolean
  vonageFallback?: Partial<VonageSmsCredentials>
  vonageIncludeEnv?: boolean
  slackSigningSecret?: string
  slackIncludeEnv?: boolean
  discordPublicKey?: string
  discordIncludeEnv?: boolean
  telegramFallback?: Partial<TelegramCredentials>
  telegramIncludeEnv?: boolean
  vapidFallback?: Partial<VapidCredentials>
  vapidIncludeEnv?: boolean
  actionSecret?: string
  actionIncludeEnv?: boolean
}

export interface NotivoraClient {
  features: FeatureId[]
  config: RuntimeConfigApi
  migrate(): Promise<MigrateStatus>
  migrateStatus(): Promise<MigrateStatus>
  doctor(): Promise<DoctorReport>
  send(input: SendInput): Promise<SendResult>
  dispatch(): Promise<DispatchResult>
  revokeUndelivered(input: { tenantId: string; subjectId: string }): Promise<{ cancelled: number }>
  inbox: InboxApi
  inboxEnabled(tenantId?: string): Promise<boolean>
  endpoints: EndpointsApi
  endpointsEnabled(tenantId?: string): Promise<boolean>
  pushSubscriptions: PushSubscriptionsApi
  webPushEnabled(tenantId?: string): Promise<boolean>
  preferences: PreferencesApi
  preferencesEnabled(tenantId?: string): Promise<boolean>
  unsubscribe(token: string): Promise<PreferenceRow>
  resendWebhookEnabled(): Promise<boolean>
  handleResendWebhook(input: { rawBody: string; headers: Headers; tenantId?: string }): Promise<ResendWebhookResult>
  sesWebhookEnabled(): Promise<boolean>
  handleSesWebhook(input: { rawBody: string; headers: Headers; tenantId?: string }): Promise<SesWebhookResult>
  twilioWebhookEnabled(): Promise<boolean>
  handleTwilioWebhook(input: { url: string; rawBody: string; headers: Headers; tenantId?: string }): Promise<TwilioWebhookResult>
  vonageWebhookEnabled(): Promise<boolean>
  handleVonageWebhook(input: { rawBody: string; headers: Headers; tenantId?: string }): Promise<VonageWebhookResult>
  slackWebhookEnabled(): Promise<boolean>
  handleSlackWebhook(input: { rawBody: string; headers: Headers; tenantId?: string }): Promise<SlackWebhookResult>
  discordWebhookEnabled(): Promise<boolean>
  handleDiscordWebhook(input: { rawBody: string; headers: Headers; tenantId?: string }): Promise<DiscordWebhookResult>
  links: LinksApi
  telegramWebhookEnabled(): Promise<boolean>
  handleTelegramWebhook(input: { rawBody: string; headers: Headers; tenantId?: string }): Promise<TelegramWebhookResult>
  consumeAction(token: string): Promise<ActionEvent>
  actionsEnabled(tenantId?: string): Promise<boolean>
  replyInbox(input: {
    deliveryId: string
    subjectId: string
    tenantId?: string
    text?: unknown
    audio?: unknown
  }): Promise<ReplyEvent>
  repliesEnabled(tenantId?: string): Promise<boolean>
  media: {
    fetch(inboundId: string): Promise<MediaFetchResult>
  }
  close(): Promise<void>
}

type Trim<S extends string> = S extends ` ${infer Rest}` ? Trim<Rest> : S extends `${infer Rest} ` ? Trim<Rest> : S

type SplitComma<S extends string> = S extends `${infer Head},${infer Tail}` ? Trim<Head> | SplitComma<Tail> : Trim<S>

type ExpandToken<T extends string> = T extends FeaturePresetName
  ? (typeof FEATURE_PRESETS)[T][number]
  : T extends FeatureId
    ? T
    : never

type SelectedIds<F> = F extends string
  ? ExpandToken<SplitComma<F>>
  : F extends readonly (infer Item)[]
    ? Item extends string
      ? ExpandToken<SplitComma<Item>>
      : never
    : never

type IsWideSelection<F> = [F] extends [undefined]
  ? true
  : string extends F
    ? true
    : F extends string
      ? false
      : F extends readonly string[]
        ? string extends F[number]
          ? true
          : false
        : true

type MethodEnabled<F, Owner extends string> = Owner extends 'core' ? true : Owner extends SelectedIds<F> ? true : false

type TemplatesSelected<F> = 'templates' extends SelectedIds<F> ? true : false

export type SendInputFor<F, _Runtime extends boolean = true> = IsWideSelection<F> extends true
  ? SendInput
  : TemplatesSelected<F> extends true
    ? SendInput
    : Omit<SendInput, 'template'> & { template?: never }

type NarrowedMethods<F> = {
  [M in ClientMethod as MethodEnabled<F, (typeof METHOD_OWNERS)[M]> extends true ? M : never]: M extends 'send'
    ? (input: SendInputFor<F, false>) => Promise<SendResult>
    : NotivoraClient[M]
}

export type NotivoraClientFor<F, Runtime extends boolean = true> = Runtime extends false
  ? IsWideSelection<F> extends true
    ? NotivoraClient
    : NarrowedMethods<F> & Pick<NotivoraClient, 'features' | 'config'>
  : IsWideSelection<F> extends true
    ? NotivoraClient
    : TemplatesSelected<F> extends true
      ? NotivoraClient
      : Omit<NotivoraClient, 'send'> & { send(input: SendInputFor<F, true>): Promise<SendResult> }

function wrapDatabaseCalls<T>(value: T, hold: () => Promise<void>): T {
  if (typeof value === 'function') {
    return (async (...args: unknown[]) => {
      await hold()
      return (value as (...inner: unknown[]) => unknown)(...args)
    }) as T
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  return new Proxy(value as object, {
    get(target, property, receiver) {
      const inner = Reflect.get(target, property, receiver)
      if (typeof inner !== 'function') return inner
      return async (...args: unknown[]) => {
        await hold()
        return inner.apply(target, args)
      }
    },
  }) as T
}

function selectedFeatures(config: CreateNotivoraConfig): FeatureId[] {
  const features = config.features ?? process.env.NOTIVORA_FEATURES
  return resolveFeatureSelection(features)
}

function assertEmailGroup(features: readonly FeatureId[]): void {
  const email = features.filter((id) => (EMAIL_GROUP_IDS as readonly string[]).includes(id))
  if (email.length > 1) {
    throw new FeatureSelectionError(
      'PROVIDER_GROUP_CONFLICT',
      `Select at most one email provider. Conflicting ids: ${email.join(', ')}. Set NOTIVORA_FEATURES to one of those ids, not both.`,
    )
  }
}

function defaultTransport(config: CreateNotivoraInternalConfig, features: FeatureId[]): TransportAdapter | undefined {
  if (config.transport) return config.transport
  return createDeliveryTransport({
    databaseUrl: config.databaseUrl,
    installFeatures: features,
    fetch: config.fetch,
    resendFallback: config.resendFallback,
    resendIncludeEnv: config.resendIncludeEnv,
    smtpConnect: config.smtpSocketFactory,
    smtpFallback: config.smtpFallback,
    smtpIncludeEnv: config.smtpIncludeEnv,
    brevoFallback: config.brevoFallback,
    brevoIncludeEnv: config.brevoIncludeEnv,
    sesClient: config.sesClient,
    sesFallback: config.sesFallback,
    sesIncludeEnv: config.sesIncludeEnv,
    twilioFallback: config.twilioFallback,
    twilioIncludeEnv: config.twilioIncludeEnv,
    whatsappFallback: config.whatsappFallback,
    whatsappIncludeEnv: config.whatsappIncludeEnv,
    now: config.clock ? () => config.clock!.now().toISOString() : undefined,
    vonageFallback: config.vonageFallback,
    vonageIncludeEnv: config.vonageIncludeEnv,
    telegramFallback: config.telegramFallback,
    telegramIncludeEnv: config.telegramIncludeEnv,
    vapidFallback: config.vapidFallback,
    vapidIncludeEnv: config.vapidIncludeEnv,
  })
}

export function createNotivora<
  const F extends string | readonly string[] | undefined = undefined,
  const Runtime extends boolean = true,
>(config: CreateNotivoraConfig<F> & { runtimeConfig?: Runtime }): NotivoraClientFor<F, Runtime> {
  return createNotivoraWithOptions(config)
}

export function createNotivoraWithOptions<
  const F extends string | readonly string[] | undefined = undefined,
  const Runtime extends boolean = true,
>(config: CreateNotivoraInternalConfig<F> & { runtimeConfig?: Runtime }): NotivoraClientFor<F, Runtime> {
  const features = selectedFeatures(config)
  assertEmailGroup(features)
  const templates: TemplateRegistry = { ...(config.templates ?? {}) }
  if (config.templates) defineTemplates(config.templates)
  const routing = normalizeRoutingConfig(config.routing)
  const audiences = normalizeAudiencesConfig(config.audiences)
  const transport = defaultTransport(config, features)
  const autoMigrate = config.autoMigrate ?? DEFAULT_AUTO_MIGRATE
  const runtimeConfig = config.runtimeConfig ?? true
  const publicBaseUrl = config.publicBaseUrl ?? process.env.NOTIVORA_PUBLIC_BASE_URL
  const httpPrefix = config.httpPrefix
  const onReply: OnReply | undefined = config.onReply
    ? async (event) => {
        await config.onReply?.(
          attachMediaFetch(event, (inboundId) =>
            fetchInboundMedia({
              databaseUrl: config.databaseUrl,
              installFeatures: features,
              inboundId,
              fetch: config.fetch,
              fallback: config.whatsappFallback,
              includeEnv: config.whatsappIncludeEnv,
            }),
          ),
        )
      }
    : undefined
  const runtime = createRuntimeConfig({
    databaseUrl: config.databaseUrl,
    installFeatures: features,
    publicBaseUrl,
    httpPrefix,
  })
  const inbox = createInbox({ databaseUrl: config.databaseUrl, clock: config.clock })
  const endpoints = createEndpoints({
    databaseUrl: config.databaseUrl,
    installFeatures: features,
    clock: config.clock,
  })
  const pushSubscriptions = createPushSubscriptions({
    databaseUrl: config.databaseUrl,
    installFeatures: features,
    clock: config.clock,
  })
  const links = createLinks({
    databaseUrl: config.databaseUrl,
    installFeatures: features,
    clock: config.clock,
    telegramFallback: config.telegramFallback,
    telegramIncludeEnv: config.telegramIncludeEnv,
  })
  const preferences = createPreferences({ databaseUrl: config.databaseUrl, clock: config.clock })
  const unsubscribeSecret = config.unsubscribeSecret ?? process.env.NOTIVORA_UNSUBSCRIBE_SECRET
  const unsubscribeBaseUrl = config.unsubscribeBaseUrl ?? process.env.NOTIVORA_UNSUBSCRIBE_BASE_URL
  let driverHeld = false
  async function holdDriver(): Promise<void> {
    if (driverHeld || !usesSharedDriver(config.databaseUrl)) return
    await holdSharedDriver(config.databaseUrl)
    driverHeld = true
  }
  const client: NotivoraClient = {
    features,
    config: runtime,
    inbox,
    endpoints: {
      async list(input) {
        if (autoMigrate) await migrate({ databaseUrl: config.databaseUrl, features })
        return endpoints.list(input)
      },
      async revoke(input) {
        if (autoMigrate) await migrate({ databaseUrl: config.databaseUrl, features })
        return endpoints.revoke(input)
      },
      async register(input) {
        if (autoMigrate) await migrate({ databaseUrl: config.databaseUrl, features })
        return endpoints.register(input)
      },
    },
    links: {
      async create(input) {
        if (autoMigrate) await migrate({ databaseUrl: config.databaseUrl, features })
        return links.create(input)
      },
    },
    preferences,
    async inboxEnabled(tenantId?: string) {
      const resolved = await resolveEffectiveFeatures({
        databaseUrl: config.databaseUrl,
        installFeatures: features,
        tenantId,
      })
      return resolved.features.includes('in-app')
    },
    async endpointsEnabled(tenantId?: string) {
      return isEndpointsEnabled({
        databaseUrl: config.databaseUrl,
        installFeatures: features,
        tenantId,
      })
    },
    pushSubscriptions: {
      async put(input) {
        if (autoMigrate) await migrate({ databaseUrl: config.databaseUrl, features })
        return pushSubscriptions.put(input)
      },
      async revoke(input) {
        if (autoMigrate) await migrate({ databaseUrl: config.databaseUrl, features })
        return pushSubscriptions.revoke(input)
      },
    },
    async webPushEnabled(tenantId?: string) {
      return isWebPushEnabled({
        databaseUrl: config.databaseUrl,
        installFeatures: features,
        tenantId,
      })
    },
    async preferencesEnabled(tenantId?: string) {
      const resolved = await resolveEffectiveFeatures({
        databaseUrl: config.databaseUrl,
        installFeatures: features,
        tenantId,
      })
      return resolved.features.includes('preferences')
    },
    async unsubscribe(token: string) {
      if (autoMigrate) await migrate({ databaseUrl: config.databaseUrl, features })
      return applyUnsubscribe({
        databaseUrl: config.databaseUrl,
        secret: unsubscribeSecret,
        token,
        clock: config.clock,
      })
    },
    async resendWebhookEnabled() {
      return isResendWebhookEnabled({
        databaseUrl: config.databaseUrl,
        installFeatures: features,
      })
    },
    async handleResendWebhook(input) {
      if (autoMigrate) await migrate({ databaseUrl: config.databaseUrl, features })
      return handleResendWebhook({
        databaseUrl: config.databaseUrl,
        installFeatures: features,
        rawBody: input.rawBody,
        headers: input.headers,
        clock: config.clock,
        fallback: config.resendFallback,
        includeEnv: config.resendIncludeEnv,
        fetch: config.fetch,
        onReply,
        tenantId: input.tenantId,
      })
    },
    async sesWebhookEnabled() {
      return isSesWebhookEnabled({
        databaseUrl: config.databaseUrl,
        installFeatures: features,
      })
    },
    async handleSesWebhook(input) {
      if (autoMigrate) await migrate({ databaseUrl: config.databaseUrl, features })
      return handleSesWebhook({
        databaseUrl: config.databaseUrl,
        installFeatures: features,
        rawBody: input.rawBody,
        clock: config.clock,
        fetch: config.fetch,
        verifier: config.snsVerifier,
        sesClient: config.sesClient,
        onReply,
        tenantId: input.tenantId,
      })
    },
    async twilioWebhookEnabled() {
      return isTwilioWebhookEnabled({
        databaseUrl: config.databaseUrl,
        installFeatures: features,
      })
    },
    async handleTwilioWebhook(input) {
      if (autoMigrate) await migrate({ databaseUrl: config.databaseUrl, features })
      return handleTwilioWebhook({
        databaseUrl: config.databaseUrl,
        installFeatures: features,
        url: input.url,
        rawBody: input.rawBody,
        headers: input.headers,
        clock: config.clock,
        fallback: config.twilioFallback,
        whatsappFallback: config.whatsappFallback,
        includeEnv: config.twilioIncludeEnv ?? config.whatsappIncludeEnv,
        onReply,
        tenantId: input.tenantId,
      })
    },
    async vonageWebhookEnabled() {
      return isVonageWebhookEnabled({
        databaseUrl: config.databaseUrl,
        installFeatures: features,
      })
    },
    async handleVonageWebhook(input) {
      if (autoMigrate) await migrate({ databaseUrl: config.databaseUrl, features })
      return handleVonageWebhook({
        databaseUrl: config.databaseUrl,
        installFeatures: features,
        rawBody: input.rawBody,
        headers: input.headers,
        clock: config.clock,
        fallback: config.vonageFallback,
        includeEnv: config.vonageIncludeEnv,
        onReply,
        tenantId: input.tenantId,
      })
    },
    async slackWebhookEnabled() {
      return isSlackWebhookEnabled({
        databaseUrl: config.databaseUrl,
        installFeatures: features,
      })
    },
    async handleSlackWebhook(input) {
      if (autoMigrate) await migrate({ databaseUrl: config.databaseUrl, features })
      return handleSlackWebhook({
        databaseUrl: config.databaseUrl,
        installFeatures: features,
        rawBody: input.rawBody,
        headers: input.headers,
        clock: config.clock,
        fallback: config.slackSigningSecret,
        includeEnv: config.slackIncludeEnv,
        onReply,
        tenantId: input.tenantId,
      })
    },
    async discordWebhookEnabled() {
      return isDiscordWebhookEnabled({
        databaseUrl: config.databaseUrl,
        installFeatures: features,
      })
    },
    async handleDiscordWebhook(input) {
      if (autoMigrate) await migrate({ databaseUrl: config.databaseUrl, features })
      return handleDiscordWebhook({
        databaseUrl: config.databaseUrl,
        installFeatures: features,
        rawBody: input.rawBody,
        headers: input.headers,
        clock: config.clock,
        fallback: config.discordPublicKey,
        includeEnv: config.discordIncludeEnv,
        onReply,
        tenantId: input.tenantId,
      })
    },
    async telegramWebhookEnabled() {
      return isTelegramWebhookEnabled({
        databaseUrl: config.databaseUrl,
        installFeatures: features,
      })
    },
    async handleTelegramWebhook(input) {
      if (autoMigrate) await migrate({ databaseUrl: config.databaseUrl, features })
      return handleTelegramWebhook({
        databaseUrl: config.databaseUrl,
        installFeatures: features,
        rawBody: input.rawBody,
        headers: input.headers,
        clock: config.clock,
        fallback: config.telegramFallback,
        includeEnv: config.telegramIncludeEnv,
        onReply,
        tenantId: input.tenantId,
      })
    },
    async consumeAction(token: string) {
      if (autoMigrate) await migrate({ databaseUrl: config.databaseUrl, features })
      return consumeAction({
        databaseUrl: config.databaseUrl,
        installFeatures: features,
        token,
        clock: config.clock,
        onAction: config.onAction,
      })
    },
    async replyInbox(input) {
      if (autoMigrate) await migrate({ databaseUrl: config.databaseUrl, features })
      return replyToInbox({
        databaseUrl: config.databaseUrl,
        installFeatures: features,
        deliveryId: input.deliveryId,
        subjectId: input.subjectId,
        tenantId: input.tenantId,
        text: input.text,
        audio: input.audio,
        clock: config.clock,
        onReply,
      })
    },
    async repliesEnabled(tenantId?: string) {
      return isRepliesEnabled({
        databaseUrl: config.databaseUrl,
        installFeatures: features,
        tenantId,
      })
    },
    async actionsEnabled(tenantId?: string) {
      return isActionsEnabled({
        databaseUrl: config.databaseUrl,
        installFeatures: features,
        tenantId,
      })
    },
    async migrate() {
      return migrate({ databaseUrl: config.databaseUrl, features })
    },
    async migrateStatus() {
      if (autoMigrate) await migrate({ databaseUrl: config.databaseUrl, features })
      return migrateStatus({ databaseUrl: config.databaseUrl, features })
    },
    async doctor() {
      if (autoMigrate) await migrate({ databaseUrl: config.databaseUrl, features })
      return runDoctor({
        databaseUrl: config.databaseUrl,
        features,
        unsubscribeSecret,
        unsubscribeBaseUrl,
        resendFallback: config.resendFallback,
        resendIncludeEnv: config.resendIncludeEnv,
        smtpFallback: config.smtpFallback,
        smtpIncludeEnv: config.smtpIncludeEnv,
        brevoFallback: config.brevoFallback,
        brevoIncludeEnv: config.brevoIncludeEnv,
        sesFallback: config.sesFallback,
        sesIncludeEnv: config.sesIncludeEnv,
        twilioFallback: config.twilioFallback,
        twilioIncludeEnv: config.twilioIncludeEnv,
        whatsappFallback: config.whatsappFallback,
        whatsappIncludeEnv: config.whatsappIncludeEnv,
        vonageFallback: config.vonageFallback,
        vonageIncludeEnv: config.vonageIncludeEnv,
        telegramFallback: config.telegramFallback,
        telegramIncludeEnv: config.telegramIncludeEnv,
        vapidFallback: config.vapidFallback,
        vapidIncludeEnv: config.vapidIncludeEnv,
        inboundBaseUrl: process.env.NOTIVORA_INBOUND_BASE_URL ?? publicBaseUrl,
      })
    },
    async send(input) {
      if (autoMigrate) await migrate({ databaseUrl: config.databaseUrl, features })
      const resolved = await resolveEffectiveFeatures({
        databaseUrl: config.databaseUrl,
        installFeatures: features,
        tenantId: input.tenantId,
      })
      assertEmailGroup(resolved.features)
      return sendNotification({
        databaseUrl: config.databaseUrl,
        input,
        features: resolved.features,
        templates,
        transport,
        clock: config.clock,
        unsubscribeSecret,
        unsubscribeBaseUrl,
        httpPrefix,
        installFeatures: features,
        resendFallback: config.resendFallback,
        resendIncludeEnv: config.resendIncludeEnv,
        smtpFallback: config.smtpFallback,
        smtpIncludeEnv: config.smtpIncludeEnv,
        brevoFallback: config.brevoFallback,
        brevoIncludeEnv: config.brevoIncludeEnv,
        sesFallback: config.sesFallback,
        sesIncludeEnv: config.sesIncludeEnv,
        sesClient: config.sesClient,
        twilioFallback: config.twilioFallback,
        twilioIncludeEnv: config.twilioIncludeEnv,
        whatsappFallback: config.whatsappFallback,
        whatsappIncludeEnv: config.whatsappIncludeEnv,
        vonageFallback: config.vonageFallback,
        vonageIncludeEnv: config.vonageIncludeEnv,
        telegramFallback: config.telegramFallback,
        telegramIncludeEnv: config.telegramIncludeEnv,
        vapidFallback: config.vapidFallback,
        vapidIncludeEnv: config.vapidIncludeEnv,
        routing,
        maxRecipients: audiences.maxRecipients,
        resolveRecipient: config.resolveRecipient,
        resolveTenantRecipients: config.resolveTenantRecipients,
        actionSecret: config.actionSecret,
        actionIncludeEnv: config.actionIncludeEnv,
        publicBaseUrl,
      })
    },
    async revokeUndelivered(input) {
      if (autoMigrate) await migrate({ databaseUrl: config.databaseUrl, features })
      const resolved = await resolveEffectiveFeatures({
        databaseUrl: config.databaseUrl,
        installFeatures: features,
        tenantId: input.tenantId,
      })
      if (!resolved.features.includes('audiences')) {
        throw new NotivoraError('FEATURE_NOT_ENABLED', 'Feature "audiences" is not enabled.')
      }
      return revokeUndelivered({
        databaseUrl: config.databaseUrl,
        tenantId: input.tenantId,
        subjectId: input.subjectId,
      })
    },
    async dispatch() {
      if (autoMigrate) await migrate({ databaseUrl: config.databaseUrl, features })
      return dispatchDue({
        databaseUrl: config.databaseUrl,
        transport,
        clock: config.clock,
      })
    },
    media: {
      async fetch(inboundId: string) {
        if (autoMigrate) await migrate({ databaseUrl: config.databaseUrl, features })
        return fetchInboundMedia({
          databaseUrl: config.databaseUrl,
          installFeatures: features,
          inboundId,
          fetch: config.fetch,
          fallback: config.whatsappFallback,
          includeEnv: config.whatsappIncludeEnv,
        })
      },
    },
    async close() {
      if (!driverHeld) return
      driverHeld = false
      await unholdSharedDriver(config.databaseUrl)
    },
  }

  const proxy = new Proxy(client, {
    get(target, property, receiver) {
      if (typeof property === 'string' && property in METHOD_OWNERS) {
        const owner = METHOD_OWNERS[property as ClientMethod]
        if (runtimeConfig === false && owner !== 'core' && !features.includes(owner)) {
          throw new NotivoraError('FEATURE_NOT_ENABLED', `Feature "${owner}" is not enabled.`)
        }
      }
      const value = Reflect.get(target, property, receiver)
      if (property === 'close' || property === 'features') return value
      return wrapDatabaseCalls(value, holdDriver)
    },
  }) as NotivoraClientFor<F, Runtime>
  bindTemplates(proxy, templates)
  return proxy
}
