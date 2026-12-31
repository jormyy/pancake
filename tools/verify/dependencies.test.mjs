import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, readlink, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { copyDependencies } from './run.mjs'

test('isolated export resolves the core workspace inside the copy, not the checkout', async t => {
  const repo = fileURLToPath(new URL('../../', import.meta.url))
  const dir = await mkdtemp(path.join(await realpath(os.tmpdir()), 'verification-export-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const source = path.join(dir, 'source')
  const work = path.join(dir, 'work')

  for (const file of ['package.json', 'core/package.json', 'core/cjs/index.js', 'node_modules/@pancake']) {
    await cp(path.join(repo, file), path.join(source, file), { recursive: true, verbatimSymlinks: true })
  }
  // A linked importer resolves from its real directory, even when the app's own workspace link is correct.
  await mkdir(path.join(source, 'node_modules/consumer'))
  await writeFile(path.join(source, 'node_modules/consumer/index.js'), "module.exports = require.resolve('@pancake/core')\n")
  await mkdir(path.join(work, 'core/cjs'), { recursive: true })
  await cp(path.join(source, 'package.json'), path.join(work, 'package.json'))
  await writeFile(path.join(work, 'core/package.json'), JSON.stringify({ name: '@pancake/core', main: './cjs/index.js' }))
  await writeFile(path.join(work, 'core/cjs/index.js'), "module.exports = { copied: true }\n")
  await copyDependencies(source, work)

  assert.equal(await readlink(path.join(work, 'node_modules/@pancake/core')), '../../core')
  const app = createRequire(path.join(work, 'package.json'))
  assert.equal(app.resolve('@pancake/core'), path.join(work, 'core/cjs/index.js'))
  assert.deepEqual(app('@pancake/core'), { copied: true })
  assert.equal(app('consumer'), app.resolve('@pancake/core'))
})
