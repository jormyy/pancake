import assert from 'node:assert/strict'
import test from 'node:test'
import { requireBaselineProof } from './baseline-proof.mjs'

const target = { name: 'live-week', fixturesSha256: 'fixtures', snapshotDumpSha256: 'snapshot' }
const proof = { passed: true, baseline: true, ...target }

test('a mutation verdict needs a passing unmutated baseline for the same segment and fixture hash', () => {
  assert.doesNotThrow(() => requireBaselineProof(proof, target))
  assert.throws(() => requireBaselineProof(null, target), /without a mutation/)
  assert.throws(() => requireBaselineProof({ ...proof, passed: false }, target), /baseline has not passed/)
  assert.throws(() => requireBaselineProof({ ...proof, baseline: false }, target), /baseline has not passed/)
  assert.throws(() => requireBaselineProof({ ...proof, fixturesSha256: 'other' }, target), /different fixtures or snapshot/)
  assert.throws(() => requireBaselineProof({ ...proof, snapshotDumpSha256: 'other' }, target), /different fixtures or snapshot/)
})
