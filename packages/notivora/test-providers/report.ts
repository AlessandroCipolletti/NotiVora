import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { redact } from './safety.js'

export interface ReportEntry {
  id: string
  provider: string
  status: 'passed' | 'failed' | 'skipped'
  reason?: string
  durationMs: number
  requestIds: string[]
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
    requestIds: entry.requestIds,
  }))
  mkdirSync(dirname(resolve(jsonPath)), { recursive: true })
  writeFileSync(jsonPath, `${JSON.stringify({ entries: safeEntries }, null, 2)}\n`)
  writeFileSync(markdownPath, `${markdownSummary(safeEntries)}\n`)
}

export function markdownSummary(entries: ReportEntry[]): string {
  const lines = ['# Provider live report', '', '## Results', '']
  for (const entry of entries) {
    const reason = entry.reason ? ` — ${entry.reason}` : ''
    lines.push(`- ${entry.id} ${entry.status} (${entry.durationMs}ms)${reason}`)
  }
  return lines.join('\n')
}
