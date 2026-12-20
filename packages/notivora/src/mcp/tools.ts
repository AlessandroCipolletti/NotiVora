import { runDoctor, type DoctorReport } from '../doctor.js'
import { featureListReport } from '../features/list.js'
import { readManifest } from '../manifest/index.js'
import { MCP_TOOL_NAMES } from './peer.js'
import { scrubSecrets } from './redact.js'

export const MCP_TOOL_DESCRIPTIONS = {
  manifest_lookup: 'Return the NotiVora capability manifest. Does not send a notification.',
  doctor: 'Return the local doctor report. Does not send a notification and does not print secrets.',
  feature_lookup: 'Return the feature catalog. Does not send a notification.',
} as const

export type McpDoctor = () => Promise<DoctorReport | Record<string, unknown>>

export type McpToolOptions = {
  env?: NodeJS.ProcessEnv
  doctor?: McpDoctor
}

function textResult(text: string): { content: Array<{ type: 'text'; text: string }> } {
  return { content: [{ type: 'text', text }] }
}

async function defaultDoctor(env: NodeJS.ProcessEnv): Promise<DoctorReport> {
  return runDoctor({
    databaseUrl: env.NOTIVORA_DATABASE_URL,
    features: env.NOTIVORA_FEATURES,
  })
}

/** Call one diagnostic tool. Does not send a notification. */
export async function callMcpTool(
  name: string,
  args: Record<string, unknown> = {},
  options: McpToolOptions = {},
): Promise<{ content: Array<{ type: 'text'; text: string }> }> {
  const env = options.env ?? process.env
  if (name === 'manifest_lookup') {
    return textResult(scrubSecrets(JSON.stringify(readManifest()), env))
  }
  if (name === 'doctor') {
    const report = options.doctor ? await options.doctor() : await defaultDoctor(env)
    return textResult(scrubSecrets(JSON.stringify(report), env))
  }
  if (name === 'feature_lookup') {
    const report = featureListReport(typeof env.NOTIVORA_FEATURES === 'string' ? env.NOTIVORA_FEATURES : undefined)
    const featureId = typeof args.featureId === 'string' ? args.featureId : undefined
    const body = featureId
      ? (report.features.find((feature) => feature.id === featureId) ?? { featureId, code: 'UNKNOWN_FEATURE' })
      : report
    return textResult(scrubSecrets(JSON.stringify(body), env))
  }
  return textResult(JSON.stringify({ code: 'UNKNOWN_TOOL', tools: MCP_TOOL_NAMES }))
}
