import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import {
  NPM_PACKAGE_NAME,
  ReleaseError,
  SDK_DIR,
  VERSION_FILES,
  createTempNpmrc,
  distTagFor,
  formatDate,
  readPackageVersion,
  resolveNpmToken,
  resolveTargetVersion,
  rewriteChangelog,
  rewriteVersionFile,
  scrubSecrets,
  stripSecretEnv,
  verifyPackFiles,
  type TempNpmrc,
} from './release-lib.ts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkgDir = path.join(root, SDK_DIR)
const pkgJsonPath = path.join(pkgDir, 'package.json')
const changelogPath = path.join(root, 'CHANGELOG.md')
const tokenFile = path.join(root, '.env.release.local')
const releaseBranch = 'main'

const usage = `Usage: pnpm release <patch|minor|major|prerelease|rc|X.Y.Z>
       pnpm release:dry <patch|minor|major|prerelease|rc|X.Y.Z>

Set NPM_TOKEN, or put it in .env.release.local. Set NPM_OTP if the account needs a one-time code.`

const args = process.argv.slice(2)
const dry = args.includes('--dry-run')
const positional = args.filter((arg) => !arg.startsWith('--'))

let secrets: string[] = []
let npmrc: TempNpmrc | undefined

function log(message: string): void {
  process.stdout.write(`${scrubSecrets(message, secrets)}\n`)
}

function step(message: string): void {
  log(`\n==> ${message}`)
}

function cleanup(): void {
  npmrc?.cleanup()
}

interface RunOptions {
  cwd?: string
  capture?: boolean
  allowFailure?: boolean
  env?: NodeJS.ProcessEnv
}

interface RunResult {
  status: number
  stdout: string
  stderr: string
}

function cleanEnv(): NodeJS.ProcessEnv {
  return stripSecretEnv(process.env)
}

function run(command: string, cmdArgs: string[], opts: RunOptions = {}): RunResult {
  const result = spawnSync(command, cmdArgs, {
    cwd: opts.cwd ?? root,
    env: opts.env ?? cleanEnv(),
    encoding: 'utf8',
    stdio: opts.capture ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'inherit', 'inherit'],
    maxBuffer: 64 * 1024 * 1024,
  })
  const stdout = scrubSecrets(result.stdout ?? '', secrets)
  const stderr = scrubSecrets(result.stderr ?? '', secrets)
  const status = result.status ?? 1
  if (result.error) {
    throw new ReleaseError(`Could not run "${command}": ${scrubSecrets(result.error.message, secrets)}`)
  }
  if (status !== 0 && !opts.allowFailure) {
    const shown = [command, ...cmdArgs].join(' ')
    throw new ReleaseError(
      `Command failed (exit ${status}): ${scrubSecrets(shown, secrets)}${stderr.trim() ? `\n${stderr.trim()}` : ''}`,
    )
  }
  return { status, stdout, stderr }
}

function git(gitArgs: string[], opts: RunOptions = {}): string {
  return run('git', gitArgs, { capture: true, ...opts }).stdout.trim()
}

function checkGit(): string {
  step(`Check git: clean tree, ${releaseBranch}, in sync with origin`)
  const status = git(['status', '--porcelain'])
  if (status !== '') {
    throw new ReleaseError(`The git tree is not clean. Commit or stash first:\n${status}`)
  }
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD'])
  if (branch !== releaseBranch) {
    throw new ReleaseError(`Releases run from ${releaseBranch}, but you are on "${branch}".`)
  }
  run('git', ['fetch', '--quiet', 'origin', releaseBranch, '--tags'], { capture: true, allowFailure: true })
  const head = git(['rev-parse', 'HEAD'])
  const remote = run('git', ['rev-parse', `origin/${releaseBranch}`], { capture: true, allowFailure: true })
  if (remote.status === 0 && head !== remote.stdout.trim()) {
    const counts = git(['rev-list', '--left-right', '--count', `HEAD...origin/${releaseBranch}`])
    const [ahead = '0', behind = '0'] = counts.split(/\s+/)
    throw new ReleaseError(
      `${releaseBranch} is not in sync with origin/${releaseBranch} (${ahead} ahead, ${behind} behind).`,
    )
  }
  log(`${releaseBranch} is clean and at ${head.slice(0, 7)}.`)
  return head
}

function loadToken(): void {
  step('Load the npm token')
  let fileText: string | undefined
  if (existsSync(tokenFile)) {
    const mode = statSync(tokenFile).mode & 0o777
    if ((mode & 0o077) !== 0) {
      log(`warning: .env.release.local is readable by other users (mode ${mode.toString(8)}). Run chmod 600 .env.release.local.`)
    }
    fileText = readFileSync(tokenFile, 'utf8')
  }
  const { token, source } = resolveNpmToken(process.env, fileText)
  const otp = process.env.NPM_OTP?.trim()
  secrets = [token, otp].filter((value): value is string => Boolean(value))
  if (!token) {
    if (!dry) {
      throw new ReleaseError('No npm token. Set NPM_TOKEN or put NPM_TOKEN=... in .env.release.local.')
    }
    log('No NPM_TOKEN found. Continuing: the dry run does not need one.')
  } else {
    log(source === 'env' ? 'Token loaded from NPM_TOKEN.' : 'Token loaded from .env.release.local.')
  }
  if (otp) log('NPM_OTP is set and will be passed to npm publish.')
  npmrc = createTempNpmrc(token)
}

function npmEnv(): NodeJS.ProcessEnv {
  if (!npmrc) throw new ReleaseError('Internal error: temporary npmrc missing.')
  return { ...cleanEnv(), NPM_CONFIG_USERCONFIG: npmrc.path }
}

function npm(npmArgs: string[], opts: RunOptions = {}): RunResult {
  if (!npmrc) throw new ReleaseError('Internal error: temporary npmrc missing.')
  return run('npm', [...npmArgs, '--userconfig', npmrc.path], {
    env: npmEnv(),
    ...opts,
  })
}

function checkNotPublished(version: string, hasToken: boolean): void {
  step(`Check ${version} is not on the registry`)
  const view = npm([`view`, `${NPM_PACKAGE_NAME}@${version}`, 'version'], {
    capture: true,
    allowFailure: true,
  })
  if (view.status === 0 && view.stdout.trim() !== '') {
    throw new ReleaseError(`${NPM_PACKAGE_NAME}@${version} is already published.`)
  }
  log(`${NPM_PACKAGE_NAME}@${version} is free.`)
  if (hasToken && !dry) {
    const who = npm(['whoami'], { capture: true, allowFailure: true })
    if (who.status === 0) log(`npm identity: ${who.stdout.trim()}`)
  }
}

function runChecks(): void {
  step('pnpm run verify')
  run('pnpm', ['run', 'verify'])
  const dirty = git(['status', '--porcelain'])
  if (dirty !== '') {
    throw new ReleaseError(`The checks changed tracked files. The release stops before the version bump:\n${dirty}`)
  }
}

function build(): void {
  step('Build (pnpm build)')
  run('pnpm', ['build'])
}

function verifyPack(): void {
  step('Verify the packed file list')
  const packed = npm(['pack', '--json', '--dry-run'], {
    cwd: pkgDir,
    capture: true,
  })
  let files: string[]
  try {
    const parsed = JSON.parse(packed.stdout) as { files: { path: string }[] }[]
    files = (parsed[0]?.files ?? []).map((file) => file.path)
  } catch {
    throw new ReleaseError(`Could not read npm pack --json output:\n${packed.stdout}`)
  }
  const problems = verifyPackFiles(files)
  if (problems.length > 0) {
    throw new ReleaseError(`The npm tarball is wrong:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`)
  }
  log(`Tarball has ${files.length} files.`)
}

function publish(_version: string, tag: 'latest' | 'next'): void {
  step(dry ? `npm publish --dry-run (${tag})` : `npm publish (${tag})`)
  const publishArgs = ['publish', '--access', 'public', '--tag', tag]
  const otp = process.env.NPM_OTP?.trim()
  if (otp) publishArgs.push('--otp', otp)
  if (dry) publishArgs.push('--dry-run')
  npm(publishArgs, { cwd: pkgDir, capture: true, allowFailure: true })
}

function writeReleaseFiles(version: string, current: string, changelog: { text: string; changed: boolean }): void {
  if (version !== current) {
    for (const relativePath of VERSION_FILES) {
      const absolute = path.join(root, relativePath)
      writeFileSync(absolute, rewriteVersionFile(relativePath, readFileSync(absolute, 'utf8'), version))
    }
  }
  if (changelog.changed) writeFileSync(changelogPath, changelog.text)
}

async function main(): Promise<void> {
  if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write(`${usage}\n`)
    return
  }
  const target = positional[0]
  if (!target || positional.length > 1) {
    throw new ReleaseError(`Expected one argument.\n${usage}`)
  }
  const label = dry ? 'release:dry' : 'release'
  log(`${label}: ${target}`)

  const startSha = checkGit()
  loadToken()

  const current = readPackageVersion(readFileSync(pkgJsonPath, 'utf8'))
  const next = resolveTargetVersion(current, target)
  const tag = distTagFor(next)
  const date = formatDate(new Date())
  const changelog = rewriteChangelog(readFileSync(changelogPath, 'utf8'), next, date)
  log(`\nVersion: ${current} -> ${next} (dist-tag ${tag}). ${changelog.note}`)
  const gitTag = `v${next}`
  checkNotPublished(next, secrets.length > 0)

  runChecks()

  if (dry) {
    build()
    verifyPack()
    publish(next, tag)
    log(`\nDry run finished. Next: pnpm release ${target}.`)
    return
  }

  step(`Bump to ${next}, rebuild, update CHANGELOG, commit, tag`)
  try {
    writeReleaseFiles(next, current, changelog)
    build()
    verifyPack()
    git(['add', ...VERSION_FILES, 'CHANGELOG.md'])
    git(['commit', '--no-verify', '--allow-empty', '-m', `release: ${gitTag}`])
    git(['tag', '-a', gitTag, '-m', `${NPM_PACKAGE_NAME} ${next}`])
    publish(next, tag)
  } catch (error) {
    log('\nRelease failed before the push. Restoring the repo.')
    run('git', ['tag', '-d', gitTag], { capture: true, allowFailure: true })
    run('git', ['reset', '--hard', startSha], { capture: true })
    throw error
  }

  step('Push commit and tag')
  run('git', ['push', 'origin', releaseBranch])
  run('git', ['push', 'origin', gitTag])
  log(`\nReleased ${NPM_PACKAGE_NAME}@${next} (dist-tag ${tag}) as ${gitTag}.`)
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.on(signal, () => {
    cleanup()
    process.exit(130)
  })
}

try {
  await main()
} catch (error) {
  const message = error instanceof Error ? error.message : String(error)
  process.stderr.write(`\nrelease: ${scrubSecrets(message, secrets)}\n`)
  process.exitCode = 1
} finally {
  cleanup()
}