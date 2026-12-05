import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { dryRunStatePath, requireDryRunRehearsal } from './dry-run-rehearsal.mjs'

const candidate = 'a'.repeat(40)

test('live release requires a completed dry-run receipt for the same candidate', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dry-run-rehearsal-'))
  try {
    const file = dryRunStatePath(candidate, root)
    assert.equal(file, path.join(root, 'evidence/releases', candidate, 'dry-run', 'state.json'))
    await assert.rejects(() => requireDryRunRehearsal({ root, candidate }), /Run the dry run first/)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, JSON.stringify({ candidate: 'b'.repeat(40), completed: { receipt: { file: 'receipt.json' } } }))
    await assert.rejects(() => requireDryRunRehearsal({ root, candidate }), /no completed dry-run receipt/)
    await writeFile(file, JSON.stringify({ candidate, completed: {} }))
    await assert.rejects(() => requireDryRunRehearsal({ root, candidate }), /no completed dry-run receipt/)
    await writeFile(file, JSON.stringify({ candidate, completed: { receipt: { file: 'receipt.json' } } }))
    assert.equal(await requireDryRunRehearsal({ root, candidate }), file)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('the documented dry-run and rollback paths are not blocked', async () => {
  assert.equal(await requireDryRunRehearsal({ dryRun: true, candidate: 'a'.repeat(40) }), null)
  assert.equal(await requireDryRunRehearsal({ rollback: true, candidate: 'a'.repeat(40) }), null)
})
