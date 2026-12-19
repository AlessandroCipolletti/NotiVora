export interface AuthenticateResult {
  subjectId: string
  tenantId?: string
  role?: string
  configureScope?: 'install' | 'tenant'
}

export type Authenticate = (
  request: Request,
) => AuthenticateResult | null | Promise<AuthenticateResult | null>
