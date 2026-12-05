import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { externalEvidencePath } from './evidence-path.mjs'

test('postseason evidence must stay outside the repository', () => {
  assert.equal(externalEvidencePath('/lane/evidence', '/lane/repo'), '/lane/evidence')
  assert.throws(() => externalEvidencePath('/lane/repo/evidence', '/lane/repo'), /outside the repository/)
  assert.throws(() => externalEvidencePath('/lane/repo', '/lane/repo'), /outside the repository/)
})

test('a symlink into the repository is rejected and a real outside directory is accepted', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'evidence-path-'))
  try {
    const repository = path.join(root, 'repo')
    const outside = path.join(root, 'outside')
    mkdirSync(repository)
    mkdirSync(outside)
    symlinkSync(repository, path.join(outside, 'link'))
    assert.throws(() => externalEvidencePath(path.join(outside, 'link', 'evidence.json'), repository), /outside the repository/)
    assert.equal(externalEvidencePath(path.join(outside, 'evidence.json'), repository), path.join(realpathSync(outside), 'evidence.json'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
