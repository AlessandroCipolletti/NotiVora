#!/usr/bin/env node
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const dist = path.join(here, '../dist/cli/main.js')

if (!existsSync(dist)) {
  process.stderr.write('Build the package before running notivora. From the repo root: pnpm build\n')
  process.exit(1)
}

const { main } = await import(pathToFileURL(dist).href)
const code = await main(process.argv)
process.exit(code ?? 0)
