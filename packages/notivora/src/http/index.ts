import { PACKAGE_VERSION } from '../version.js'
import { FeatureSelectionError } from '../features/selection.js'
import { isNotivoraError, NotivoraError } from '../errors.js'
import type { NotivoraClient } from '../server/create.js'
import type { Authenticate, AuthenticateResult } from './auth.js'

export { PACKAGE_VERSION }
export type { Authenticate, AuthenticateResult }

export interface NotivoraHandlerOptions {
  notivora: NotivoraClient
  authenticate: Authenticate
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function errorStatus(code: string): number {
  if (code === 'UNAUTHENTICATED') return 401
  if (code === 'FORBIDDEN') return 403
  if (code === 'PROVIDER_GROUP_CONFLICT') return 409
  return 400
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
  if (auth.configureScope !== 'tenant' || auth.tenantId !== tenantId) return json(403, { code: 'FORBIDDEN' })
  return null
}

function secretValues(body: Record<string, unknown>): Record<string, string> | null {
  const values = body.values
  if (values === null || typeof values !== 'object' || Array.isArray(values)) return null
  return values as Record<string, string>
}

export function createNotivoraHandler(options: NotivoraHandlerOptions): (request: Request) => Promise<Response> {
  if (!options?.notivora || typeof options.authenticate !== 'function') {
    throw new Error('createNotivoraHandler requires notivora and authenticate.')
  }
  return async (request) => {
    const url = new URL(request.url)
    const path = url.pathname
    try {
      if (request.method === 'GET' && path === '/notivora/health') {
        return json(200, { ok: true })
      }

      const tenantSecretMatch = path.match(/^\/notivora\/config\/tenants\/([^/]+)\/secrets\/([^/]+)$/)
      const installSecretMatch = path.match(/^\/notivora\/config\/secrets\/([^/]+)$/)
      const tenantMatch = path.match(/^\/notivora\/config\/tenants\/([^/]+)(?:\/features)?$/)
      const isInstallGet = request.method === 'GET' && path === '/notivora/config'
      const isInstallPut = request.method === 'PUT' && path === '/notivora/config/features'
      const isTenantGet = request.method === 'GET' && Boolean(tenantMatch) && !path.endsWith('/features')
      const isTenantPut = request.method === 'PUT' && Boolean(tenantMatch) && path.endsWith('/features')
      const isInstallSecretPut = request.method === 'PUT' && Boolean(installSecretMatch)
      const isInstallSecretDelete = request.method === 'DELETE' && Boolean(installSecretMatch)
      const isTenantSecretPut = request.method === 'PUT' && Boolean(tenantSecretMatch)
      const isTenantSecretDelete = request.method === 'DELETE' && Boolean(tenantSecretMatch)

      if (
        !isInstallGet &&
        !isInstallPut &&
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
      if (!auth) return json(401, { code: 'UNAUTHENTICATED' })

      if (isInstallGet) {
        const denied = requireInstall(auth)
        if (denied) return denied
        return json(200, await options.notivora.config.get())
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
          await options.notivora.config.setFeatures({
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
          return json(200, await options.notivora.config.clearSecret({ provider, actorSubjectId: auth.subjectId }))
        }
        const values = secretValues(await readBody(request))
        if (!values) return json(400, { code: 'INVALID_INPUT', message: 'values is required.' })
        return json(
          200,
          await options.notivora.config.setSecret({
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
            await options.notivora.config.clearSecret({ tenantId, provider, actorSubjectId: auth.subjectId }),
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
          await options.notivora.config.setSecret({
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
      if (isTenantGet) return json(200, await options.notivora.config.get({ tenantId }))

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
        await options.notivora.config.setFeatures({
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
