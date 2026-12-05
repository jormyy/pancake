import assert from 'node:assert/strict'
import test from 'node:test'
import { assertBaselineSource } from './pre-tipoff-guard.mjs'

test('baseline source must predate the pre-tipoff scheduler migration', () => {
  assert.doesNotThrow(() => assertBaselineSource('old', false))
  assert.throws(() => assertBaselineSource('old', true), /20261014000001_pre_tipoff_lineups\.sql/)
  assert.doesNotThrow(() => assertBaselineSource('new', true))
})
