import assert from 'node:assert/strict'
import { cp, mkdtemp, realpath, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { copyDependencies } from './run.mjs'

test('isolated export resolves decode-uri-component locally from both the app and query-string', async t => {
  const repo = fileURLToPath(new URL('../../', import.meta.url))
  const dir = await mkdtemp(path.join(await realpath(os.tmpdir()), 'verification-export-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const source = path.join(dir, 'source')
  const work = path.join(dir, 'work')

  // Use the installed importer and npm links that failed during Metro export, without staging all of Expo.
  const { dependencies } = createRequire(import.meta.url)('query-string/package.json')
  const adapter = 'packages/decode-uri-component-cjs'
  const modules = ['@pancake', 'query-string', ...Object.keys(dependencies)].map(name => `node_modules/${name}`)
  for (const file of ['package.json', adapter, ...modules]) {
    await cp(path.join(repo, file), path.join(source, file), { recursive: true, verbatimSymlinks: true })
  }
  for (const file of ['package.json', `${adapter}/package.json`, `${adapter}/index.js`]) {
    await cp(path.join(source, file), path.join(work, file))
  }
  await copyDependencies(source, work)

  const app = createRequire(path.join(work, 'package.json'))
  const fromQuery = createRequire(app.resolve('query-string'))
  const localDecoder = path.join(work, adapter, 'index.js')
  assert.equal(app.resolve('@pancake/decode-uri-component-cjs'), localDecoder)
  assert.equal(app.resolve('decode-uri-component'), localDecoder)
  assert.equal(fromQuery.resolve('decode-uri-component'), localDecoder)
  assert.equal(app('decode-uri-component')('Round%201'), 'Round 1')
  assert.equal(app('query-string').parse('pick=Round%201').pick, 'Round 1')
})
