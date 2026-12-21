import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const composeFile = path.join(root, 'docker-compose.test.yml')

const POSTGRES_URL = 'postgres://notivora:notivora@127.0.0.1:54461/notivora'
const MYSQL_URL = 'mysql://root:notivora@127.0.0.1:13461/notivora'

function run(command: string, args: string[], env?: NodeJS.ProcessEnv): number {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: 'inherit',
    env: env ?? process.env,
  })
  if (result.error) throw result.error
  return result.status ?? 1
}

function compose(args: string[]): number {
  return run('docker', ['compose', '-f', composeFile, ...args])
}

let tornDown = false

function teardown(): void {
  if (tornDown) return
  tornDown = true
  compose(['down', '-v'])
}

function installTeardownSignals(): void {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(signal, () => {
      teardown()
      process.exit(1)
    })
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

async function waitForHealth(): Promise<void> {
  const deadline = Date.now() + 120_000
  while (Date.now() < deadline) {
    const postgres = spawnSync(
      'docker',
      ['compose', '-f', composeFile, 'exec', '-T', 'postgres', 'pg_isready', '-U', 'notivora', '-d', 'notivora'],
      { cwd: root, encoding: 'utf8' },
    )
    const mysql = spawnSync(
      'docker',
      ['compose', '-f', composeFile, 'exec', '-T', 'mysql', 'mysqladmin', 'ping', '-h', '127.0.0.1', '-uroot', '-pnotivora'],
      { cwd: root, encoding: 'utf8' },
    )
    if (postgres.status === 0 && mysql.status === 0) return
    await sleep(1000)
  }
  throw new Error('Postgres and MySQL did not become healthy in time.')
}

async function main(): Promise<number> {
  installTeardownSignals()
  const up = compose(['up', '-d', '--wait'])
  if (up !== 0) {
    teardown()
    return up
  }
  try {
    await waitForHealth()
    return run('pnpm', ['test'], {
      ...process.env,
      NOTIVORA_POSTGRES_URL: POSTGRES_URL,
      NOTIVORA_MYSQL_URL: MYSQL_URL,
      NOTIVORA_REQUIRE_EXTERNAL_DB: '1',
    })
  } finally {
    teardown()
  }
}

try {
  process.exitCode = await main()
} catch (error) {
  teardown()
  const message = error instanceof Error ? error.message : String(error)
  process.stderr.write(`\ntest-docker: ${message}\n`)
  process.exitCode = 1
}
