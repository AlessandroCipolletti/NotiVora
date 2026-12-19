export type SchemaDialect = 'sqlite' | 'postgres' | 'mysql'

export function splitStatements(sql: string): string[] {
  const parts: string[] = []
  let quote = false
  let start = 0
  for (let cursor = 0; cursor < sql.length; cursor += 1) {
    const char = sql[cursor]
    if (char === "'") {
      if (quote && sql[cursor + 1] === "'") {
        cursor += 1
        continue
      }
      quote = !quote
    }
    if (char === ';' && !quote) {
      const statement = sql.slice(start, cursor).trim()
      if (statement) parts.push(statement)
      start = cursor + 1
    }
  }
  const tail = sql.slice(start).trim()
  if (tail) parts.push(tail)
  return parts
}

export function bindParams(params: unknown[] = []): Array<string | number | bigint | null | Uint8Array> {
  return params.map((value) => (value === undefined ? null : value)) as Array<
    string | number | bigint | null | Uint8Array
  >
}

export function toPg(sql: string): string {
  let index = 0
  return sql.replace(/\?/g, () => {
    index += 1
    return `$${index}`
  })
}

export function normalizeRow<T>(row: unknown): T | undefined {
  if (row === undefined || row === null || typeof row !== 'object') return undefined
  const output: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(row as Record<string, unknown>)) {
    if (typeof value === 'bigint') output[key] = Number(value)
    else if (value instanceof Date) output[key] = value.toISOString()
    else output[key] = value
  }
  return output as T
}
