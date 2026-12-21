import { PACKAGE_VERSION } from '../version.js'
import { FeatureSelectionError } from '../features/selection.js'
import { isNotivoraError, NotivoraError } from '../errors.js'
import type { NotivoraClient } from '../server/create.js'
import type { Authenticate, AuthenticateResult } from './auth.js'

export { PACKAGE_VERSION }
export type { Authenticate, AuthenticateResult }

export interface NotivoraHandlerOptions {
  notifications?: NotivoraClient
  notivora?: NotivoraClient
  authenticate: Authenticate
  prefix?: string
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function errorStatus(code: string): number {
  if (code === 'UNAUTHENTICATED') return 401
  if (code === 'INBOUND_SIGNATURE_INVALID') return 401
  if (code === 'FORBIDDEN') return 403
  if (code === 'NOT_FOUND' || code === 'ACTION_NOT_FOUND') return 404
  if (code === 'ACTION_EXPIRED') return 410
  if (code === 'PROVIDER_GROUP_CONFLICT' || code === 'ACTION_ALREADY_TAKEN' || code === 'REPLY_WINDOW_EXPIRED') {
    return 409
  }
  if (code === 'PEER_MISSING') return 501
  return 400
}

function normalizePrefix(prefix?: string): string {
  const value = prefix && prefix.length > 0 ? prefix : '/notivora'
  const withSlash = value.startsWith('/') ? value : `/${value}`
  return withSlash.length > 1 && withSlash.endsWith('/') ? withSlash.slice(0, -1) : withSlash
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function decodePathSegment(value: string): string | null {
  try {
    const decoded = decodeURIComponent(value)
    return decoded.trim() === '' ? null : decoded
  } catch {
    return null
  }
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  if (request.method === 'GET' || request.method === 'HEAD' || request.method === 'DELETE') return {}
  const text = await request.text()
  if (!text) return {}
  try {
    const parsed = JSON.parse(text) as unknown
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    throw new NotivoraError('INVALID_INPUT', 'Request body must be JSON.')
  }
}

function requireInstall(auth: AuthenticateResult): Response | null {
  if (auth.configureScope !== 'install') return json(403, { code: 'FORBIDDEN' })
  return null
}

function requireTenant(auth: AuthenticateResult, tenantId: string): Response | null {
  if (auth.configureScope === 'install') return null
  if (auth.configureScope !== 'tenant' || auth.tenantId !== tenantId) return json(403, { code: 'FORBIDDEN' })
  return null
}

function secretValues(body: Record<string, unknown>): Record<string, string> | null {
  const values = body.values
  if (values === null || typeof values !== 'object' || Array.isArray(values)) return null
  return values as Record<string, string>
}

function clientOf(options: NotivoraHandlerOptions): NotivoraClient {
  const client = options.notifications ?? options.notivora
  if (!client || typeof options.authenticate !== 'function') {
    throw new Error('createNotivoraHandler requires notifications and authenticate.')
  }
  return client
}

export function createNotivoraHandler(options: NotivoraHandlerOptions): (request: Request) => Promise<Response> {
  const notifications = clientOf(options)
  const prefix = normalizePrefix(options.prefix)
  const prefixPattern = escapeRegex(prefix)
  return async (request) => {
    const url = new URL(request.url)
    const path = url.pathname
    try {
      if (request.method === 'GET' && path === `${prefix}/health`) {
        return json(200, { ok: true })
      }

      if (request.method === 'POST' && path === `${prefix}/webhooks/resend`) {
        if (!(await notifications.resendWebhookEnabled())) {
          return json(404, { code: 'NOT_FOUND' })
        }
        const rawBody = await request.text()
        const result = await notifications.handleResendWebhook({ rawBody, headers: request.headers })
        return json(result.status, result.body)
      }

      if (request.method === 'POST' && path === `${prefix}/webhooks/ses`) {
        if (!(await notifications.sesWebhookEnabled())) {
          return json(404, { code: 'NOT_FOUND' })
        }
        const rawBody = await request.text()
        const result = await notifications.handleSesWebhook({ rawBody, headers: request.headers })
        return json(result.status, result.body)
      }

      if (request.method === 'POST' && path === `${prefix}/webhooks/twilio`) {
        if (!(await notifications.twilioWebhookEnabled())) {
          return json(404, { code: 'NOT_FOUND' })
        }
        const rawBody = await request.text()
        const result = await notifications.handleTwilioWebhook({
          url: request.url,
          rawBody,
          headers: request.headers,
        })
        return json(result.status, result.body)
      }

      if (request.method === 'POST' && path === `${prefix}/webhooks/vonage`) {
        if (!(await notifications.vonageWebhookEnabled())) {
          return json(404, { code: 'NOT_FOUND' })
        }
        const rawBody = await request.text()
        const result = await notifications.handleVonageWebhook({ rawBody, headers: request.headers })
        return json(result.status, result.body)
      }

      if (request.method === 'POST' && path === `${prefix}/webhooks/slack`) {
        if (!(await notifications.slackWebhookEnabled())) {
          return json(404, { code: 'NOT_FOUND' })
        }
        const rawBody = await request.text()
        const result = await notifications.handleSlackWebhook({ rawBody, headers: request.headers })
        return json(result.status, result.body)
      }

      if (request.method === 'POST' && path === `${prefix}/webhooks/discord`) {
        if (!(await notifications.discordWebhookEnabled())) {
          return json(404, { code: 'NOT_FOUND' })
        }
        const rawBody = await request.text()
        const result = await notifications.handleDiscordWebhook({ rawBody, headers: request.headers })
        return json(result.status, result.body)
      }

      if (request.method === 'POST' && path === `${prefix}/webhooks/telegram`) {
        if (!(await notifications.telegramWebhookEnabled())) {
          return json(404, { code: 'NOT_FOUND' })
        }
        const rawBody = await request.text()
        const result = await notifications.handleTelegramWebhook({ rawBody, headers: request.headers })
        return json(result.status, result.body)
      }

      const resendTenantMatch = path.match(new RegExp(`^${prefixPattern}/webhooks/resend/([^/]+)$`))
      if (request.method === 'POST' && resendTenantMatch) {
        if (!(await notifications.resendWebhookEnabled())) {
          return json(404, { code: 'NOT_FOUND' })
        }
        const tenantId = decodePathSegment(resendTenantMatch[1] ?? '')
        if (!tenantId) return json(401, { code: 'INBOUND_SIGNATURE_INVALID' })
        const rawBody = await request.text()
        const result = await notifications.handleResendWebhook({
          rawBody,
          headers: request.headers,
          tenantId,
        })
        return json(result.status, result.body)
      }

      const sesTenantMatch = path.match(new RegExp(`^${prefixPattern}/webhooks/ses/([^/]+)$`))
      if (request.method === 'POST' && sesTenantMatch) {
        if (!(await notifications.sesWebhookEnabled())) {
          return json(404, { code: 'NOT_FOUND' })
        }
        const tenantId = decodePathSegment(sesTenantMatch[1] ?? '')
        if (!tenantId) return json(401, { code: 'INBOUND_SIGNATURE_INVALID' })
        const rawBody = await request.text()
        const result = await notifications.handleSesWebhook({
          rawBody,
          headers: request.headers,
          tenantId,
        })
        return json(result.status, result.body)
      }

      const twilioTenantMatch = path.match(new RegExp(`^${prefixPattern}/webhooks/twilio/([^/]+)$`))
      if (request.method === 'POST' && twilioTenantMatch) {
        if (!(await notifications.twilioWebhookEnabled())) {
          return json(404, { code: 'NOT_FOUND' })
        }
        const tenantId = decodePathSegment(twilioTenantMatch[1] ?? '')
        if (!tenantId) return json(401, { code: 'INBOUND_SIGNATURE_INVALID' })
        const rawBody = await request.text()
        const result = await notifications.handleTwilioWebhook({
          url: request.url,
          rawBody,
          headers: request.headers,
          tenantId,
        })
        return json(result.status, result.body)
      }

      const vonageTenantMatch = path.match(new RegExp(`^${prefixPattern}/webhooks/vonage/([^/]+)$`))
      if (request.method === 'POST' && vonageTenantMatch) {
        if (!(await notifications.vonageWebhookEnabled())) {
          return json(404, { code: 'NOT_FOUND' })
        }
        const tenantId = decodePathSegment(vonageTenantMatch[1] ?? '')
        if (!tenantId) return json(401, { code: 'INBOUND_SIGNATURE_INVALID' })
        const rawBody = await request.text()
        const result = await notifications.handleVonageWebhook({
          rawBody,
          headers: request.headers,
          tenantId,
        })
        return json(result.status, result.body)
      }

      const slackTenantMatch = path.match(new RegExp(`^${prefixPattern}/webhooks/slack/([^/]+)$`))
      if (request.method === 'POST' && slackTenantMatch) {
        if (!(await notifications.slackWebhookEnabled())) {
          return json(404, { code: 'NOT_FOUND' })
        }
        const tenantId = decodePathSegment(slackTenantMatch[1] ?? '')
        if (!tenantId) return json(401, { code: 'INBOUND_SIGNATURE_INVALID' })
        const rawBody = await request.text()
        const result = await notifications.handleSlackWebhook({
          rawBody,
          headers: request.headers,
          tenantId,
        })
        return json(result.status, result.body)
      }

      const discordTenantMatch = path.match(new RegExp(`^${prefixPattern}/webhooks/discord/([^/]+)$`))
      if (request.method === 'POST' && discordTenantMatch) {
        if (!(await notifications.discordWebhookEnabled())) {
          return json(404, { code: 'NOT_FOUND' })
        }
        const tenantId = decodePathSegment(discordTenantMatch[1] ?? '')
        if (!tenantId) return json(401, { code: 'INBOUND_SIGNATURE_INVALID' })
        const rawBody = await request.text()
        const result = await notifications.handleDiscordWebhook({
          rawBody,
          headers: request.headers,
          tenantId,
        })
        return json(result.status, result.body)
      }

      const telegramTenantMatch = path.match(new RegExp(`^${prefixPattern}/webhooks/telegram/([^/]+)$`))
      if (request.method === 'POST' && telegramTenantMatch) {
        if (!(await notifications.telegramWebhookEnabled())) {
          return json(404, { code: 'NOT_FOUND' })
        }
        const tenantId = decodePathSegment(telegramTenantMatch[1] ?? '')
        if (!tenantId) return json(401, { code: 'INBOUND_SIGNATURE_INVALID' })
        const rawBody = await request.text()
        const result = await notifications.handleTelegramWebhook({
          rawBody,
          headers: request.headers,
          tenantId,
        })
        return json(result.status, result.body)
      }

      const inboxReadMatch = path.match(new RegExp(`^${prefixPattern}/inbox/([^/]+)/read$`))
      const inboxReplyMatch = path.match(new RegExp(`^${prefixPattern}/inbox/([^/]+)/reply$`))
      const unsubscribeMatch = path.match(new RegExp(`^${prefixPattern}/unsubscribe/([^/]+)$`))
      const actionMatch = path.match(new RegExp(`^${prefixPattern}/actions/([^/]+)$`))
      const endpointMatch = path.match(new RegExp(`^${prefixPattern}/endpoints/([^/]+)$`))
      const pushDeleteMatch = path.match(new RegExp(`^${prefixPattern}/push-subscriptions/([^/]+)$`))
      const isInboxList = request.method === 'GET' && path === `${prefix}/inbox`
      const isInboxReadAll = request.method === 'POST' && path === `${prefix}/inbox/read-all`
      const isInboxRead = request.method === 'POST' && Boolean(inboxReadMatch)
      const isInboxReply = request.method === 'POST' && Boolean(inboxReplyMatch)
      const isEndpointsList = request.method === 'GET' && path === `${prefix}/endpoints`
      const isEndpointsRegister = request.method === 'POST' && path === `${prefix}/endpoints`
      const isEndpointsRevoke = request.method === 'DELETE' && Boolean(endpointMatch)
      const isEndpoints = isEndpointsList || isEndpointsRegister || isEndpointsRevoke
      const isPushPut = request.method === 'PUT' && path === `${prefix}/push-subscriptions`
      const isPushDelete = request.method === 'DELETE' && Boolean(pushDeleteMatch)
      const isPush = isPushPut || isPushDelete
      const isTelegramLink = request.method === 'POST' && path === `${prefix}/links/telegram`
      const isPreferencesGet = request.method === 'GET' && path === `${prefix}/preferences`
      const isPreferencesPut = request.method === 'PUT' && path === `${prefix}/preferences`
      const isUnsubscribe =
        (request.method === 'POST' || request.method === 'GET') && Boolean(unsubscribeMatch)
      const isAction = (request.method === 'POST' || request.method === 'GET') && Boolean(actionMatch)
      const tenantSecretMatch = path.match(new RegExp(`^${prefixPattern}/config/tenants/([^/]+)/secrets/([^/]+)$`))
      const installSecretMatch = path.match(new RegExp(`^${prefixPattern}/config/secrets/([^/]+)$`))
      const tenantMatch = path.match(new RegExp(`^${prefixPattern}/config/tenants/([^/]+)(?:/features)?$`))
      const isInstallGet = request.method === 'GET' && path === `${prefix}/config`
      const isInstallPut = request.method === 'PUT' && path === `${prefix}/config/features`
      const isInstallAvailablePut = request.method === 'PUT' && path === `${prefix}/config/available`
      const isTenantGet = request.method === 'GET' && Boolean(tenantMatch) && !path.endsWith('/features')
      const isTenantPut = request.method === 'PUT' && Boolean(tenantMatch) && path.endsWith('/features')
      const isInstallSecretPut = request.method === 'PUT' && Boolean(installSecretMatch)
      const isInstallSecretDelete = request.method === 'DELETE' && Boolean(installSecretMatch)
      const isTenantSecretPut = request.method === 'PUT' && Boolean(tenantSecretMatch)
      const isTenantSecretDelete = request.method === 'DELETE' && Boolean(tenantSecretMatch)
      const isInbox = isInboxList || isInboxReadAll || isInboxRead || isInboxReply
      const isPreferences = isPreferencesGet || isPreferencesPut

      if (isUnsubscribe) {
        const token = decodeURIComponent(unsubscribeMatch?.[1] ?? '')
        try {
          return json(200, await notifications.unsubscribe(token))
        } catch (error) {
          if (isNotivoraError(error) && error.code === 'FEATURE_NOT_ENABLED') {
            return json(404, { code: 'NOT_FOUND' })
          }
          throw error
        }
      }

      if (isAction) {
        const token = decodeURIComponent(actionMatch?.[1] ?? '')
        try {
          return json(200, await notifications.consumeAction(token))
        } catch (error) {
          if (isNotivoraError(error) && error.code === 'FEATURE_NOT_ENABLED') {
            return json(404, { code: 'NOT_FOUND' })
          }
          throw error
        }
      }

      if (isEndpoints && !(await notifications.endpointsEnabled())) {
        return json(404, { code: 'NOT_FOUND' })
      }
      if (isTelegramLink && !(await notifications.telegramWebhookEnabled())) {
        return json(404, { code: 'NOT_FOUND' })
      }
      if (isPush && !(await notifications.webPushEnabled())) {
        return json(404, { code: 'NOT_FOUND' })
      }

      if (
        !isInbox &&
        !isPreferences &&
        !isEndpoints &&
        !isPush &&
        !isTelegramLink &&
        !isInstallGet &&
        !isInstallPut &&
        !isInstallAvailablePut &&
        !isTenantGet &&
        !isTenantPut &&
        !isInstallSecretPut &&
        !isInstallSecretDelete &&
        !isTenantSecretPut &&
        !isTenantSecretDelete
      ) {
        return json(404, { code: 'NOT_FOUND' })
      }

      let auth: AuthenticateResult | null
      try {
        auth = await options.authenticate(request)
      } catch {
        return json(401, { code: 'UNAUTHENTICATED' })
      }
      if (!auth || typeof auth.subjectId !== 'string' || auth.subjectId.trim() === '') {
        return json(401, { code: 'UNAUTHENTICATED' })
      }

      if (isInbox && !(await notifications.inboxEnabled(auth.tenantId))) {
        return json(404, { code: 'NOT_FOUND' })
      }
      if (isPreferences && !(await notifications.preferencesEnabled(auth.tenantId))) {
        return json(404, { code: 'NOT_FOUND' })
      }
      if (isEndpoints && !(await notifications.endpointsEnabled(auth.tenantId))) {
        return json(404, { code: 'NOT_FOUND' })
      }
      if (isPush && !(await notifications.webPushEnabled(auth.tenantId))) {
        return json(404, { code: 'NOT_FOUND' })
      }
      if (isPushPut) {
        const body = await readBody(request)
        const keys =
          body.keys !== null && typeof body.keys === 'object' && !Array.isArray(body.keys)
            ? (body.keys as Record<string, unknown>)
            : {}
        try {
          return json(
            200,
            await notifications.pushSubscriptions.put({
              subjectId: auth.subjectId,
              tenantId: auth.tenantId,
              subscription: {
                endpoint: typeof body.endpoint === 'string' ? body.endpoint : '',
                keys: {
                  p256dh: typeof keys.p256dh === 'string' ? keys.p256dh : '',
                  auth: typeof keys.auth === 'string' ? keys.auth : '',
                },
              },
            }),
          )
        } catch (error) {
          if (isNotivoraError(error) && error.code === 'FEATURE_NOT_ENABLED') {
            return json(404, { code: 'NOT_FOUND' })
          }
          throw error
        }
      }
      if (isPushDelete) {
        const subscriptionId = decodeURIComponent(pushDeleteMatch?.[1] ?? '')
        try {
          return json(
            200,
            await notifications.pushSubscriptions.revoke({
              id: subscriptionId,
              subjectId: auth.subjectId,
              tenantId: auth.tenantId,
            }),
          )
        } catch (error) {
          if (isNotivoraError(error) && error.code === 'FEATURE_NOT_ENABLED') {
            return json(404, { code: 'NOT_FOUND' })
          }
          throw error
        }
      }
      if (isTelegramLink) {
        try {
          return json(
            200,
            await notifications.links.create({
              subjectId: auth.subjectId,
              channel: 'telegram',
              tenantId: auth.tenantId,
            }),
          )
        } catch (error) {
          if (isNotivoraError(error) && error.code === 'FEATURE_NOT_ENABLED') {
            return json(404, { code: 'NOT_FOUND' })
          }
          throw error
        }
      }

      if (isEndpointsList) {
        try {
          return json(
            200,
            await notifications.endpoints.list({
              subjectId: auth.subjectId,
              tenantId: auth.tenantId,
              role: auth.role,
            }),
          )
        } catch (error) {
          if (isNotivoraError(error) && error.code === 'FEATURE_NOT_ENABLED') {
            return json(404, { code: 'NOT_FOUND' })
          }
          throw error
        }
      }
      if (isEndpointsRegister) {
        if (auth.role !== 'owner') return json(403, { code: 'FORBIDDEN' })
        if (!auth.tenantId) {
          return json(400, { code: 'INVALID_INPUT', message: 'tenantId is required.' })
        }
        const body = await readBody(request)
        return json(
          200,
          await notifications.endpoints.register({
            tenantId: auth.tenantId,
            channel: typeof body.channel === 'string' ? body.channel : '',
            url: typeof body.url === 'string' ? body.url : '',
          }),
        )
      }
      if (isEndpointsRevoke) {
        const endpointId = decodeURIComponent(endpointMatch?.[1] ?? '')
        try {
          return json(
            200,
            await notifications.endpoints.revoke({
              id: endpointId,
              subjectId: auth.subjectId,
              tenantId: auth.tenantId,
              role: auth.role,
            }),
          )
        } catch (error) {
          if (isNotivoraError(error) && error.code === 'FEATURE_NOT_ENABLED') {
            return json(404, { code: 'NOT_FOUND' })
          }
          throw error
        }
      }

      if (isPreferencesGet) {
        return json(200, await notifications.preferences.list({ subjectId: auth.subjectId, tenantId: auth.tenantId }))
      }
      if (isPreferencesPut) {
        const body = await readBody(request)
        return json(
          200,
          await notifications.preferences.put({
            subjectId: auth.subjectId,
            tenantId: auth.tenantId,
            category: typeof body.category === 'string' ? body.category : '',
            channel: typeof body.channel === 'string' ? body.channel : '',
            state: typeof body.state === 'string' ? body.state : '',
            tenantScoped: body.tenantScoped === true,
          }),
        )
      }

      if (isInboxList) {
        return json(200, await notifications.inbox.list({ subjectId: auth.subjectId, tenantId: auth.tenantId }))
      }
      if (isInboxReadAll) {
        return json(200, await notifications.inbox.markAllRead({ subjectId: auth.subjectId, tenantId: auth.tenantId }))
      }
      if (isInboxRead) {
        const deliveryId = decodeURIComponent(inboxReadMatch?.[1] ?? '')
        return json(
          200,
          await notifications.inbox.markRead({
            deliveryId,
            subjectId: auth.subjectId,
            tenantId: auth.tenantId,
          }),
        )
      }
      if (isInboxReply) {
        if (!(await notifications.repliesEnabled(auth.tenantId))) {
          return json(404, { code: 'NOT_FOUND' })
        }
        const deliveryId = decodeURIComponent(inboxReplyMatch?.[1] ?? '')
        const body = await readBody(request)
        try {
          return json(
            200,
            await notifications.replyInbox({
              deliveryId,
              subjectId: auth.subjectId,
              tenantId: auth.tenantId,
              text: body.text,
              audio: body.audio,
            }),
          )
        } catch (error) {
          if (isNotivoraError(error) && error.code === 'FEATURE_NOT_ENABLED') {
            return json(404, { code: 'NOT_FOUND' })
          }
          throw error
        }
      }

      if (isInstallGet) {
        const denied = requireInstall(auth)
        if (denied) return denied
        return json(200, await notifications.config.get())
      }
      if (isInstallPut) {
        const denied = requireInstall(auth)
        if (denied) return denied
        const body = await readBody(request)
        const features = body.features
        if (typeof features !== 'string' && !Array.isArray(features)) {
          return json(400, { code: 'INVALID_INPUT', message: 'features is required.' })
        }
        return json(
          200,
          await notifications.config.setFeatures({
            features: features as string | string[],
            actorSubjectId: auth.subjectId,
          }),
        )
      }
      if (isInstallAvailablePut) {
        const denied = requireInstall(auth)
        if (denied) return denied
        const body = await readBody(request)
        const features = body.features
        if (typeof features !== 'string' && !Array.isArray(features)) {
          return json(400, { code: 'INVALID_INPUT', message: 'features is required.' })
        }
        return json(
          200,
          await notifications.config.setAvailableFeatures({
            features: features as string | string[],
            actorSubjectId: auth.subjectId,
          }),
        )
      }
      if (isInstallSecretPut || isInstallSecretDelete) {
        const denied = requireInstall(auth)
        if (denied) return denied
        const provider = decodeURIComponent(installSecretMatch?.[1] ?? '')
        if (isInstallSecretDelete) {
          return json(200, await notifications.config.clearSecret({ provider, actorSubjectId: auth.subjectId }))
        }
        const values = secretValues(await readBody(request))
        if (!values) return json(400, { code: 'INVALID_INPUT', message: 'values is required.' })
        return json(
          200,
          await notifications.config.setSecret({
            provider,
            values,
            actorSubjectId: auth.subjectId,
          }),
        )
      }

      if (isTenantSecretPut || isTenantSecretDelete) {
        const tenantId = decodeURIComponent(tenantSecretMatch?.[1] ?? '')
        const provider = decodeURIComponent(tenantSecretMatch?.[2] ?? '')
        const denied = requireTenant(auth, tenantId)
        if (denied) return denied
        if (isTenantSecretDelete) {
          return json(
            200,
            await notifications.config.clearSecret({ tenantId, provider, actorSubjectId: auth.subjectId }),
          )
        }
        const body = await readBody(request)
        if (typeof body.tenantId === 'string' && body.tenantId !== tenantId) {
          return json(403, { code: 'FORBIDDEN' })
        }
        const values = secretValues(body)
        if (!values) return json(400, { code: 'INVALID_INPUT', message: 'values is required.' })
        return json(
          200,
          await notifications.config.setSecret({
            tenantId,
            provider,
            values,
            actorSubjectId: auth.subjectId,
          }),
        )
      }

      const tenantId = decodeURIComponent(tenantMatch?.[1] ?? '')
      const denied = requireTenant(auth, tenantId)
      if (denied) return denied
      if (isTenantGet) return json(200, await notifications.config.get({ tenantId }))

      const body = await readBody(request)
      if (typeof body.tenantId === 'string' && body.tenantId !== tenantId) {
        return json(403, { code: 'FORBIDDEN' })
      }
      const features = body.features
      if (typeof features !== 'string' && !Array.isArray(features)) {
        return json(400, { code: 'INVALID_INPUT', message: 'features is required.' })
      }
      return json(
        200,
        await notifications.config.setFeatures({
          tenantId,
          features: features as string | string[],
          actorSubjectId: auth.subjectId,
        }),
      )
    } catch (error) {
      const code =
        error instanceof FeatureSelectionError || isNotivoraError(error)
          ? error.code
          : 'ERROR'
      const message = error instanceof Error ? error.message : String(error)
      return json(errorStatus(code), { code, message })
    }
  }
}
