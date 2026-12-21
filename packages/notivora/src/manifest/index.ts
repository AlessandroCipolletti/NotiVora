import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PACKAGE_VERSION } from '../version.js'

export { PACKAGE_VERSION }

export type CapabilityManifest = {
  name: string
  version: string
  sdkType: string
  hostedControlPlane: string
  providerLiveSuite?: string
  features: Record<string, { status: string; tested: boolean }>
  presets?: Record<string, { tested: boolean }>
  providerLive?: Record<string, string>
  notes?: string[]
}

/** Reads `capabilities.json` next to the package. Does not call the network. */
export function readManifest(): CapabilityManifest {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const file = path.join(here, '../../capabilities.json')
  return JSON.parse(readFileSync(file, 'utf8')) as CapabilityManifest
}
