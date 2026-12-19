import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const recipes = ['core-send']

for (const recipe of recipes) {
  const result = spawnSync(process.execPath, [path.join(root, 'scripts/recipes', `${recipe}.mjs`)], {
    cwd: root,
    stdio: 'inherit',
  })
  if (result.status !== 0) process.exit(result.status ?? 1)
}
