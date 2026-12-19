export interface AuthenticateResult {
  subjectId: string
  tenantId?: string
  role?: 'owner' | 'member'
  configureScope?: 'install' | 'tenant'
}

export type Authenticate = (
  request: Request,
) => AuthenticateResult | null | Promise<AuthenticateResult | null>
