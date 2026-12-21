export { PACKAGE_VERSION } from '../version.js'
export {
  createIdentitySendMail,
  toRecipient,
  IDENTITY_MAIL_TYPES,
} from '../identity-mail.js'
export type {
  IdentityMail,
  IdentityMailData,
  IdentityMailType,
  CreateIdentitySendMailOptions,
} from '../identity-mail.js'
export { NotivoraError, isNotivoraError } from '../errors.js'
export { defineTemplates } from '../templates.js'
export type {
  RenderedChannels,
  TemplateChannels,
  TemplateDefinition,
  TemplateEmail,
  TemplateEmailInline,
  TemplateEmailProvider,
  TemplateInApp,
  TemplateLocale,
  TemplateRegistry,
  TemplateSms,
  TemplateWhatsApp,
} from '../templates.js'
export type {
  SendCategory,
  SendChannel,
  SendDeliveryResult,
  SendInline,
  SendInput,
  SendRecipient,
  SendAudience,
  TenantRecipient,
  SendExpectsReply,
  SendAction,
  SendResult,
  TransportResult,
} from '../send/types.js'
export type { ActionEvent, OnAction } from '../actions.js'
export type { OnReply, ReplyEvent, ReplyMedia } from '../replies.js'
export type { MediaFetchResult } from '../media.js'
export type { PreferenceRow, PreferenceState } from '../preferences.js'
export type { EndpointView, EndpointRole, RegisterChannel } from '../endpoints.js'
export type { PushSubscriptionInput } from '../push-subscriptions.js'
export type { LinksApi } from '../links.js'
export type { RoutingConfig, RoutingMode, RoutingRule } from '../routing.js'
export {
  bindMemberRemoved,
  ownerNotice,
  actorNotice,
} from '../host-notices.js'
export type {
  MemberRemovedClient,
  OwnerNotice,
  ActorNotice,
  ActorNoticeSingle,
  ActorNoticeShared,
} from '../host-notices.js'
