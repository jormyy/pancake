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

test('an admitted lane root requires a strict child outside the repository', () => {
  assert.equal(externalEvidencePath('/x/lane/evidence', '/x/lane/repo', '/x/lane'), '/x/lane/evidence')
  assert.throws(() => externalEvidencePath('/x/lane', '/x/lane/repo', '/x/lane'), /inside the admitted lane root/)
  assert.throws(() => externalEvidencePath('/x/lane/repo/evidence', '/x/lane/repo', '/x/lane'), /outside the repository/)
  assert.throws(() => externalEvidencePath('/x/outside/evidence', '/x/lane/repo', '/x/lane'), /inside the admitted lane root/)
  assert.throws(() => externalEvidencePath('/x/lane-other/evidence', '/x/lane/repo', '/x/lane'), /inside the admitted lane root/)
})

test('an admitted lane root resolves symlinks before comparing components', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'evidence-path-lane-'))
  try {
    const lane = path.join(root, 'lane')
    const repository = path.join(lane, 'repo')
    const outside = path.join(root, 'outside')
    const evidenceReal = path.join(lane, 'evidence-real')
    mkdirSync(repository, { recursive: true })
    mkdirSync(outside)
    mkdirSync(evidenceReal)
    symlinkSync(outside, path.join(lane, 'escape'), 'dir')
    assert.throws(() => externalEvidencePath(path.join(lane, 'escape', 'evidence.json'), repository, lane), /inside the admitted lane root/)
    symlinkSync(evidenceReal, path.join(outside, 'into-lane'), 'dir')
    assert.equal(externalEvidencePath(path.join(outside, 'into-lane', 'evidence.json'), repository, lane), path.join(realpathSync(evidenceReal), 'evidence.json'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the two-argument form keeps repository-only validation', () => {
  assert.equal(externalEvidencePath('/x/lane', '/x/lane/repo'), '/x/lane')
  assert.equal(externalEvidencePath('/x/lane-other/evidence', '/x/lane/repo'), '/x/lane-other/evidence')
  assert.throws(() => externalEvidencePath('/x/lane/repo/evidence', '/x/lane/repo'), /outside the repository/)
})

test('containment compares path components rather than text prefixes', () => {
  assert.throws(() => externalEvidencePath('/x/lane/repo/..x', '/x/lane/repo', '/x/lane'), /outside the repository/)
  assert.equal(externalEvidencePath('/x/lane/..x', '/x/lane/repo', '/x/lane'), '/x/lane/..x')
})
