export interface InspectReport {
  preset: 'inbox'
  why: string
  next: string[]
  bridges: string[]
  warning: string | null
}

export const HOST_HELPERS = [
  'createIdentitySendMail',
  'bindMemberRemoved',
  'ownerNotice',
  'actorNotice',
] as const

export function inspectPackage(cwd: string): InspectReport {
  void cwd
  return {
    preset: 'inbox',
    why: 'Suggest inbox. The host chooses transactional-email, product, workspace, or interactive, and may use the listed host helpers.',
    next: ['notivora init --preset inbox --dry-run', 'notivora migrate', 'notivora doctor --json'],
    bridges: [...HOST_HELPERS],
    warning: 'Choose a preset before migrate. Preset `all` is not the suggested install.',
  }
}
