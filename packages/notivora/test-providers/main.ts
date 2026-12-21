import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseFlags, runSuite } from './run.js'
import { collectSecrets, loadEnvFile, redact } from './safety.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const envPath = resolve(root, '.env')
if (existsSync(envPath)) {
  loadEnvFile(readFileSync(envPath, 'utf8'), process.env)
}
// The suite never reads .env.release.local.

try {
  const flags = parseFlags(process.argv.slice(2))
  const code = await runSuite(flags)
  process.exit(code)
} catch (error) {
  const message = error instanceof Error ? error.message : 'Provider live suite failed'
  console.error(redact(message, collectSecrets(process.env)))
  process.exit(1)
}
