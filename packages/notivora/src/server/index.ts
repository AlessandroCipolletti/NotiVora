import { PACKAGE_VERSION } from '../version.js'

export { PACKAGE_VERSION }
export { createNotivora } from './create.js'
export {
  createAuthvoraSendMail,
  toNotivoraRecipient,
  AUTHVORA_MAIL_TYPES,
} from '../authvora-mail.js'
export type {
  AuthvoraMail,
  AuthvoraMailData,
  AuthvoraMailType,
  CreateAuthvoraSendMailOptions,
} from '../authvora-mail.js'
export type { CreateNotivoraConfig, NotivoraClient, NotivoraClientFor, SendInputFor } from './create.js'
export type { DoctorReport } from '../doctor.js'
export type { FetchLike } from '../channels/resend.js'
export type { ResendWebhookResult } from '../channels/resend-webhook.js'
export type { TwilioWebhookResult } from '../channels/twilio-webhook.js'
export type { MediaFetchResult } from '../media.js'
export type { SmtpSocket, SmtpSocketFactory } from '../channels/smtp.js'
export { defineTemplates } from '../templates.js'
export type {
  TemplateChannels,
  TemplateDefinition,
  TemplateEmail,
  TemplateRegistry,
} from '../templates.js'
export type { ConfigGetResult, RuntimeConfigApi } from '../runtime/config.js'
export { resolveProviderCredentials } from '../runtime/secrets.js'
export type { ProviderStatus } from '../runtime/secrets.js'
export { migrate, migrateStatus } from '../storage/migrate.js'
export type { MigrateOptions, MigrateStatus } from '../storage/migrate.js'
export { FeatureSelectionError, resolveAvailableSelection, resolveFeatureSelection } from '../features/registry.js'
export { NotivoraError, isNotivoraError } from '../errors.js'
export { DEFAULT_AUTO_MIGRATE } from './defaults.js'
export type {
  SendInput,
  SendResult,
  SendChannel,
  SendCategory,
  SendRecipient,
  SendAudience,
  TenantRecipient,
  SendExpectsReply,
  SendAction,
} from '../send/types.js'
export type { ActionEvent, OnAction } from '../actions.js'
export type { OnReply, ReplyEvent, ReplyMedia } from '../replies.js'
export type { AudiencesConfig, ResolveRecipient, ResolveTenantRecipients } from '../audiences.js'
export type { RoutingConfig, RoutingMode, RoutingRule } from '../routing.js'
export type { DispatchResult } from '../send/dispatch.js'
export type { PreferenceRow, PreferencesApi, PreferenceState } from '../preferences.js'
export type { EndpointView, EndpointsApi, EndpointRole, RegisterChannel } from '../endpoints.js'
export type { PushSubscriptionsApi, PushSubscriptionInput } from '../push-subscriptions.js'
export type { LinksApi } from '../links.js'
export {
  bindAuthvoraMemberRemoved,
  payvoraOwnerNotice,
  actorNotice,
} from '../sibling-notices.js'
export type {
  AuthvoraMemberRemovedClient,
  PayvoraOwnerNotice,
  ActorNotice,
  ActorNoticeSingle,
  ActorNoticeShared,
} from '../sibling-notices.js'
