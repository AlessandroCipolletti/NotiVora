import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { PACKAGE_VERSION as httpVersion, createNotivoraHandler } from '../dist/http/index.js'
import { PACKAGE_VERSION as manifestVersion, readManifest } from '../dist/manifest/index.js'
import { PACKAGE_VERSION as mcpVersion } from '../dist/mcp/index.js'
import { PACKAGE_VERSION as serverVersion } from '../dist/server/index.js'
import { PACKAGE_VERSION as testingVersion } from '../dist/testing/index.js'
import { PACKAGE_VERSION as typesVersion } from '../dist/types/index.js'

test('each public entry exports PACKAGE_VERSION', () => {
  for (const version of [serverVersion, httpVersion, typesVersion, testingVersion, manifestVersion, mcpVersion]) {
    assert.match(version, /^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/)
  }
})

test('createNotivoraHandler returns a request handler', () => {
  assert.equal(typeof createNotivoraHandler, 'function')
})

test('readManifest returns the notivora capability file', () => {
  const manifest = readManifest()
  assert.equal(manifest.name, 'notivora')
  assert.equal(manifest.hostedControlPlane, 'unsupported')
  assert.equal(manifest.providerLiveSuite, 'present')
  assert.equal(typeof manifest.providerLive?.['resend-send-delivered'], 'string')
})

const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '../bin/notivora.js')

test('CLI help exits 0 for --help and for no args', () => {
  for (const args of [[], ['--help']]) {
    const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' })
    assert.equal(result.status, 0)
    for (const command of ['inspect', 'init', 'doctor', 'manifest', 'features', 'migrate', 'dispatch', 'mcp']) {
      assert.match(result.stdout, new RegExp(command))
    }
  }
})

test('CLI unknown command exits 1', () => {
  const result = spawnSync(process.execPath, [cli, 'send'], { encoding: 'utf8' })
  assert.equal(result.status, 1)
})

test('CLI unknown command with --help still exits 1', () => {
  const result = spawnSync(process.execPath, [cli, 'send', '--help'], { encoding: 'utf8' })
  assert.equal(result.status, 1)
})
