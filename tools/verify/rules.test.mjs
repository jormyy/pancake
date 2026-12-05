import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  PICK_YEAR_PROOF_FILES,
  assertCanonicalPath,
  assertCatalogMatch,
  assertNoPopulatedPassword,
  assertPickYearProof,
  assertPublicWebLocalTarget,
  assertRosterFloorDelta,
  expectedRosterFloorAdds,
  missingPickYearProof,
  missingReceiptFiles,
  publicWebPassed,
  rosterFloorExpectation,
  resetRosterFloorTrigger,
} from './rules.mjs'

test('evidence directories must use the canonical path resolved by pwd -P', async () => {
  const root = realpathSync.native(await mkdtemp(path.join(os.tmpdir(), 'verify-canonical-')))
  const canonical = path.join(root, 'Evidence')
  await mkdir(canonical)
  const alias = path.join(root, 'EVIDENCE-ALIAS')
  await symlink(canonical, alias)
  try {
    assertCanonicalPath(path.join(canonical, 'run-1'))
    assert.throws(() => assertCanonicalPath(path.join(alias, 'run-1')), /Use the canonical path \(pwd -P\)/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('evidence capture refuses a populated password field and fails closed', () => {
  assertNoPopulatedPassword('false')
  assertNoPopulatedPassword('"false"')
  assert.throws(() => assertNoPopulatedPassword('true'), /Do not capture a populated password form/)
  assert.throws(() => assertNoPopulatedPassword('"true"'), /Do not capture a populated password form/)
  assert.throws(() => assertNoPopulatedPassword(''), /Do not capture a populated password form/)
})

test('roster floor expected adds match the documented count table', () => {
  assert.equal(expectedRosterFloorAdds(14), 2)
  assert.equal(expectedRosterFloorAdds(15), 1)
  assert.equal(expectedRosterFloorAdds(16), 0)
  assert.equal(expectedRosterFloorAdds(17), 0)
})

test('roster floor repeat runs expect zero unless the flag overrides the seed', () => {
  assert.equal(rosterFloorExpectation({ seeded: 2 }), 2)
  assert.equal(rosterFloorExpectation({ seeded: { expectedAdds: 2 } }), 2)
  assert.equal(rosterFloorExpectation({ seeded: 2, triggered: { awards: 2 } }), 0)
  assert.equal(rosterFloorExpectation({ seeded: 2, triggered: null }), 2)
  assert.equal(rosterFloorExpectation({ seeded: 4, triggered: {}, flag: '1' }), 1)
  assert.equal(rosterFloorExpectation({ seeded: 2, flag: '0' }), 0)
  assert.equal(rosterFloorExpectation({}), undefined)
  for (const flag of ['-1', 'abc', '1.5', '']) assert.throws(() => rosterFloorExpectation({ flag }), /--expect-adds must be a non-negative integer/)
})

test('reseeding clears the previous roster floor trigger marker', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'verify-roster-floor-reset-'))
  try {
    await writeFile(path.join(dir, 'roster-floor-triggered.json'), '{"awards":2}\n')
    assert.equal(rosterFloorExpectation({ seeded: 2, triggered: JSON.parse(await readFile(path.join(dir, 'roster-floor-triggered.json'), 'utf8')) }), 0)
    await resetRosterFloorTrigger(dir)
    await assert.rejects(readFile(path.join(dir, 'roster-floor-triggered.json'), 'utf8'), /ENOENT/)
    assert.equal(rosterFloorExpectation({ seeded: 2, triggered: undefined }), 2)
    await resetRosterFloorTrigger(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('roster floor trigger requires the expected delta and zero changes elsewhere', () => {
  const leagueId = 'league-a'
  const change = {
    awards: 2,
    transactions: 2,
    rosterPlayers: 2,
    leagues: [
      { leagueId: 'league-a', rosterPlayers: 2, faAddTransactions: 2 },
      { leagueId: 'league-b', rosterPlayers: 0, faAddTransactions: 0 },
    ],
  }
  assertRosterFloorDelta(change, 2, leagueId)
  assertRosterFloorDelta({ ...change, awards: 0, transactions: 0, rosterPlayers: 0, leagues: [{ leagueId: leagueId, rosterPlayers: 0, faAddTransactions: 0 }] }, 0, leagueId)
  assert.throws(() => assertRosterFloorDelta({ ...change, awards: 1 }, 2, leagueId), /Expected 2 roster floor awards, got 1/)
  assert.throws(() => assertRosterFloorDelta({ ...change, transactions: 3 }, 2, leagueId), /Expected 2 fa_add transactions, got 3/)
  assert.throws(() => assertRosterFloorDelta({ ...change, rosterPlayers: 1 }, 2, leagueId), /Expected 2 roster players added, got 1/)
  assert.throws(() => assertRosterFloorDelta({ ...change, leagues: [change.leagues[0], { leagueId: 'league-b', rosterPlayers: 1, faAddTransactions: 0 }] }, 2, leagueId), /no roster change in league league-b/)
  assert.throws(() => assertRosterFloorDelta({ ...change, leagues: [change.leagues[0], { leagueId: 'league-b', rosterPlayers: 0, faAddTransactions: 1 }] }, 2, leagueId), /no fa_add in league league-b/)
})

test('limit and sentinel options require a disposable loopback target', () => {
  assertPublicWebLocalTarget('http://127.0.0.1:54321', { limitIp: '198.51.100.40' })
  assertPublicWebLocalTarget('http://localhost:54321', { forbidFile: 'sentinels.txt' })
  assertPublicWebLocalTarget('https://example.supabase.co', {})
  assert.throws(() => assertPublicWebLocalTarget('https://example.supabase.co', { limitIp: '198.51.100.40' }), /disposable local stack/)
  assert.throws(() => assertPublicWebLocalTarget('https://example.supabase.co', { forbidFile: 'sentinels.txt' }), /disposable local stack/)
})

test('public web receipt passes only without failures or skipped checks', () => {
  assert.equal(publicWebPassed({ failures: [], skipped: [] }), true)
  assert.equal(publicWebPassed({ failures: [], skipped: ['ambiguous search'] }), false)
  assert.equal(publicWebPassed({ failures: [], skipped: ['ambiguous search'] }, true), true)
  assert.equal(publicWebPassed({ failures: ['broken page'], skipped: [] }), false)
})

test('retained pick-year proof requires every named file and matching catalogs', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'verify-pick-year-'))
  const other = await mkdtemp(path.join(os.tmpdir(), 'verify-pick-year-other-'))
  try {
    for (const file of PICK_YEAR_PROOF_FILES) await writeFile(path.join(dir, file), '{}\n')
    await writeFile(path.join(dir, 'pick-years-recipe-check.log'), 'ok\n')
    assert.deepEqual(missingPickYearProof(dir), [])
    assertPickYearProof(dir)
    await rm(path.join(dir, 'pick-years-after.json'))
    assert.deepEqual(missingPickYearProof(dir), ['pick-years-after.json'])
    assert.throws(() => assertPickYearProof(dir), /MISSING pick-years-after\.json/)
    await writeFile(path.join(dir, 'pick-years-after.json'), '{}\n')
    for (const file of ['pick-years-security-catalog.json', 'pick-years-schema-history.json']) {
      await writeFile(path.join(dir, file), '{"catalog":1}\n')
      await writeFile(path.join(other, file), '{"catalog":1}\n')
    }
    assertCatalogMatch(dir, other)
    await writeFile(path.join(other, 'pick-years-security-catalog.json'), '{"catalog":2}\n')
    assert.throws(() => assertCatalogMatch(dir, other), /pick-years-security-catalog\.json differs between evidence directories/)
  } finally {
    await rm(dir, { recursive: true, force: true })
    await rm(other, { recursive: true, force: true })
  }
})

test('cleanup requires every trade proof file named in a receipt', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'verify-receipt-'))
  try {
    await writeFile(path.join(dir, 'webkit-trade-player-stats-390-proposal.png'), 'png')
    const receipts = [{ requiredFiles: ['webkit-trade-player-stats-390-proposal.png', 'webkit-trade-player-stats-390-proposal.txt'] }]
    assert.deepEqual(missingReceiptFiles(dir, receipts), ['webkit-trade-player-stats-390-proposal.txt'])
    assert.deepEqual(missingReceiptFiles(dir, [{ requiredFiles: ['webkit-trade-player-stats-390-proposal.png'] }]), [])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
