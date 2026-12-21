import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { redact } from './safety.js'

export interface ReportParity {
  fake: 'passed' | 'failed'
  live: 'passed' | 'failed'
}

export interface ReportEntry {
  id: string
  provider: string
  status: 'passed' | 'failed' | 'skipped'
  reason?: string
  durationMs: number
  requestIds: string[]
  parity?: ReportParity
}

export function writeReport(path: string, entries: ReportEntry[], secrets: readonly string[]): void {
  const jsonPath = path.endsWith('.md') ? path.replace(/\.md$/, '.json') : path.endsWith('.json') ? path : `${path}.json`
  const markdownPath = jsonPath.replace(/\.json$/, '.md')
  const safeEntries = entries.map((entry) => ({
    id: entry.id,
    provider: entry.provider,
    status: entry.status,
    ...(entry.reason ? { reason: redact(entry.reason, secrets) } : {}),
    durationMs: entry.durationMs,
    requestIds: entry.requestIds.map((id) => redact(id, secrets)),
    ...(entry.parity ? { parity: entry.parity } : {}),
  }))
  mkdirSync(dirname(resolve(jsonPath)), { recursive: true })
  writeFileSync(jsonPath, `${JSON.stringify({ entries: safeEntries }, null, 2)}\n`)
  writeFileSync(markdownPath, `${markdownSummary(safeEntries)}\n`)
}

export function markdownSummary(entries: ReportEntry[]): string {
  const lines = ['# Provider live report', '']
  const parity = entries.filter((entry) => entry.parity)
  if (parity.length > 0) {
    lines.push('## Fake and live parity', '')
    for (const entry of parity) {
      lines.push(`- ${entry.id} fake ${entry.parity?.fake}, live ${entry.parity?.live}`)
    }
    lines.push('')
  }
  lines.push('## Results', '')
  for (const entry of entries) {
    const reason = entry.reason ? ` — ${entry.reason}` : ''
    lines.push(`- ${entry.id} ${entry.status} (${entry.durationMs}ms)${reason}`)
  }
  return lines.join('\n')
}
